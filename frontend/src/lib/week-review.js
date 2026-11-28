// The weekly review an assistant writes into the app (the MCP tools get_week_context,
// save_weekly_review, get_weekly_review): the facts of one training week against the week before,
// small enough to hand over whole, and the review written from them, stored one per week.
//
// The week is the profile's own (Settings, first day of the week: lib/format.js weekStartOf), so
// the review and the app's week strip and streak count the same days.
//
// Stored per week, keyed by the day the week starts, the way a day's note is (lib/day-notes.js):
//
//   S.weekReviews = { '2026-11-23': { at, by: 'claude', headline, changed: [...], next: [...], goals?: [...], _ts }, … }
//
// Each week is one entry with its own time (`_ts`), so a review written on one device and another
// week's written elsewhere both stay (lib/sync-merge.js mergeStampedMap), and writing a week again
// replaces it. The newest REVIEW_LIMITS.keep weeks are kept; an older one is taken out on the next
// save. (A device that still holds a review taken out this way can bring it back with a sync; it
// is then past the newest weeks, read by nobody, and taken out again on the next save.)
import { weekStartOf, weekKey, isoOf, DAYN } from './format.js'
import { sessionVolume, workoutDuration, effectiveRoutineIds } from './history.js'
import { bestSetOf } from './onerm.js'
import { activitiesOf } from './activities.js'
import { inbodyScans, inbodyFinding } from './inbody.js'
import { queueView } from './queue.js'
import { goalStatus, goalBrief, cleanLine, daysBetween } from './body-goals.js'
import { estimateBody } from './body-estimate.js'
import { groupSetsOf, cardioMinutes, exerciseName, isCardioEntry, workingSets, GROUP_IDS } from './group-sets.js'
import { highestStamp } from './sync-merge.js'

const ISO = /^\d{4}-\d{2}-\d{2}$/
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const list = v => (Array.isArray(v) ? v : [])
const round = (x, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d) }
const realDate = v => typeof v === 'string' && ISO.test(v) && isoOf(new Date(v + 'T12:00:00')) === v
const short = iso => DAYN[new Date(iso + 'T12:00:00').getDay()].slice(0, 3)
// Scans older than this are flagged in the week's one line about them.
const SCAN_OLD_DAYS = 28

export const REVIEW_LIMITS = { headline: 140, line: 200, lines: 6, goals: 4, keep: 26 }

/**
 * The day the week `week` starts on, for profile `S` as of `now`: 'this' (the default), 'last', or
 * any date in the week. Null for something that is not one of these, or a week still to come.
 */
export function weekStartFor(S, week = 'this', { now = Date.now() } = {}) {
  const ws = weekStartOf(S)
  const today = isoOf(new Date(now))
  const day = week === 'this' || week == null ? today : week === 'last' ? addDays(today, -7) : realDate(week) ? week : null
  if (!day) return null
  const start = weekKey(day, ws)
  return start > today ? null : start
}

const inWeek = (d, start) => typeof d === 'string' && d >= start && d <= addDays(start, 6)
const workoutsIn = (S, start) => list(S?.workouts).filter(w => w && inWeek(w.d, start))
  .sort((a, b) => String(a.d).localeCompare(String(b.d)) || (Number(a.start) || 0) - (Number(b.start) || 0))
const unitOf = S => (S?.unit === 'lb' ? 'lb' : 'kg')

/** One set as a person says it: "100 kg × 5". */
export const setText = (w, r, unit) => (w > 0 ? `${round(w, 2)} ${unit} × ${r}` : `${r} reps`)

function weekTotals(S, workouts) {
  const minutes = Math.round(workouts.reduce((n, w) => n + workoutDuration(w), 0) / 60000)
  const volume = Math.round(workouts.reduce((n, w) => n + sessionVolume(w, S), 0))
  return { count: workouts.length, minutes, volume }
}

function cardioOf(S, workouts, start) {
  const lifted = workouts.reduce((n, w) => n + cardioMinutes(w, S), 0)
  const other = activitiesOf(S).filter(a => inWeek(a.d, start))
  return { min: lifted + other.reduce((n, a) => n + a.min, 0), activities: other }
}

