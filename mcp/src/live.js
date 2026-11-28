/* The live workout: the session running in the app right now.

   It is never in the profile's document (`active` stays on the device that runs it, by design:
   api/sync-stamps.js, api/tokens.js NEVER), so nothing here reads or writes the document for it.
   The app talks to its watches through a mailbox on the user's own server (api/watch-relay.js):
   it leaves a snapshot of the running session there and picks up small events, which it applies
   through the workout screen's own actions, the ones a tap runs. A scoped token that may change
   workouts reaches the same mailbox (GET and POST /api/token/live), so to the app this server is
   one more watch: a set said to the assistant is ticked in the session on the screen, with its
   rest timer, its PR mark and everything else a tap would have done.

   What follows from that:
   - The app has to have been opened once, signed in to this server, after the token was made:
     it then keeps its snapshot here. Without one nothing is sent (a set for a session nobody can
     see would be thrown away by the app, or start a second session beside the real one).
   - A set waits in the mailbox until the app is in front. Phones put a page in the background to
     sleep, so a set said while the assistant's app is in front shows the moment openGym is.
   - Between two calls the snapshot may be older than what was sent: what waits in the mailbox is
     laid over it (projectSession), so the second set never lands on the first one's row.

   The pure part (projectSession, planSets) is what decides which row a set goes to; the handlers
   only fetch, post and word the answer. */
import crypto from 'node:crypto'
import { z } from 'zod'
import { getState } from './state.js'
import { withCustomsIndexed } from './tools.js'
import { apiConfig, apiFetch, isScoped } from './api-client.js'
import { resolveExercise, LOG_LIMITS } from '../../frontend/src/lib/log-workout.js'
import { EXIDX, isCardio } from '../../frontend/src/lib/exercises.js'
import { exConverted, exUnitOf } from '../../frontend/src/lib/ex-unit.js'
import { fromSpeed, speedUnitOf, KMH_PER_MPH } from '../../frontend/src/lib/speed.js'
import { clampIncline, inclineFits } from '../../frontend/src/lib/incline.js'
import { EFFORT, lastEntryFor } from '../../frontend/src/lib/history.js'
import { isWarmupRow } from '../../frontend/src/lib/workout-model.js'

const LIVE = '/api/token/live'
const LB_TO_KG = 0.45359237
// A page that looked into the mailbox within this is open and in front (it looks every 3 s while
// an assistant is connected, every 15 s in an app from before that).
const LISTENING_MS = 20000
// The same description again within this is a retry (an answer lost to a timeout), not a second
// set: nobody rests less than this between two identical sets.
const RETRY_MS = 30000
const SID_RE = /^[A-Za-z0-9_-]{1,40}$/

const fail = (code, message) => Object.assign(new Error(message), { code })
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const nameKey = n => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const round1 = n => Math.round(n * 10) / 10

/* ---------- the session as it will be once the app has applied what waits ---------- */

const rowOf = s => ({
  done: s?.done === true, warmup: s?.warmup === true,
  w: num(s?.w), r: num(s?.r), sec: num(s?.sec), min: num(s?.m) ?? num(s?.min),
  // When it was ticked (ASSIST_VERSION 2 says `tickAt` where its numbers changed since), for "the last set".
  ...(num(s?.tickAt) ?? num(s?.at) ? { tick: num(s?.tickAt) ?? num(s?.at) } : {}),
  ...(typeof s?.sid === 'string' && SID_RE.test(s.sid) ? { sid: s.sid } : {}),
  ...(s?.sides ? { sides: { L: { done: s.sides.L?.done === true, w: num(s.sides.L?.w), r: num(s.sides.L?.r) }, R: { done: s.sides.R?.done === true, w: num(s.sides.R?.w), r: num(s.sides.R?.r) } } } : {}),
})
const entryOf = e => ({
  id: String(e.id), name: typeof e.name === 'string' ? e.name : null, mode: e.mode || 'reps',
  perSide: e.perSide === true, group: e.group ? String(e.group) : null, unit: e.unit === 'kg' || e.unit === 'lb' ? e.unit : null,
  sets: (Array.isArray(e.sets) ? e.sets : []).map(rowOf),
})
// A row with anything done: the whole set, or one side of a per-side one.
const anyDone = r => !!(r?.done || r?.sides?.L?.done || r?.sides?.R?.done)
// The open work rows, the ones a swap moves (lib/coach-adapt.js openWorkIdx).
const openWork = e => e.sets.filter(r => !r.warmup && !anyDone(r)).length
const readySession = r => (r && Array.isArray(r.routineIds) ? { routineIds: r.routineIds.map(String), name: String(r.name || ''), entries: (r.entries || []).map(entryOf) } : null)

/**
 * The running session with the events still in the mailbox laid over the app's last snapshot.
 * → { unit, assist, active: null | { id, name, start, entries, starting }, ready: { today, others } }
 * `starting`: the session is one a queued `start` will begin (the app has not seen it yet).
 */
export function projectSession(snap, pending = []) {
  const A = snap?.active && Array.isArray(snap.active.entries) ? snap.active : null
  const out = {
    unit: snap?.unit === 'lb' ? 'lb' : 'kg',
    assist: Number(snap?.assist) || 0,
    acked: Array.isArray(snap?.acked) ? snap.acked.filter(x => typeof x === 'string') : [],
    ready: { today: readySession(snap?.ready?.today), others: (Array.isArray(snap?.ready?.others) ? snap.ready.others : []).map(readySession).filter(Boolean) },
    active: A ? { id: A.id ? String(A.id) : null, name: String(A.name || ''), start: num(A.start), entries: A.entries.map(entryOf), starting: false } : null,
  }
  let order = 0
  for (const ev of Array.isArray(pending) ? pending : []) {
    if (!ev || typeof ev !== 'object') continue
    order++
    const S = out.active
    const ours = S && (!ev.wid || ev.wid === S.id)
    if (ev.type === 'start') {
      // A start while another session runs waits for that one to end; nothing to lay over.
      if (S || typeof ev.wid !== 'string') continue
      const ids = Array.isArray(ev.routineIds) ? ev.routineIds.map(String) : []
      const from = ids.length ? [out.ready.today, ...out.ready.others].find(r => r && r.routineIds.join('|') === ids.join('|')) : null
      out.active = { id: ev.wid, name: from?.name || 'Freestyle', start: num(ev.at), entries: from ? from.entries.map(e => ({ ...e, sets: e.sets.map(r => ({ ...r })) })) : [], starting: true }
    } else if (ev.type === 'finish' && ours) {
      out.active = null
    } else if (ev.type === 'superset' && ours && Array.isArray(ev.exIds)) {
      const ids = ev.exIds.map(String)
      const group = S.entries.find(e => ids.includes(e.id) && e.group)?.group || 'as-' + ids.join('-')
      for (const e of S.entries) if (ids.includes(e.id)) e.group = group
    } else if (ev.type === 'setDone' && ours && ev.exId != null && Number.isInteger(ev.setIdx) && ev.setIdx >= 0 && ev.setIdx < 100) {
      const id = String(ev.exId)
      let e = S.entries[ev.entryIdx]?.id === id ? S.entries[ev.entryIdx] : S.entries.find(x => x.id === id)
      if (!e) { e = { id, name: null, mode: num(ev.min) != null ? 'cardio' : num(ev.sec) != null ? 'time' : 'reps', perSide: false, group: null, unit: null, sets: [], fresh: true }; S.entries.push(e) }
      while (e.sets.length <= ev.setIdx) e.sets.push({ done: false, warmup: false, w: null, r: null, sec: null, min: null })
      const row = e.sets[ev.setIdx]
      // Ticked after anything in the snapshot, and after what waits before it.
      row.pend = order
      if (num(ev.at)) row.tick = num(ev.at)
      const side = ev.side === 'L' || ev.side === 'R' ? ev.side : null
      if (side && (row.sides || ev.perSide === true)) {
        row.sides = row.sides || { L: { done: false, w: null, r: null }, R: { done: false, w: null, r: null } }
        row.sides[side] = { done: true, w: num(ev.w) ?? row.sides[side].w, r: num(ev.r) ?? row.sides[side].r }
        row.done = row.sides.L.done && row.sides.R.done
        e.perSide = true
      } else {
        row.done = true
        for (const k of ['w', 'r', 'sec', 'min']) if (num(ev[k]) != null) row[k] = num(ev[k])
      }
    } else if (ev.type === 'undo' && ours && Number.isInteger(ev.setIdx)) {
      // Un-ticked as the app un-ticks it: the row stays, open, with its numbers.
      const row = rowNamed(S, ev)
      if (row) { row.done = false; if (row.sides) { row.sides.L.done = false; row.sides.R.done = false } }
    } else if (ev.type === 'swap' && ours && ev.exId != null && typeof ev.to === 'string') {
      // As lib/coach-adapt.js swaps: in place when nothing of it is done (its superset kept), else
      // its done rows stay and the new exercise goes in after it (after its superset), on its own.
      // The new exercise's rows are the app's to build: until it has, how many, and nothing more.
      const id = String(ev.exId)
      const same = S.entries.map((e, k) => (e.id === id ? k : -1)).filter(k => k >= 0)
      const k = S.entries[ev.entryIdx]?.id === id ? ev.entryIdx : same.length === 1 ? same[0] : -1
      const e = S.entries[k]
      if (!e || !openWork(e) || S.entries.some(x => x.id === ev.to)) continue
      const fresh = { id: ev.to, name: null, mode: e.mode, perSide: e.perSide, group: null, unit: null, sets: Array.from({ length: openWork(e) }, () => ({ done: false, warmup: false, w: null, r: null, sec: null, min: null })), swapping: true }
      if (!e.sets.some(anyDone)) { S.entries[k] = { ...fresh, group: e.group }; continue }
      e.sets = e.sets.filter(anyDone)
      let at = k + 1
      if (e.group) while (S.entries[at] && S.entries[at].group === e.group) at++
      S.entries.splice(at, 0, fresh)
    }
  }
  return out
}

