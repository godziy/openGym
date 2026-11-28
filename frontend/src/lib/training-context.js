// What an assistant needs to answer "plan today's workout", "what's next?" or "make today
// lighter" in a chat (the MCP tool get_training_context), and nothing more: today and what the
// plan has for it, this week day by day, last week in short, how long each muscle group has
// rested, the goals, the body in one line, the time there is, and the exercises this person
// actually does, per group, with how they went last time. A plan built from it uses their own
// exercise list and their own numbers.
//
// It leaves out on purpose the full history, the catalogue and the whole scan: the tools that
// have those (list_workouts, search_exercises, get_body_composition) are there when one is needed.
import { isoOf, weekStartOf, weekKey, DAYN } from './format.js'
import { effectiveRoutineIds, nextTrainingDay, modeOf, workoutAt } from './history.js'
import { bestSetOf } from './onerm.js'
import { fatigueOf } from './recovery.js'
import { fatigueStateOf } from './recovery-view.js'
import { activityStimuli } from './activities.js'
import { weightRate } from './bodyweight.js'
import { inbodyScans } from './inbody.js'
import { goalStatus, goalLines, daysBetween } from './body-goals.js'
import { estimateBody } from './body-estimate.js'
import { groupSetsOf, groupsTrained, cardioMinutes, mainGroupOf, workingSets, isCardioEntry, exerciseName, GROUP_IDS } from './group-sets.js'
import { MUSCLE_GROUPS } from './muscle-filter.js'