function avgWeight(S, start) {
  const ws = list(S?.bodyweight).filter(b => b && inWeek(b.d, start) && Number(b.w) > 0).map(b => Number(b.w))
  return ws.length ? { avg: round(ws.reduce((a, b) => a + b, 0) / ws.length, 1), n: ws.length } : null
}

// What the plan held for each day of the week up to today, against what was done.
function adherence(S, start, today, workouts) {
  const P = { ...S, routines: list(S?.routines), week: isMap(S?.week) ? S.week : {}, dayPlan: isMap(S?.dayPlan) ? S.dayPlan : {} }
  const hasPlan = Object.values(P.week).some(v => [].concat(v || []).length) || !!queueView(P, today)
  if (!hasPlan) return null
  const done = new Set(workouts.map(w => w.d))
  const nameOf = id => P.routines.find(r => r.id === id)?.name || id
  let planned = 0, hit = 0, ahead = 0
  const missed = []
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i)
    const ids = effectiveRoutineIds(P, d, today)
    if (!ids.length) continue
    // Today counts once it is done; until then it is still to come.
    if (d > today || (d === today && !done.has(d))) { ahead++; continue }
    planned++
    if (done.has(d)) hit++
    else missed.push(`${short(d)} ${ids.map(nameOf).join(' + ')}`)
  }
  const plannedDays = new Set(Array.from({ length: 7 }, (_, i) => addDays(start, i)).filter(d => effectiveRoutineIds(P, d, today).length))
  const extra = [...done].filter(d => !plannedDays.has(d)).length
  const q = queueView(P, today)
  return {
    planned_days: planned, done: hit, ...(missed.length ? { missed } : {}), ...(extra ? { unplanned_sessions: extra } : {}),
    ...(ahead ? { still_planned: ahead } : {}),
    ...(q ? { coach_week: `${q.items.filter(i => i.state === 'done').length} of ${q.items.length} sessions done` } : {}),
  }
}

/**
 * The one line about the latest InBody scan: its date and age, and how weight, muscle and fat
 * moved since the scan before (lib/inbody.js inbodyFinding). Never the whole scan. Null with none.
 */
export function scanLine(S, { now = Date.now() } = {}) {
  const today = isoOf(new Date(now))
  const [cur, prev] = inbodyScans(S).filter(s => s.d <= today)
  if (!cur) return null
  const age = daysBetween(cur.d, today)
  const sign = x => (x > 0 ? '+' : '') + x
  const f = inbodyFinding(cur, prev || null)
  const what = f
    ? `since ${prev.d}: weight ${sign(f.weight.diff)} kg, muscle ${sign(f.muscle.diff)} kg, fat ${sign(f.fat.diff)} kg`
    : ['w', 'smm', 'fat'].filter(k => cur.v[k] != null).map(k => `${{ w: 'weight', smm: 'muscle', fat: 'fat' }[k]} ${round(cur.v[k], 1)} kg`).join(', ')
  return `Latest scan ${cur.d} (${age === 0 ? 'today' : age === 1 ? 'yesterday' : `${age} days ago`}${age > SCAN_OLD_DAYS ? ', old' : ''})${what ? ': ' + what : ''}.`
}

/**
 * The compact facts of one week (weekStartFor's `week`) against the week before, as of `now`, for
 * an assistant to write a review from. Null for a week that cannot be read (weekStartFor).
 * Every number is the app's own: sessions and their time and volume (lib/history.js), working sets
 * per muscle group (lib/group-sets.js, the muscle model of the maps), the records the app gave,
 * cardio minutes (cardio sets and runs, rides, matches), the weigh-ins' mean, the plan against
 * what was done, the goals (lib/body-goals.js) and the latest scan as one line.
 */