// The row an event names in the projected session: by its id, else by its exercise and place.
function rowNamed(S, ev) {
  if (typeof ev.sid === 'string' && SID_RE.test(ev.sid)) {
    for (const e of S.entries) for (const r of e.sets) if (r.sid === ev.sid) return r
    return null
  }
  const id = String(ev.exId)
  const e = S.entries[ev.entryIdx]?.id === id ? S.entries[ev.entryIdx] : S.entries.find(x => x.id === id)
  return e?.sets[ev.setIdx] || null
}

/**
 * The set done last in the projected session (of exercise `exId` when given): what waits in the
 * mailbox is newer than anything in the snapshot, then by the tick's time, then the later row.
 * → { entry, entryIdx, setIdx, row } | null
 */
export function lastDone(session, exId = null) {
  let best = null
  const newer = (a, b) => { for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] > b[k]; return false }
  ;(session?.entries || []).forEach((entry, entryIdx) => {
    if (exId != null && entry.id !== exId) return
    entry.sets.forEach((row, setIdx) => {
      if (!anyDone(row)) return
      const key = [row.pend || 0, row.tick || 0, entryIdx, setIdx]
      if (!best || newer(key, best.key)) best = { entry, entryIdx, setIdx, row, key }
    })
  })
  if (!best) return null
  const { key: _key, ...hit } = best
  return hit
}

/* ---------- which exercise is meant ---------- */

/**
 * The exercise a description names, for the running session: one that is in the session first
 * (by id, by its name, or the only one whose name holds every word said), then the library as
 * log_workout resolves it. → { id, name, inSession } | { problem, candidates? }
 */
export function resolveLive(S, session, text) {
  const said = String(text ?? '').trim()
  if (!said) return { problem: 'no exercise named' }
  const entries = session?.entries || []
  const nameOf = e => e.name || EXIDX[e.id]?.n || (S.customEx || []).find(c => c?.id === e.id)?.n || e.id
  const byId = entries.find(e => e.id === said)
  if (byId) return { id: byId.id, name: nameOf(byId), inSession: true }
  const exact = entries.filter(e => nameKey(nameOf(e)) === nameKey(said))
  if (exact.length) return { id: exact[0].id, name: nameOf(exact[0]), inSession: true }
  const hit = resolveExercise(S, said)
  if (hit.id && entries.some(e => e.id === hit.id)) return { id: hit.id, name: hit.name, inSession: true }
  // "bench press" while the session holds a dumbbell bench press and nothing else like it.
  // Word by word, a plural for its singular ("curls" is the curl).
  const one = w => (w.length > 3 ? w.replace(/s$/, '') : w)
  const words = nameKey(said).split(' ').filter(Boolean).map(one)
  const holds = [...new Map(entries.filter(e => { const n = nameKey(nameOf(e)).split(' ').map(one); return words.length > 0 && words.every(w => n.includes(w)) }).map(e => [e.id, e])).values()]
  if (holds.length === 1) return { id: holds[0].id, name: nameOf(holds[0]), inSession: true }
  if (holds.length > 1) return { problem: 'more than one exercise in the running workout matches; pass one id', candidates: holds.map(e => ({ id: e.id, name: nameOf(e), in_session: true })) }
  if (hit.problem) {
    const inSession = (hit.candidates || []).filter(c => entries.some(e => e.id === c.id))
    if (inSession.length === 1) return { id: inSession[0].id, name: inSession[0].name, inSession: true }
    return { problem: hit.problem, ...(hit.candidates ? { candidates: hit.candidates } : {}) }
  }
  return { id: hit.id, name: hit.name, inSession: false }
}

/* ---------- described sets as the events the app applies ---------- */

const sided = s => s?.left != null || s?.right != null
// The load of the last set done in an entry (of one side, for a per-side row), in the unit the
// app keeps that exercise in; null when none carried a load. What "another set" without a
// weight means when the row itself has none: the same as the set before it.
const lastLoad = (entry, side = null) => {
  for (let k = entry.sets.length - 1; k >= 0; k--) {
    const r = entry.sets[k]
    const one = side && r.sides ? r.sides[side] : r
    if (one?.done && one.w > 0 && !r.warmup) return one.w
  }
  return null
}
const effortOf = (s, where, problems) => {
  if (s?.rir != null && s?.rpe != null) { problems.push({ field: where, problem: 'give RIR or RPE, not both' }); return null }
  for (const k of ['rir', 'rpe']) {
    if (s?.[k] == null) continue
    const v = num(s[k]), e = EFFORT[k]
    if (v == null || v < e.min || v > e.max) { problems.push({ field: where, problem: `${e.hd} must be between ${e.min} and ${e.max}` }); return null }
    return { [k]: v }
  }
  return {}
}

/**
 * The events for a description, against the projected `session` (mutated: each set is laid into
 * it, so the next one goes to the next row).
 *
 * `exercises`: [{ exercise, superset?, sets: [{ reps | seconds | minutes… | left/right, weight?, … }] }]
 * → { events, logged, notes } | { problems }
 */