const DAY = 86400000
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const list = v => (Array.isArray(v) ? v : [])
const round = (x, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d) }
const short = iso => DAYN[new Date(iso + 'T12:00:00').getDay()].slice(0, 3)
const LB_TO_KG = 0.45359237
const daysText = n => (n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`)

export const MINUTES_DEFAULT = 120
export const MINUTES_RANGE = [20, 300]
// The window "the exercises you use" is read over, and how many per group.
export const HABIT_DAYS = 56
export const PER_GROUP = 3
const SCAN_OLD_DAYS = 28

// A profile with the plan's fields always there: the plan readers index them directly.
const planned = S => ({ ...S, routines: list(S?.routines), week: isMap(S?.week) ? S.week : {}, dayPlan: isMap(S?.dayPlan) ? S.dayPlan : {} })

/**
 * The best set of an entry as a person says it, with how many working sets there were:
 * "87.5 kg × 6, 4 sets", "8 reps, 4 sets", "45 s, 3 sets", "20 min". Null when nothing was done.
 */
export function topSetText(e, S) {
  const sets = workingSets(e)
  if (!sets.length) return null
  const unit = S?.unit === 'lb' ? 'lb' : 'kg'
  const n = sets.length > 1 ? `, ${sets.length} sets` : ''
  if (isCardioEntry(e, S)) {
    const min = Math.round(sets.reduce((m, s) => m + (Number(s.min) || (Number(s.sec) || 0) / 60), 0))
    const speed = Math.max(0, ...sets.map(s => Number(s.speed) || 0))
    return `${min} min${speed ? ` at ${round(speed, 1)} km/h` : ''}`
  }
  if (modeOf({ ...(e.target || {}), id: e.id }) === 'time') {
    const top = sets.reduce((a, s) => ((Number(s.sec) || 0) > (Number(a.sec) || 0) ? s : a), sets[0])
    return `${Number(top.sec) || 0} s${Number(top.w) > 0 ? ` with ${round(Number(top.w), 2)} ${unit}` : ''}${n}`
  }
  // The best by the estimated max (lib/onerm.js, which reads each side of a per-side set), else
  // the heaviest set: past the rep cap there is no estimate, and a 15-rep raise is still a set.
  const best = bestSetOf(e) || sets.reduce((a, s) => {
    const w = Number(s.w) || 0, r = Number(s.r) || 0
    return !a || w > a.w || (w === a.w && r > a.r) ? { w, r } : a
  }, null)
  return best.w > 0 ? `${round(best.w, 2)} ${unit} × ${best.r}${n}` : `${best.r} reps${n}`
}

// The exercises of one routine as the plan sets them out: "barbell full squat 5×5 117.5".
function routineLines(S, ids) {
  const unit = S?.unit === 'lb' ? 'lb' : 'kg'
  const out = []
  for (const id of ids) {
    const r = list(S.routines).find(x => x?.id === id)
    for (const c of list(r?.ex)) {
      if (!c?.id) continue
      const name = exerciseName(c.id, S)
      if (modeOf(c) === 'cardio') out.push(`${name} ${c.min || 20} min`)
      else if (modeOf(c) === 'time') out.push(`${name} ${c.sets || 1}×${c.sec || 45} s`)
      else out.push(`${name} ${c.sets || 1}×${c.reps || ''}${Number(c.weight) > 0 ? ` ${round(Number(c.weight), 2)} ${unit}` : ''}`)
    }
  }
  return out.slice(0, 12)
}

// When each group last had a full set of work: { chest: 'YYYY-MM-DD', … }.
function lastTrained(S, workouts) {
  const out = {}
  for (const w of workouts) {
    for (const g of groupsTrained(w, S)) if (!out[g] || w.d > out[g]) out[g] = w.d
  }
  return out
}

// The recovery model's reading of each group: the most tired of its muscles (lib/recovery.js,
// the Stats map's), 'ready', 'recovering' or 'fatigued'.
function recoveryOf(S, now) {
  const last = list(S?.bodyweight).filter(b => Number(b?.w) > 0).sort((a, b) => String(b.d).localeCompare(String(a.d)))[0]
  const bodyweightKg = last ? (S.unit === 'lb' ? Number(last.w) * LB_TO_KG : Number(last.w)) : undefined
  let fatigue = {}
  try { fatigue = fatigueOf(list(S?.workouts), now, { unit: S?.unit, bodyweightKg, activities: activityStimuli(S, now) }) || {} } catch { fatigue = {} }
  return Object.fromEntries(MUSCLE_GROUPS.map(g => [g.id, fatigueStateOf(Math.max(0, ...g.muscles.map(m => Number(fatigue[m]) || 0)))]))
}

/** The body in one line: the latest weigh-in and its four-week trend, the latest scan's date and three numbers. */
export function bodyLine(S, { now = Date.now() } = {}) {
  const today = isoOf(new Date(now))
  const unit = S?.unit === 'lb' ? 'lb' : 'kg'
  const parts = []
  const last = list(S?.bodyweight).filter(b => b?.d && b.d <= today && Number(b.w) > 0).sort((a, b) => b.d.localeCompare(a.d))[0]
  if (last) {
    const r = weightRate(S.bodyweight, { now, days: 28 })
    parts.push(`Weight ${round(Number(last.w), 1)} ${unit} on ${last.d}${r.enough ? `, trend ${r.perWeek > 0 ? '+' : ''}${round(r.perWeek, 2)} ${unit} a week over four weeks` : ''}.`)
  }
  const scan = inbodyScans(S).filter(s => s.d <= today)[0]
  if (scan) {
    const age = daysBetween(scan.d, today)
    const nums = [scan.v.pbf != null && `body fat ${round(scan.v.pbf, 1)}%`, scan.v.smm != null && `muscle ${round(scan.v.smm, 1)} kg`, scan.v.fat != null && `fat mass ${round(scan.v.fat, 1)} kg`].filter(Boolean)
    parts.push(`Latest scan ${scan.d}, ${age} days ago${age > SCAN_OLD_DAYS ? ' (old)' : ''}${nums.length ? ': ' + nums.join(', ') : ''}.`)
  }
  return parts.length ? parts.join(' ') : null
}

/**
 * The exercises this person does most, per main group (lib/group-sets.js mainGroupOf), over the
 * last HABIT_DAYS: { chest: ['barbell bench press (0025): 87.5 kg × 6, 4 sets on 2026-11-23, 8 times'], … }.
 * Ordered by how often, then how recently; PER_GROUP each. Cardio is its own group.
 */
export function usualExercises(S, { now = Date.now() } = {}) {
  const from = isoOf(new Date(now - HABIT_DAYS * DAY)), today = isoOf(new Date(now))
  const by = new Map()
  const ws = list(S?.workouts).filter(w => w?.d && w.d >= from && w.d <= today).sort((a, b) => (workoutAt(a) || 0) - (workoutAt(b) || 0))
  for (const w of ws) {
    for (const e of list(w.entries)) {
      if (e?.id == null || !workingSets(e).length) continue
      const had = by.get(e.id) || { id: e.id, times: 0, seen: new Set() }
      if (!had.seen.has(w.id ?? w.d)) { had.seen.add(w.id ?? w.d); had.times++ }
      had.last = { d: w.d, e }
      by.set(e.id, had)
    }
  }
  const out = {}
  for (const x of by.values()) {
    const g = mainGroupOf(x.last.e, S)
    if (!g) continue
    ;(out[g] = out[g] || []).push(x)
  }
  const order = [...GROUP_IDS, 'cardio']
  return Object.fromEntries(order.filter(g => out[g]).map(g => [g, out[g]
    .sort((a, b) => b.times - a.times || b.last.d.localeCompare(a.last.d))
    .slice(0, PER_GROUP)
    .map(x => `${exerciseName(x.id, S, x.last.e)} (${x.id}): ${topSetText(x.last.e, S)} on ${x.last.d}, ${x.times} time${x.times === 1 ? '' : 's'}`)]))
}

/**
 * The context for planning today, as of `now`, for a session of `minutes` (MINUTES_RANGE, 120 by
 * default). Keys are snake_case, as the MCP tools answer, and ordered by how much they help.
 */
export function trainingContext(S, { now = Date.now(), minutes = MINUTES_DEFAULT } = {}) {
  const P = planned(S || {})
  const today = isoOf(new Date(now))
  const ws = weekStartOf(P)
  const start = weekKey(today, ws)
  const workouts = list(P.workouts).filter(w => w?.d && w.d <= today)
  const nameOf = id => P.routines.find(r => r.id === id)?.name || id
  const todayIds = effectiveRoutineIds(P, today, today)
  const doneToday = workouts.filter(w => w.d === today)
  const next = nextTrainingDay(P, today)

  const inRange = (w, a, b) => w.d >= a && w.d <= b
  const thisWeek = workouts.filter(w => inRange(w, start, today)).sort((a, b) => (workoutAt(a) || 0) - (workoutAt(b) || 0))
  const lastWeek = workouts.filter(w => inRange(w, addDays(start, -7), addDays(start, -1)))
  const lastSets = groupSetsOf(lastWeek, P)
  const trained = lastTrained(P, workouts)
  const recovery = recoveryOf(P, now)
  // The cardio a session of theirs has had of late: the mean over the last two weeks' sessions, so a
  // plan can split the visit's time between lifting and cardio the way this person does.
  const recent = workouts.filter(w => w.d >= addDays(today, -13))
  const cardioPerSession = recent.length ? Math.round(recent.reduce((n, w) => n + cardioMinutes(w, P), 0) / recent.length) : null
  const mins = Math.min(MINUTES_RANGE[1], Math.max(MINUTES_RANGE[0], Math.round(Number(minutes) || MINUTES_DEFAULT)))

  return {
    today: {
      date: today, day: DAYN[new Date(today + 'T12:00:00').getDay()],
      planned: todayIds.map(nameOf),
      ...(todayIds.length ? { plan: routineLines(P, todayIds) } : {}),
      ...(doneToday.length ? { already_trained: doneToday.map(w => w.name || 'Workout') } : {}),
      ...(next ? { next_planned: `${short(next.iso)} ${next.iso}: ${next.routines.map(r => r.name).join(' + ')}` } : {}),
    },
    // The whole visit, strength and cardio together.
    time_budget_min: mins,
    ...(cardioPerSession != null ? { cardio_per_session_min: cardioPerSession } : {}),
    this_week: thisWeek.map(w => ({
      day: `${short(w.d)} ${w.d}`, name: w.name || 'Workout', groups: groupsTrained(w, P),
      top_sets: list(w.entries).filter(e => !isCardioEntry(e, P)).map(e => { const t = topSetText(e, P); return t ? `${exerciseName(e.id, P, e)}: ${t}` : null }).filter(Boolean),
      ...(cardioMinutes(w, P) ? { cardio_min: cardioMinutes(w, P) } : {}),
    })),
    last_week: {
      sessions: lastWeek.length,
      sets_by_group: Object.fromEntries(GROUP_IDS.filter(g => lastSets[g]).map(g => [g, lastSets[g]])),
      cardio_min: lastWeek.reduce((n, w) => n + cardioMinutes(w, P), 0),
    },
    // When each group last had a full set, and the recovery model's reading of it now.
    last_trained: Object.fromEntries(GROUP_IDS.map(g => [g, `${trained[g] ? daysText(daysBetween(trained[g], today)) : 'not in the record'}, ${recovery[g]}`])),
    goals: goalLines(goalStatus(P, { now }), estimateBody(P, { now })),
    body: bodyLine(P, { now }),
    your_exercises: usualExercises(P, { now }),
  }
}