export function weekContext(S, { now = Date.now(), week = 'this' } = {}) {
  const start = weekStartFor(S, week, { now })
  if (!start) return null
  const today = isoOf(new Date(now))
  const end = addDays(start, 6)
  const prevStart = addDays(start, -7)
  const unit = unitOf(S)
  const ws = workoutsIn(S, start), prev = workoutsIn(S, prevStart)
  const sets = groupSetsOf(ws, S), setsBefore = groupSetsOf(prev, S)
  const records = []
  for (const w of ws) {
    for (const id of new Set(list(w.prs))) {
      const e = list(w.entries).find(x => x?.id === id)
      const best = e ? bestSetOf(e) : null
      records.push({ exercise: exerciseName(id, S, e), date: w.d, ...(best ? { set: setText(best.w, best.r, unit) } : {}) })
    }
  }
  const cardio = cardioOf(S, ws, start), cardioBefore = cardioOf(S, prev, prevStart)
  const weight = avgWeight(S, start), weightBefore = avgWeight(S, prevStart)
  const goals = goalBrief(goalStatus(S, { now }), estimateBody(S, { now }))
  const scan = scanLine(S, { now })
  const saved = reviewOf(S, start)
  const thisTotals = weekTotals(S, ws), lastTotals = weekTotals(S, prev)
  return {
    week: { start, end, ...(end >= today ? { days_so_far: daysBetween(start, today) + 1 } : {}) },
    unit,
    sessions: {
      ...thisTotals,
      days: ws.map(w => ({
        date: w.d, day: short(w.d), name: w.name || 'Workout',
        min: Math.round(workoutDuration(w) / 60000), volume: Math.round(sessionVolume(w, S)),
      })),
    },
    last_week: lastTotals,
    // [this week, last week] per group that had any.
    sets_by_group: Object.fromEntries(GROUP_IDS.filter(g => sets[g] || setsBefore[g]).map(g => [g, [sets[g], setsBefore[g]]])),
    ...(records.length ? { records: records.slice(0, 8) } : {}),
    cardio_min: [cardio.min, cardioBefore.min],
    ...(cardio.activities.length ? { activities: cardio.activities.slice(0, 6).map(a => `${short(a.d)} ${a.title || a.sport} ${a.min} min`) } : {}),
    ...(weight || weightBefore ? { weight: { avg: weight?.avg ?? null, avg_last: weightBefore?.avg ?? null, weigh_ins: weight?.n || 0, ...(weight && weightBefore ? { change: round(weight.avg - weightBefore.avg, 1) } : {}) } } : {}),
    ...(() => { const p = adherence(S, start, today, ws); return p ? { plan: p } : {} })(),
    ...(goals.length ? { goals } : {}),
    ...(scan ? { scan } : {}),
    ...(saved ? { saved_review: { written: new Date(saved.at).toISOString(), headline: saved.headline } } : {}),
  }
}

/**
 * The three figures beside a weekly review, each against the week before: sessions, working sets
 * (ticked-off sets that are not warm-ups or cardio) and the mean weigh-in. `start` is any day of
 * the week (it is taken to its first day). Returns
 *   { week, sessions: { count, last }, sets: { count, change }, weight: { avg, change } }
 * `weight.avg` is null with no weigh-in that week, `weight.change` null when either week has none.
 */
export function weekFigures(S, start) {
  const from = realDate(start) ? weekKey(start, weekStartOf(S)) : null
  if (!from) return null
  const prev = addDays(from, -7)
  const ws = workoutsIn(S, from), before = workoutsIn(S, prev)
  const setsOf = xs => xs.reduce((n, w) => n + list(w.entries).filter(e => !isCardioEntry(e, S)).reduce((m, e) => m + workingSets(e).length, 0), 0)
  const a = avgWeight(S, from), b = avgWeight(S, prev)
  const sets = setsOf(ws)
  return {
    week: from,
    sessions: { count: ws.length, last: before.length },
    sets: { count: sets, change: sets - setsOf(before) },
    weight: { avg: a?.avg ?? null, change: a && b ? round(a.avg - b.avg, 1) : null },
  }
}

// ---- Stored reviews --------------------------------------------------------------------------

const lineProblems = (field, v, max, maxLines, need) => {
  const out = []
  if (v == null) { if (need) out.push({ field, problem: 'needs at least one line' }); return { lines: [], problems: out } }
  if (!Array.isArray(v)) return { lines: [], problems: [{ field, problem: 'must be a list of short lines' }] }
  if (v.length > maxLines) out.push({ field, problem: `has ${v.length} lines; ${maxLines} at most` })
  const lines = []
  v.forEach((x, i) => {
    if (typeof x !== 'string') { out.push({ field: `${field}[${i}]`, problem: 'must be text' }); return }
    const s = cleanLine(x)
    if (!s) return
    if (s.length > max) out.push({ field: `${field}[${i}]`, problem: `is ${s.length} characters; ${max} at most` })
    lines.push(s)
  })
  if (need && !lines.length && !out.length) out.push({ field, problem: 'needs at least one line' })
  return { lines, problems: out }
}