export function planSets(S, session, exercises, { unit, speedUnit, assist = 0, at = Date.now() } = {}) {
  const problems = []
  const events = []
  const logged = []
  const notes = []
  const wid = session.id
  const profileUnit = S.unit === 'lb' ? 'lb' : 'kg'
  const given = unit === 'lb' || unit === 'kg' ? unit : profileUnit
  const groups = new Map()
  ;(Array.isArray(exercises) ? exercises : []).forEach((ex, i) => {
    const here = `exercises[${i}]`
    const hit = withCustomsIndexed(S, () => resolveLive(S, session, ex?.exercise))
    if (hit.problem) { problems.push({ field: here + '.exercise', exercise: ex?.exercise ?? null, problem: hit.problem, ...(hit.candidates ? { candidates: hit.candidates } : {}) }); return }
    const sets = Array.isArray(ex.sets) ? ex.sets : []
    if (!sets.length || sets.length > LOG_LIMITS.maxSets) { problems.push({ field: here + '.sets', problem: `1–${LOG_LIMITS.maxSets} sets` }); return }
    const own = (S.customEx || []).find(c => c?.id === hit.id)
    const cardio = isCardio(hit.id) || own?.bp === 'cardio'
    // The entry of that exercise with something still open, else its last one, else a new one at the end.
    const same = session.entries.map((e, k) => [e, k]).filter(([e]) => e.id === hit.id)
    let [entry, entryIdx] = same.find(([e]) => e.sets.some(r => !r.done)) || same[same.length - 1] || [null, session.entries.length]
    // Swapped in and not in the app yet: its rows (warm-ups, weights) are the app's to build.
    if (entry?.swapping) { problems.push({ field: here + '.exercise', exercise: ex?.exercise ?? null, problem: `${hit.name} was just swapped into the workout and the app has not taken the swap yet, so its rows are not known here: log its sets once the app shows it (get_current_session)` }); return }
    const added = !entry
    if (!entry) { entry = { id: hit.id, name: hit.name, mode: cardio ? 'cardio' : 'reps', perSide: false, group: null, unit: null, sets: [], fresh: true }; session.entries.push(entry) }
    // A weight goes to the app in the exercise's own unit when it has one (#657), else the profile's.
    const target = entry.unit || (exConverted(S, hit.id) ? exUnitOf(S, hit.id) : profileUnit)
    const toTarget = w => (given === target ? w : round1(given === 'lb' ? w * LB_TO_KG : w / LB_TO_KG))
    const out = { id: hit.id, name: hit.name, ...(String(ex.exercise).trim() !== hit.name ? { you_said: ex.exercise } : {}), ...(added ? { added_to_session: true } : {}), sets: [] }
    const base = { type: 'setDone', wid, exId: hit.id, entryIdx, at }
    const before = problems.length
    sets.forEach((s, j) => {
      const where = `${here}.sets[${j}]`
      const weight = s?.weight == null ? null : num(s.weight)
      if (s?.weight != null && (weight == null || weight < 0 || (given === 'lb' ? weight * LB_TO_KG : weight) > LOG_LIMITS.maxKg)) { problems.push({ field: where + '.weight', problem: 'must be a weight of 0 or more' }); return }
      if (cardio) {
        if (!assist) { problems.push({ field: where, problem: 'this version of the app cannot take a cardio set into the running workout: tick it in the app, or update openGym' }); return }
        for (const k of ['reps', 'seconds', 'weight', 'rir', 'left', 'right']) if (s?.[k] != null) { problems.push({ field: where, problem: `a cardio set is minutes (and speed or distance), not ${k}` }); return }
        const min = num(s?.minutes)
        if (!Number.isInteger(min) || min < 1 || min > LOG_LIMITS.maxCardioMin) { problems.push({ field: where + '.minutes', problem: `whole minutes, 1–${LOG_LIMITS.maxCardioMin}` }); return }
        if (s.speed != null && s.distance != null) { problems.push({ field: where, problem: 'give the speed or the distance, not both' }); return }
        const ev = { min, speed: 0 }
        if (s.speed != null) {
          if (!(num(s.speed) >= 0)) { problems.push({ field: where + '.speed', problem: 'must be 0 or more' }); return }
          ev.speed = fromSpeed(s.speed, speedUnit)
        } else if (s.distance != null) {
          if (!(num(s.distance) > 0)) { problems.push({ field: where + '.distance', problem: 'must be more than 0' }); return }
          const km = speedUnit === 'mph' ? s.distance * KMH_PER_MPH : s.distance
          ev.km = Math.round(km * 10000) / 10000
          ev.speed = Math.round(km / (min / 60) * 100) / 100
        }
        if (ev.speed > LOG_LIMITS.maxKmh) { problems.push({ field: where, problem: `over ${LOG_LIMITS.maxKmh} km/h: check the unit (speed_unit) or the minutes` }); return }
        if (s.incline != null) {
          const g = clampIncline(s.incline)
          if (!inclineFits(own || EXIDX[hit.id]) || g == null || s.incline < 0 || s.incline > LOG_LIMITS.maxIncline) { problems.push({ field: where + '.incline', problem: 'a grade in percent, on an exercise that has one' }); return }
          if (g > 0) ev.incline = g
        }
        const eff = effortOf({ rpe: s.rpe }, where, problems)
        if (!eff) return
        let setIdx = entry.sets.findIndex(r => !r.done)
        if (setIdx < 0) setIdx = entry.sets.length
        while (entry.sets.length <= setIdx) entry.sets.push({ done: false })
        Object.assign(entry.sets[setIdx], { done: true, min })
        events.push({ ...base, setIdx, ...(entry.sets[setIdx].sid ? { sid: entry.sets[setIdx].sid } : {}), ...ev, ...eff })
        out.sets.push({ set: setIdx + 1, minutes: min, ...(s.speed != null ? { speed: s.speed } : {}), ...(s.distance != null ? { distance: s.distance } : {}), ...(ev.incline ? { incline: ev.incline } : {}) })
        return
      }
      if (s?.minutes != null || s?.speed != null || s?.distance != null || s?.incline != null) { problems.push({ field: where, problem: 'minutes, speed, distance and incline are for cardio exercises; this one takes reps or seconds' }); return }
      const eff = effortOf(s, where, problems)
      if (!eff) return
      const open = r => !r.done && !!r.warmup === (s.warmup === true)
      if (sided(s)) {
        if (s.reps != null || s.seconds != null) { problems.push({ field: where, problem: 'a per-side set gives left and right reps, not reps or seconds of its own' }); return }
        if (!entry.perSide && !assist) { problems.push({ field: where, problem: 'this exercise is not per side in the running workout and this version of the app cannot switch it from here: switch it per side in the app (the exercise menu), or give the total reps' }); return }
        const sides = []
        for (const [side, key] of [['L', 'left'], ['R', 'right']]) {
          const v = s[key]
          if (v == null) continue
          const reps = num(v?.reps), w = v?.weight == null ? weight : num(v.weight)
          if (!Number.isInteger(reps) || reps < 1 || reps > LOG_LIMITS.maxReps) { problems.push({ field: `${where}.${key}.reps`, problem: `a whole number 1–${LOG_LIMITS.maxReps}` }); return }
          if (v?.weight != null && (w == null || w < 0)) { problems.push({ field: `${where}.${key}.weight`, problem: 'must be 0 or more' }); return }
          const e2 = effortOf({ rir: v.rir ?? s.rir, rpe: v.rir != null ? undefined : (v.rpe ?? s.rpe) }, `${where}.${key}`, problems)
          if (!e2) return
          sides.push({ side, reps, w, eff: e2 })
        }
        // The first row where none of these sides is done yet.
        let setIdx = entry.sets.findIndex(r => open(r) && sides.every(x => !r.sides?.[x.side]?.done))
        if (setIdx < 0) setIdx = entry.sets.length
        if (s.warmup === true && setIdx === entry.sets.length) { problems.push({ field: where, problem: 'no warm-up row is left for this exercise in the running workout: log it as a normal set, or add the warm-up in the app' }); return }
        while (entry.sets.length <= setIdx) entry.sets.push({ done: false, warmup: false })
        const row = entry.sets[setIdx]
        row.sides = row.sides || { L: { done: false }, R: { done: false } }
        for (const x of sides) {
          // No load said and none on the row: the one of the side's last set.
          const had = row.sides[x.side]?.w ?? row.w
          const w = x.w != null ? toTarget(x.w) : had > 0 ? null : lastLoad(entry, x.side)
          if (x.w == null && w != null) x.carried = w
          row.sides[x.side] = { done: true, w: w ?? had ?? null, r: x.reps }
          events.push({ ...base, setIdx, ...(row.sid ? { sid: row.sid } : {}), side: x.side, ...(entry.perSide ? {} : { perSide: true }), ...(w != null ? { w } : {}), r: x.reps, ...x.eff })
        }
        row.done = row.sides.L.done && row.sides.R.done
        entry.perSide = true
        const show = x => (x ? { reps: x.reps, ...(x.w != null ? { weight: x.w } : x.carried != null ? { weight_as_last_set: x.carried, unit: target } : {}) } : undefined)
        out.sets.push({ set: setIdx + 1, left: show(sides.find(x => x.side === 'L')), right: show(sides.find(x => x.side === 'R')) })
        return
      }
      const timed = s?.seconds != null
      if (timed === (s?.reps != null)) { problems.push({ field: where, problem: 'a set is reps or seconds (a hold), one of them' }); return }
      const v = timed ? num(s.seconds) : num(s.reps)
      if (timed ? !(v >= 1 && v <= LOG_LIMITS.maxSec) : !(Number.isInteger(v) && v >= 1 && v <= LOG_LIMITS.maxReps)) {
        problems.push({ field: where, problem: timed ? `seconds must be 1–${LOG_LIMITS.maxSec}` : `reps must be a whole number 1–${LOG_LIMITS.maxReps}` })
        return
      }
      if (timed && Object.keys(eff).length) { problems.push({ field: where, problem: 'effort (RIR/RPE) is logged on rep sets only' }); return }
      let setIdx = entry.sets.findIndex(r => open(r) && !r.sides?.L?.done && !r.sides?.R?.done)
      if (setIdx < 0) setIdx = entry.sets.length
      if (s.warmup === true && setIdx === entry.sets.length) { problems.push({ field: where, problem: 'no warm-up row is left for this exercise in the running workout: log it as a normal set, or add the warm-up in the app' }); return }
      while (entry.sets.length <= setIdx) entry.sets.push({ done: false, warmup: false })
      const row = entry.sets[setIdx]
      // A per-side row ticked with one number for both sides: each side gets it.
      if (row.sides) {
        if (timed) { problems.push({ field: where, problem: 'this exercise is per side in the running workout: give left and right' }); return }
        for (const side of ['L', 'R']) {
          const had = row.sides[side]?.w
          const w = weight != null ? toTarget(weight) : had > 0 ? null : lastLoad(entry, side)
          row.sides[side] = { done: true, w: w ?? had ?? null, r: v }
          events.push({ ...base, setIdx, ...(row.sid ? { sid: row.sid } : {}), side, ...(w != null ? { w } : {}), r: v, ...eff })
        }
        row.done = true
        out.sets.push({ set: setIdx + 1, left: { reps: v, ...(weight != null ? { weight } : {}) }, right: { reps: v, ...(weight != null ? { weight } : {}) } })
        return
      }
      // No load said: the row keeps its own, and a row without one takes the last set's.
      const w = weight != null ? toTarget(weight) : row.w > 0 || s.warmup === true ? null : lastLoad(entry)
      Object.assign(row, { done: true, ...(timed ? { sec: v } : { r: v }), ...(w != null ? { w } : {}) })
      events.push({ ...base, setIdx, ...(row.sid ? { sid: row.sid } : {}), ...(w != null ? { w } : {}), ...(timed ? { sec: Math.round(v) } : { r: v }), ...eff })
      out.sets.push({ set: setIdx + 1, ...(timed ? { seconds: Math.round(v) } : { reps: v }), ...(weight != null ? { weight } : w != null ? { weight_as_last_set: w, unit: target } : {}), ...eff, ...(s.warmup === true ? { warmup: true } : {}) })
    })
    if (problems.length > before) return
    out.sets_open = entry.sets.filter(r => !r.done).length
    logged.push(out)
    const label = String(ex.superset ?? '').trim().slice(0, 20)
    if (label) groups.set(label, [...(groups.get(label) || []), { id: hit.id, idx: session.entries.indexOf(entry), out }])
  })
  if (problems.length) return { problems }
  for (const [label, members] of groups) {
    const ids = [...new Set(members.map(m => m.id))]
    const at2 = [...new Set(members.map(m => m.idx))].sort((a, b) => a - b)
    if (ids.length < 2) { notes.push(`Superset "${label}" names one exercise, so nothing was paired.`); continue }
    const group = session.entries[at2[0]].group
    if (group && at2.every(k => session.entries[k].group === group)) { for (const m of members) m.out.superset = label; continue }
    if (!assist) { notes.push(`The sets are logged, but this version of the app cannot pair "${label}" as a superset from here: pair the exercises in the app (the exercise menu).`); continue }
    if (at2[at2.length - 1] - at2[0] !== at2.length - 1) { notes.push(`The sets are logged, but the exercises of "${label}" are not next to each other in the running workout, so they were not paired: move them together in the app, then say it again.`); continue }
    events.push({ type: 'superset', wid, exIds: ids, at })
    const made = 'as-' + ids.join('-')
    for (const k of at2) session.entries[k].group = group || made
    for (const m of members) m.out.superset = label
  }
  return { events, logged, notes }
}

/* ---------- the mailbox ---------- */

function liveConfig(env) {
  const cfg = apiConfig(env)
  if (!isScoped(cfg.token)) {
    throw fail('ENOCONFIG', 'the running workout is reached with a scoped token (openGym → Settings → Integrations → API tokens, Workouts at "Change directly"), not a paired session: set OPENGYM_TOKEN to one, or connect the assistant through the app\'s "Use your subscription" page')
  }
  return cfg
}
async function readLive(cfg, opts) {
  const r = await apiFetch(cfg, LIVE, opts)
  let snap = null
  try { snap = typeof r.body?.json === 'string' ? JSON.parse(r.body.json) : null } catch { snap = null }
  const now = num(r.body?.now) || Date.now()
  const polled = num(r.body?.polled) || 0
  return {
    snap, at: num(r.body?.at) || 0, pending: Array.isArray(r.body?.pending) ? r.body.pending : [], now,
    listening: polled > 0 && now - polled < LISTENING_MS,
    idle: polled > 0 ? Math.max(0, Math.round((now - polled) / 1000)) : null,
  }
}
const NOT_CONNECTED = 'openGym has not reported in to this server since this assistant was connected. Ask the user to open the openGym app (signed in to their server, with Watch on under Settings → Modules) once; it then shows up here within a few seconds. Nothing was logged.'
const whenShown = (live, applied, now = 'It is in the running workout in the app now.') => applied
  ? now
  : live.listening
    ? 'The app is open and takes it within a few seconds.'
    : 'It waits for the app: it appears the moment openGym is in front on the phone (a phone puts an app in the background to sleep), in the order it was said.'

// Ids of this server's events: `as-<what>-<when>-<n>`. `what` is the description's own hash, so
// a call repeated within RETRY_MS is found among what waits or was applied lately.
const eventIds = (what, at, n) => Array.from({ length: n }, (_, k) => `as-${what}-${at.toString(36)}-${k}`)
const hashOf = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12)
function retryOf(what, ids, now) {
  for (const id of ids) {
    const m = new RegExp(`^as-${what}-([0-9a-z]+)-\\d+$`).exec(String(id))
    if (m && Math.abs(now - parseInt(m[1], 36)) < RETRY_MS) return true
  }
  return false
}