/**
 * A review as given, checked: { headline, changed: [], next: [], goals?: [] }, plain text. Too long
 * is refused, not cut. Returns { problems: [{ field, problem }] } with every problem at once, or { review }.
 */
export function cleanReview(input) {
  const L = REVIEW_LIMITS
  const problems = []
  const headline = cleanLine(input?.headline)
  if (!headline) problems.push({ field: 'headline', problem: 'is needed: one sentence on the week' })
  else if (headline.length > L.headline) problems.push({ field: 'headline', problem: `is ${headline.length} characters; ${L.headline} at most` })
  const changed = lineProblems('changed', input?.changed, L.line, L.lines, true)
  const next = lineProblems('next', input?.next, L.line, L.lines, true)
  const goals = lineProblems('goals', input?.goals, L.line, L.goals, false)
  problems.push(...changed.problems, ...next.problems, ...goals.problems)
  if (problems.length) return { problems }
  return { review: { headline, changed: changed.lines, next: next.lines, ...(goals.lines.length ? { goals: goals.lines } : {}) } }
}

/**
 * Saves the review `input` (cleanReview) of week `week` (weekStartFor) in `S` (mutated), written by
 * `by`, replacing one already there. Keeps the newest REVIEW_LIMITS.keep weeks.
 * Returns { problems } and leaves `S` alone, or { week, review, replaced }.
 */
export function saveReview(S, week, input, { now = Date.now(), by = 'claude' } = {}) {
  const start = weekStartFor(S, week, { now })
  const checked = cleanReview(input)
  const problems = [...(start ? [] : [{ field: 'week', problem: "must be 'this', 'last' or a date of a week that has begun" }]), ...(checked.problems || [])]
  if (problems.length) return { problems }
  const stamp = Math.max(now, highestStamp(S) + 1)
  const map = isMap(S.weekReviews) ? { ...S.weekReviews } : {}
  const replaced = !!readEntry(map[start])
  map[start] = { at: now, by: cleanLine(by).slice(0, 20) || 'claude', ...checked.review, _ts: stamp }
  const keys = Object.keys(map).filter(k => realDate(k)).sort().reverse()
  for (const k of Object.keys(map)) if (!realDate(k) || keys.indexOf(k) >= REVIEW_LIMITS.keep) delete map[k]
  S.weekReviews = map
  S._ts = Math.max(Number(S._ts) || 0, stamp)
  return { week: start, review: reviewOf(S, start), replaced }
}

// A stored entry read back, or null for a cleared or broken one.
function readEntry(e) {
  if (!isMap(e)) return null
  const headline = cleanLine(e.headline).slice(0, REVIEW_LIMITS.headline)
  if (!headline) return null
  const lines = (v, n) => list(v).filter(x => typeof x === 'string').map(cleanLine).filter(Boolean).slice(0, n).map(s => s.slice(0, REVIEW_LIMITS.line))
  const goals = lines(e.goals, REVIEW_LIMITS.goals)
  return {
    at: Number(e.at) > 0 ? Number(e.at) : Number(e._ts) || 0, by: cleanLine(e.by).slice(0, 20) || 'claude',
    headline, changed: lines(e.changed, REVIEW_LIMITS.lines), next: lines(e.next, REVIEW_LIMITS.lines), ...(goals.length ? { goals } : {}),
  }
}

/** The review of the week starting `start`, or null: { week, at, by, headline, changed, next, goals? }. */
export function reviewOf(S, start) {
  const r = readEntry(isMap(S?.weekReviews) ? S.weekReviews[start] : null)
  return r ? { week: start, ...r } : null
}

/** Every review kept, newest week first. */
export function reviewsOf(S) {
  const map = isMap(S?.weekReviews) ? S.weekReviews : {}
  return Object.keys(map).filter(realDate).sort().reverse().slice(0, REVIEW_LIMITS.keep).map(k => reviewOf(S, k)).filter(Boolean)
}