async function post(cfg, opts, events) {
  const r = await apiFetch(cfg, LIVE, { ...opts, method: 'POST', body: { events } })
  const taken = new Set(Array.isArray(r.body?.accepted) ? r.body.accepted : [])
  const waiting = new Set((Array.isArray(r.body?.pending) ? r.body.pending : []).map(e => e?.id))
  // Taken and not waiting was refused for good (an older server that does not know the type).
  const lost = events.filter(e => !taken.has(e.id) || !waiting.has(e.id))
  if (lost.length) throw fail('EAPI', `the openGym server did not queue ${lost.length} of ${events.length} events (its mailbox is full, or the server is older than this assistant bridge); nothing more was sent`)
}
// Whether the app took the events: it looks every few seconds while it is in front.
async function applied(cfg, opts, ids, live, { waitMs, sleep }) {
  if (!live.listening || !(waitMs > 0)) return false
  const until = Date.now() + waitMs
  while (Date.now() < until) {
    await sleep(700)
    const now = await readLive(cfg, opts)
    const left = new Set(now.pending.map(e => e?.id))
    if (ids.every(id => !left.has(id))) return true
  }
  return false
}
const pause = ms => new Promise(r => setTimeout(r, ms))
// How long a tool waits to see the app take what it sent (OPENGYM_LIVE_WAIT_MS; 0: not at all).
const liveWait = env => { const v = Number(env?.OPENGYM_LIVE_WAIT_MS); return Number.isFinite(v) && v >= 0 && String(env?.OPENGYM_LIVE_WAIT_MS ?? '') !== '' ? Math.min(v, 15000) : 4500 }

/* ---------- the tools ---------- */

const groupLabels = entries => {
  const seen = new Map()
  for (const e of entries) if (e.group && !seen.has(e.group)) seen.set(e.group, String.fromCharCode(65 + (seen.size % 26)))
  return seen
}
function sessionView(p, live) {
  const A = p.active
  const base = {
    app: live.idle == null ? 'not seen since the server started' : live.listening ? 'open now' : `last looked ${live.idle} s ago`,
    ...(live.pending.length ? { waiting_for_app: live.pending.length } : {}),
  }
  if (!A) {
    return {
      running: false, ...base, unit: p.unit,
      ...(p.ready.today ? { today_plan: { name: p.ready.today.name, routine_ids: p.ready.today.routineIds, exercises: p.ready.today.entries.map(e => e.name || e.id) } } : {}),
      ...(p.ready.others.length ? { other_routines: p.ready.others.map(r => ({ name: r.name, routine_ids: r.routineIds })) } : {}),
      next: 'No workout is running. start_session starts one (today\'s plan, a routine, or freestyle); log_sets can start a freestyle one by itself.',
    }
  }
  const labels = groupLabels(A.entries)
  return {
    running: true, ...base, workout_id: A.id, name: A.name, unit: p.unit,
    ...(A.starting ? { starting: true } : {}),
    ...(A.start ? { started_at: new Date(A.start).toISOString() } : {}),
    exercises: A.entries.map(e => ({
      id: e.id, name: e.name || EXIDX[e.id]?.n || e.id, mode: e.mode,
      ...(e.perSide ? { per_side: true } : {}), ...(e.group ? { superset: labels.get(e.group) } : {}), ...(e.unit ? { unit: e.unit } : {}),
      done: e.sets.filter(r => r.done).length, open: e.sets.filter(r => !r.done).length,
      sets: e.sets.map((r, i) => ({
        set: i + 1, done: r.done, ...(r.warmup ? { warmup: true } : {}),
        ...(r.sides ? { left: { reps: r.sides.L.r, weight: r.sides.L.w, done: r.sides.L.done }, right: { reps: r.sides.R.r, weight: r.sides.R.w, done: r.sides.R.done } }
          // The app's snapshot carries no minutes of a cardio row: done or not is what it says.
          : e.mode === 'cardio' ? (r.min != null ? { minutes: r.min } : {})
            : { ...(r.sec != null && r.r == null ? { seconds: r.sec } : { reps: r.r }), weight: r.w }),
      })),
    })),
  }
}

export const getCurrentSession = {
  name: 'get_current_session',
  description: 'The workout running in the openGym app right now (it is not in the history until it is finished): its exercises, each set with what is planned or done, supersets, and whether the app is open. Read it before logging when you are not sure what is in the session or which set comes next. When none is running it says what the app can start: today\'s planned session and the other routines.',
  schema: {},
  handler: async (_p, { env = process.env, fetchImpl } = {}) => {
    const cfg = liveConfig(env)
    const live = await readLive(cfg, fetchImpl ? { fetchImpl } : {})
    if (!live.snap) return { running: null, connected: false, message: NOT_CONNECTED }
    return sessionView(projectSession(live.snap, live.pending), live)
  },
}

const sideSchema = z.object({
  reps: z.number().int().min(1).max(LOG_LIMITS.maxReps),
  weight: z.number().min(0).optional().describe('This side\'s load when it differs from the set\'s weight.'),
  rir: z.number().min(0).max(10).optional(),
  rpe: z.number().min(6).max(10).optional(),
})
const liveSet = z.object({
  reps: z.number().int().min(1).max(LOG_LIMITS.maxReps).optional().describe('Reps done. Not with seconds, and not with left/right.'),
  seconds: z.number().min(1).max(LOG_LIMITS.maxSec).optional().describe('Seconds held (plank, hang).'),
  weight: z.number().min(0).optional().describe('Load in `unit`. Omit when the user did not say it: the weight the app has on that row stays (last time\'s, or the plan\'s), and a row without one takes the weight of the set before it. 0 for bodyweight.'),
  left: sideSchema.optional().describe('A per-side set: the left side\'s reps (and load). "10 each side at 20" is weight 20, left {reps: 10}, right {reps: 10}.'),
  right: sideSchema.optional().describe('The right side of a per-side set.'),
  warmup: z.boolean().optional().describe('Tick the next warm-up row of that exercise instead of a work set.'),
  rir: z.number().min(0).max(10).optional().describe('Reps in reserve, if the user said it. Not with rpe.'),
  rpe: z.number().min(6).max(10).optional().describe('RPE, if the user said it.'),
  minutes: z.number().int().min(1).max(LOG_LIMITS.maxCardioMin).optional().describe('Cardio only: whole minutes.'),
  speed: z.number().min(0).optional().describe('Cardio: average speed in speed_unit.'),
  distance: z.number().positive().optional().describe('Cardio: distance in km (miles with speed_unit mph), instead of the speed.'),
  incline: z.number().min(0).max(LOG_LIMITS.maxIncline).optional().describe('Cardio on foot: grade in percent.'),
})

export const logSets = {
  name: 'log_sets',
  description: [
    'Log sets into the workout that is running in the openGym app RIGHT NOW. This is the tool for anything the user is doing or just did in today\'s session: "did 8 at 60 on bench", "another set of 10", "superset of curls and pushdowns, 3 rounds". The set is ticked in the session on their screen, as if they had tapped it: the next open set of that exercise, or a new set after the last, or the exercise added to the session when it is not in it.',
    'One entry per set: "3 sets of 10 at 60" is three sets. Leave weight out when the user did not say it.',
    'An exercise already in the session wins over the library ("bench" means the bench press that is in the session). When a name matches several, or none, nothing is logged and `problems` lists candidates: ask, then call again with the id.',
    'Per-side work (lunges, one-arm rows): give left and right, each with its reps. Supersets: give the exercises done in turns the same `superset` label, listed next to each other.',
    'With no workout running it starts one: today\'s planned session or a freestyle one, per `if_no_session` (the default asks you to check with the user when a session is planned today).',
    'Use log_workout instead only for a session that is already over and is not the one in the app: yesterday\'s, or one done without the app.',
  ].join(' '),
  schema: {
    exercises: z.array(z.object({
      exercise: z.string().min(1).max(120).describe('Exercise name as the user said it, or an id from get_current_session or search_exercises.'),
      superset: z.string().max(20).optional().describe('A label ("A") shared by the exercises done in turns as one superset.'),
      sets: z.array(liveSet).min(1).max(LOG_LIMITS.maxSets),
    })).min(1).max(LOG_LIMITS.maxExercises),
    unit: z.enum(['kg', 'lb']).optional().describe('The unit the user gave weights in; defaults to the profile\'s.'),
    speed_unit: z.enum(['kmh', 'mph']).optional().describe('The unit of cardio speeds and distances; defaults to the profile\'s.'),
    if_no_session: z.enum(['ask', 'today', 'freestyle']).optional().describe('When no workout is running: "today" starts today\'s planned session and logs into it, "freestyle" starts an empty session, "ask" (default) logs nothing when a session is planned today and says so, and starts a freestyle one when nothing is planned.'),
    allow_repeat: z.boolean().optional().describe('Log it although the very same call was made seconds ago (it is taken for a retry otherwise).'),
  },
  handler: async (params, { env = process.env, fetchImpl, waitMs = liveWait(env), sleep = pause } = {}) => {
    const cfg = liveConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const live = await readLive(cfg, opts)
    if (!live.snap) return { logged: false, connected: false, message: NOT_CONNECTED }
    const S = getState() || { unit: live.snap.unit, customEx: [] }
    const p = projectSession(live.snap, live.pending)
    const at = Date.now()
    const events = []
    let started = null
    if (!p.active) {
      const mode = params.if_no_session || 'ask'
      const today = p.ready.today
      if (mode === 'ask' && today) {
        return { logged: false, no_session: true, today_plan: { name: today.name, exercises: today.entries.map(e => e.name || e.id) }, message: `No workout is running in the app, and "${today.name}" is planned for today. Ask the user whether these sets belong to it (call again with if_no_session: "today") or to a freestyle session ("freestyle"). Nothing was logged.` }
      }
      const from = mode === 'today' ? today : null
      if (mode === 'today' && !today) return { logged: false, no_session: true, message: 'No workout is running and nothing is planned for today. Call again with if_no_session: "freestyle", or start a routine with start_session. Nothing was logged.' }
      const wid = 'watch-as-' + crypto.randomBytes(6).toString('hex')
      events.push({ type: 'start', wid, routineIds: from ? from.routineIds : [], at })
      p.active = { id: wid, name: from?.name || 'Freestyle', start: at, entries: from ? from.entries.map(e => ({ ...e, sets: e.sets.map(r => ({ ...r })) })) : [], starting: true }
      started = p.active.name
    }
    const plan = planSets(S, p.active, params.exercises, { unit: params.unit, speedUnit: params.speed_unit || speedUnitOf(S), assist: p.assist, at })
    if (plan.problems) return { logged: false, problems: plan.problems, next: 'Nothing was logged. Settle these with the user (pick a candidate id, fix a set) and call again.' }
    events.push(...plan.events)
    // One rest for the call, after its last set: the others were done before it.
    const ticks = events.filter(e => e.type === 'setDone')
    ticks.slice(0, -1).forEach(e => { e.restEnd = 0 })
    const what = hashOf([p.active.starting ? 'new' : p.active.id, params.exercises, params.unit ?? null, params.speed_unit ?? null])
    if (!params.allow_repeat && retryOf(what, [...live.pending.map(e => e?.id), ...p.acked], at)) {
      return { logged: false, duplicate: true, message: 'The very same sets were sent a few seconds ago and are in the session (or on their way): nothing was added. If the user really did the same again, call with allow_repeat: true.' }
    }
    const ids = eventIds(what, at, events.length)
    events.forEach((e, k) => { e.id = ids[k] })
    await post(cfg, opts, events)
    const sets = plan.logged.reduce((n, e) => n + e.sets.length, 0)
    console.error(`[opengym-mcp] log_sets queued ${sets} sets (${plan.logged.length} exercises) for workout ${p.active.id}${started ? ', started' : ''}`)
    const shown = await applied(cfg, opts, ids, live, { waitMs, sleep })
    return {
      logged: true, workout: p.active.name, unit: params.unit || (S.unit === 'lb' ? 'lb' : 'kg'),
      ...(started ? { started_session: started } : {}),
      exercises: plan.logged, in_app: shown, when: whenShown(live, shown),
      ...(plan.notes.length ? { notes: plan.notes } : {}),
    }
  },
}

export const startSession = {
  name: 'start_session',
  description: 'Start a workout in the openGym app: today\'s planned session, a routine by name or id, or an empty freestyle session. The app opens it as if the user had tapped Start, with last time\'s weights filled in. Does nothing when a workout is already running. Use log_sets afterwards for what the user does.',
  schema: {
    routine: z.string().max(120).optional().describe('"today" for today\'s plan, a routine name or id, or omit for a freestyle session.'),
  },
  handler: async (params, { env = process.env, fetchImpl, waitMs = liveWait(env), sleep = pause } = {}) => {
    const cfg = liveConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const live = await readLive(cfg, opts)
    if (!live.snap) return { started: false, connected: false, message: NOT_CONNECTED }
    const p = projectSession(live.snap, live.pending)
    if (p.active) return { started: false, already_running: true, ...sessionView(p, live) }
    const said = String(params.routine ?? '').trim()
    let from = null
    if (said) {
      const all = [p.ready.today, ...p.ready.others].filter(Boolean)
      // A routine the app did not list as ready (it lists a handful): by the profile's own list.
      const S = getState()
      const own = (S?.routines || []).filter(r => r && r.id != null).map(r => ({ routineIds: [String(r.id)], name: String(r.name || ''), entries: [] }))
      const pool = [...all, ...own.filter(o => !all.some(a => a.routineIds.join('|') === o.routineIds.join('|')))]
      from = nameKey(said) === 'today' ? p.ready.today
        : pool.find(r => r.routineIds.includes(said)) || pool.filter(r => nameKey(r.name) === nameKey(said))[0]
          || (pool.filter(r => nameKey(r.name).includes(nameKey(said))).length === 1 ? pool.find(r => nameKey(r.name).includes(nameKey(said))) : null)
      if (!from) {
        return { started: false, problem: nameKey(said) === 'today' ? 'nothing is planned for today' : 'no routine matches', routines: pool.map(r => ({ name: r.name, routine_ids: r.routineIds })), next: 'Ask the user which one, or omit routine for a freestyle session. Nothing was started.' }
      }
    }
    const at = Date.now()
    const wid = 'watch-as-' + crypto.randomBytes(6).toString('hex')
    const ev = { id: `as-start-${at.toString(36)}-${wid.slice(-6)}`, type: 'start', wid, routineIds: from ? from.routineIds : [], at }
    await post(cfg, opts, [ev])
    console.error(`[opengym-mcp] start_session queued ${wid} (${from ? from.name : 'freestyle'})`)
    const shown = await applied(cfg, opts, [ev.id], live, { waitMs, sleep })
    return { started: true, name: from?.name || 'Freestyle', ...(from ? { exercises: from.entries.map(e => e.name || e.id) } : {}), in_app: shown, when: whenShown(live, shown).replace(/^It is in the running workout in the app now\.$/, 'It is running in the app now.') }
  },
}

export const finishSession = {
  name: 'finish_session',
  description: 'Finish the workout running in the openGym app and save it to the history, as tapping Finish does (PRs, next weights, the summary). Only when the user says they are done, and only with confirm: true. Sets left open are saved as not done. It cannot be undone from here; the saved workout can be edited or reopened in the app.',
  schema: {
    confirm: z.boolean().describe('Must be true: the user said to finish.'),
  },
  handler: async (params, { env = process.env, fetchImpl, waitMs = liveWait(env), sleep = pause } = {}) => {
    if (params.confirm !== true) return { finished: false, message: 'Finishing needs confirm: true, after the user said they are done.' }
    const cfg = liveConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const live = await readLive(cfg, opts)
    if (!live.snap) return { finished: false, connected: false, message: NOT_CONNECTED }
    const p = projectSession(live.snap, live.pending)
    if (!p.active) return { finished: false, message: 'No workout is running in the app (or its finish is already on its way).' }
    const done = p.active.entries.reduce((n, e) => n + e.sets.filter(r => r.done || r.sides?.L?.done || r.sides?.R?.done).length, 0)
    if (!done) return { finished: false, message: 'The running workout has no set done yet, so there is nothing to save. The user can discard it in the app.' }
    const at = Date.now()
    const ev = { id: `as-finish-${at.toString(36)}-${hashOf(p.active.id).slice(0, 6)}`, type: 'finish', wid: p.active.id, at }
    await post(cfg, opts, [ev])
    console.error(`[opengym-mcp] finish_session queued for workout ${p.active.id}`)
    const shown = await applied(cfg, opts, [ev.id], live, { waitMs, sleep })
    return {
      finished: true, workout: p.active.name, sets_done: done, in_app: shown,
      when: shown ? 'It is saved: the app shows its summary, and it is in the history (list_workouts) once the app has synced, usually within half a minute.' : 'The app finishes and saves it the moment it is in front on the phone.',
      next: 'Call after_workout_sweep once, save a refreshed weekly review from it with save_weekly_review, and tell the user in a few lines what today did.',
    }
  },
}

/* ---------- undo and swap (ASSIST_VERSION 2 in the app) ---------- */

const OLD_APP = what => `This version of the openGym app cannot ${what} from here: the user needs to update openGym on the phone (or do it in the app themselves). Nothing was sent.`
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
// A row's numbers as words, in the unit the app shows the exercise in.
// `open`: the sides of a row still to do, not the ones done.
function rowWords(row, entry, unit, open = false) {
  const load = w => (w > 0 ? ` at ${w} ${unit}` : '')
  if (row.sides) return ['L', 'R'].filter(k => open || row.sides[k].done).map(k => `${k === 'L' ? 'left' : 'right'} ${plural(row.sides[k].r ?? 0, 'rep', 'reps')}${load(row.sides[k].w)}`).join(', ')
  if (entry.mode === 'cardio') return row.min != null ? `${row.min} min` : 'cardio'
  if (row.sec != null && row.r == null) return `${row.sec} s${load(row.w)}`
  return `${row.r != null ? plural(row.r, 'rep', 'reps') : 'no reps'}${load(row.w)}`
}
function rowFields(row, entry, unit, open = false) {
  if (row.sides) return Object.fromEntries(['L', 'R'].filter(k => open || row.sides[k].done).map(k => [k === 'L' ? 'left' : 'right', { reps: row.sides[k].r, weight: row.sides[k].w }]))
  if (entry.mode === 'cardio') return row.min != null ? { minutes: row.min } : {}
  return { ...(row.sec != null && row.r == null ? { seconds: row.sec } : { reps: row.r }), weight: row.w, unit }
}
const nameIn = (S, e) => e.name || EXIDX[e.id]?.n || (S.customEx || []).find(c => c?.id === e.id)?.n || e.id

export const undoLastSet = {
  name: 'undo_last_set',
  description: [
    'Un-tick the set done most recently in the workout running in the openGym app ("undo that", "scratch the last set"), or the last one of `exercise`.',
    'As un-ticking it in the app does, the row stays in the workout, open, with its weight and reps: the next set logged of that exercise goes into it.',
    'Safe to repeat: the same call again within half a minute un-ticks nothing more. To un-tick the set before it as well, call again with allow_repeat: true.',
  ].join(' '),
  schema: {
    exercise: z.string().min(1).max(120).optional().describe('Only the last set of this exercise (a name as the user said it, or an id from get_current_session). Omit for the last set of the whole workout.'),
    allow_repeat: z.boolean().optional().describe('Un-tick another set although the very same call was made seconds ago (it is taken for a retry otherwise).'),
  },
  handler: async (params, { env = process.env, fetchImpl, waitMs = liveWait(env), sleep = pause } = {}) => {
    const cfg = liveConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const live = await readLive(cfg, opts)
    if (!live.snap) return { undone: false, connected: false, message: NOT_CONNECTED.replace('Nothing was logged.', 'Nothing was undone.') }
    const p = projectSession(live.snap, live.pending)
    if (!p.active) return { undone: false, message: 'No workout is running in the app, so there is no set to undo. Nothing was sent.' }
    if (p.assist < 2) return { undone: false, update_app: true, message: OLD_APP('undo a set') }
    const S = getState() || { unit: live.snap.unit, customEx: [] }
    let exId = null
    if (params.exercise != null) {
      const hit = withCustomsIndexed(S, () => resolveLive(S, p.active, params.exercise))
      if (hit.problem) return { undone: false, problem: hit.problem, ...(hit.candidates ? { candidates: hit.candidates } : {}), next: 'Ask the user which one, then call again with its id. Nothing was undone.' }
      if (!hit.inSession) return { undone: false, message: `${hit.name} is not in the running workout, so there is no set of it to undo. Nothing was sent.` }
      exId = hit.id
    }
    // Before looking for the last set: with the first undo laid over the session, the set before
    // it would look like the last one.
    const at = Date.now()
    const what = hashOf(['undo', p.active.id, exId])
    if (!params.allow_repeat && retryOf(what, [...live.pending.map(e => e?.id), ...p.acked], at)) {
      return { undone: false, duplicate: true, message: 'The same undo was sent a few seconds ago (it is applied, or on its way): nothing more was un-ticked. If the user wants the set before it un-ticked too, call again with allow_repeat: true.' }
    }
    const last = lastDone(p.active, exId)
    if (!last) return { undone: false, message: `No set${exId ? ' of ' + nameIn(S, p.active.entries.find(e => e.id === exId)) : ''} is done yet in the running workout, so there is nothing to undo. Nothing was sent.` }
    const { entry, entryIdx, setIdx, row } = last
    const ev = { id: eventIds(what, at, 1)[0], type: 'undo', wid: p.active.id, exId: entry.id, entryIdx, setIdx, ...(row.sid ? { sid: row.sid } : {}), at }
    await post(cfg, opts, [ev])
    const name = nameIn(S, entry)
    console.error(`[opengym-mcp] undo_last_set queued for workout ${p.active.id}`)
    const shown = await applied(cfg, opts, [ev.id], live, { waitMs, sleep })
    const unit = entry.unit || p.unit
    const words = rowWords(row, entry, unit)
    const label = `${row.warmup ? 'Warm-up set' : 'Set'} ${setIdx + 1} of ${name}`
    return {
      undone: true, workout: p.active.name,
      exercise: { id: entry.id, name }, set: setIdx + 1, ...(row.warmup ? { warmup: true } : {}),
      was: rowFields(row, entry, unit),
      message: `${label} (${words}) is un-ticked.`,
      left_on_screen: `${label} stays in the workout as an open set, its numbers kept (${words}), which is what un-ticking it in the app does to a planned set and to one added beyond the plan alike. The next ${name} set logged goes into it. Left open, it is saved as not done when the workout is finished; to take the row out, swipe it left in the app. A rest timer running for it is not stopped.`,
      ...(row.pend ? { note: 'That set had not reached the app yet: the app ticks it and then un-ticks it, in the order they were said.' } : {}),
      in_app: shown, when: whenShown(live, shown, 'It is un-ticked in the app now.'),
    }
  },
}

// The top work weight of the last session of exercise `id` in the profile's history, in its unit; null for none.
function lastWeight(S, id) {
  let e = null
  try { e = Array.isArray(S?.workouts) ? lastEntryFor(S, id) : null } catch { e = null }
  const ws = (e?.sets || []).filter(s => s?.done && !isWarmupRow(s)).map(s => num(s.w)).filter(w => w > 0)
  return ws.length ? Math.max(...ws) : null
}

export const swapExercise = {
  name: 'swap_exercise',
  description: [
    'Swap an exercise of the workout running in the openGym app for another one from the library ("swap bench for dumbbell press", "the rack is taken, do leg press instead"), the way the app\'s Coach swaps one.',
    'Sets already done stay with the old exercise: they are history. Its open sets move to the new one, as many as were left, with the plan\'s reps, at the weight the user last used on the new exercise (none when they never did it).',
    'Not started yet, the new exercise takes its place (in its superset, if it was in one); under way, it goes in right after it (after its superset), on its own.',
    'An exercise in the session wins over the library for `from`; for either name that matches several, nothing is swapped and the candidates come back: ask, then call again with the id.',
  ].join(' '),
  schema: {
    from: z.string().min(1).max(120).describe('The exercise in the running workout to swap out: a name as the user said it, or an id from get_current_session.'),
    to: z.string().min(1).max(120).describe('The library exercise to do instead: a name, or an id from search_exercises.'),
  },
  handler: async (params, { env = process.env, fetchImpl, waitMs = liveWait(env), sleep = pause } = {}) => {
    const cfg = liveConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const live = await readLive(cfg, opts)
    if (!live.snap) return { swapped: false, connected: false, message: NOT_CONNECTED.replace('Nothing was logged.', 'Nothing was swapped.') }
    const p = projectSession(live.snap, live.pending)
    if (!p.active) return { swapped: false, message: 'No workout is running in the app, so there is nothing to swap. Nothing was sent.' }
    if (p.assist < 2) return { swapped: false, update_app: true, message: OLD_APP('swap an exercise') }
    // Before anything else: with the first swap laid over the session, the second would find
    // `from` gone or `to` there already, and say so instead.
    const at = Date.now()
    const what = hashOf(['swap', p.active.id, nameKey(params.from), nameKey(params.to)])
    if (retryOf(what, [...live.pending.map(e => e?.id), ...p.acked], at)) {
      return { swapped: false, duplicate: true, message: 'That swap was sent a few seconds ago (it is applied, or on its way): nothing more was changed.' }
    }
    const S = getState() || { unit: live.snap.unit, customEx: [] }
    const A = p.active
    const inSession = () => A.entries.map(e => nameIn(S, e))
    const from = withCustomsIndexed(S, () => resolveLive(S, A, params.from))
    if (from.problem) return { swapped: false, field: 'from', problem: from.problem, ...(from.candidates ? { candidates: from.candidates } : {}), next: 'Ask the user which one, then call again with its id. Nothing was swapped.' }
    if (!from.inSession) return { swapped: false, field: 'from', message: `${from.name} is not in the running workout, so it cannot be swapped out. Nothing was sent.`, in_session: inSession() }
    // `to` from the library, as log_workout resolves it; a name the library cannot settle that is
    // in the session ("curls") is the exercise already there.
    const to = withCustomsIndexed(S, () => resolveExercise(S, params.to))
    const here = to.problem ? withCustomsIndexed(S, () => resolveLive(S, A, params.to)) : null
    if (here?.inSession) return { swapped: false, field: 'to', message: `${here.name} is in the running workout already. Nothing was sent: log its sets with log_sets, or name another exercise.`, in_session: inSession() }
    if (to.problem) return { swapped: false, field: 'to', problem: to.problem, ...(to.candidates ? { candidates: to.candidates } : {}), next: 'Ask the user which one (search_exercises helps), then call again with its id. Nothing was swapped.' }
    if (to.id === from.id) return { swapped: false, field: 'to', message: `${from.name} is the exercise being swapped out: name another one. Nothing was sent.` }
    if (!EXIDX[to.id]) return { swapped: false, field: 'to', message: `${to.name} is one of the user's own exercises: a swap from here goes to a library exercise only. The user can swap to it in the app (the exercise's menu, Swap exercise). Nothing was sent.` }
    if (A.entries.some(e => e.id === to.id)) return { swapped: false, field: 'to', message: `${to.name} is in the running workout already. Nothing was sent: log its sets with log_sets, or name another exercise.`, in_session: inSession() }
    // The occurrence with sets still to do (an exercise can be in a workout twice).
    const same = A.entries.map((e, k) => [e, k]).filter(([e]) => e.id === from.id)
    const [entry, entryIdx] = same.find(([e]) => openWork(e) > 0) || same[0]
    const open = openWork(entry)
    if (!open) return { swapped: false, message: `Every set of ${from.name} is done (or only warm-ups are left), so there is nothing to move. Nothing was sent: to do ${to.name} now, log it with log_sets (it is added to the workout).` }
    const toCardio = isCardio(to.id)
    if ((entry.mode === 'cardio') !== toCardio) return { swapped: false, message: `${from.name} is ${entry.mode === 'cardio' ? 'cardio' : 'a lift'} and ${to.name} is ${toCardio ? 'cardio' : 'a lift'}: its sets do not carry over. Nothing was sent: log ${to.name} with log_sets instead (it is added to the workout).` }
    const ev = { id: eventIds(what, at, 1)[0], type: 'swap', wid: A.id, exId: entry.id, entryIdx, to: to.id, at }
    await post(cfg, opts, [ev])
    console.error(`[opengym-mcp] swap_exercise queued for workout ${A.id}`)
    const shown = await applied(cfg, opts, [ev.id], live, { waitMs, sleep })
    const kept = entry.sets.filter(anyDone).length
    const grouped = !!entry.group
    const where = kept
      ? `${from.name} keeps its ${plural(kept, 'done set', 'done sets')}, and ${to.name} goes in right after it${grouped ? ', after its superset, on its own' : ''} with the ${plural(open, 'open set', 'open sets')}.`
      : `${to.name} takes the place of ${from.name}${grouped ? ', in its superset' : ''}, with its ${plural(open, 'open set', 'open sets')}.`
    // What the app built, once it has; else what it builds from.
    let rows = null, built = null
    if (shown) {
      try {
        const now = await readLive(cfg, opts)
        const e = projectSession(now.snap, now.pending).active?.entries.find(x => x.id === to.id && !x.swapping)
        const work = e ? e.sets.filter(r => !r.warmup && !anyDone(r)) : []
        if (work.length) {
          rows = work.map(r => rowFields(r, e, e.unit || p.unit, true))
          built = `In the app its open sets are: ${work.map(r => rowWords(r, e, e.unit || p.unit, true)).join('; ')}.`
        }
      } catch { rows = null }
    }
    const lw = lastWeight(S, to.id)
    const unit = S.unit === 'lb' ? 'lb' : 'kg'
    const load = rows ? built
      : lw != null ? `Its sets start from the weight the user last used on it, ${lw} ${unit}.`
        : `The user has not logged ${to.name} before, so its sets have no weight yet: give it with the first set.`
    return {
      swapped: true, workout: A.name,
      from: { id: from.id, name: from.name, ...(String(params.from).trim() !== from.name ? { you_said: params.from } : {}), done_sets_kept: kept },
      to: { id: to.id, name: to.name, ...(String(params.to).trim() !== to.name ? { you_said: params.to } : {}), sets_moved: open, ...(rows ? { open_sets: rows } : lw != null ? { last_weight: lw, unit } : { last_weight: null }) },
      placed: kept ? 'after' : 'in_place',
      ...(grouped ? { superset: kept ? 'left' : 'kept' } : {}),
      message: [where, load].filter(Boolean).join(' '),
      in_app: shown, when: whenShown(live, shown, 'It is swapped in the app now.'),
    }
  },
}

export const LIVE_TOOLS = [getCurrentSession, logSets, startSession, finishSession, undoLastSet, swapExercise]
