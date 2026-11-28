// Body targets: a weight to reach, a body fat percentage, a skeletal muscle mass, a body fat mass,
// each with an optional deadline, the value it started from and a short note. Set by talking to an
// assistant (the MCP tools set_goal, get_goals, clear_goal) and read back measured against the
// weigh-ins and the InBody scans already in the profile.
//
// Stored per metric, the way a day's note is (lib/day-notes.js):
//
//   S.bodyGoals = { weight: { target, by?, base?: { v, d }, note?, at, _ts }, pbf: {…}, smm: {…}, fat: {…} }
//
// `target` and `base.v` are kept in one unit whatever the profile shows: kg for the masses, the
// weight goal's included, and percent for body fat, so a kg/lb switch never has to touch them.
// `at` is the day the goal was set. Each metric is one entry with its own time (`_ts`), so two
// devices that set different goals keep both (lib/sync-merge.js mergeStampedMap), and clearing one
// is a stamped empty entry (`{ _ts }`), never a deleted key, which the other copy would bring back.
//
// The weight goal is also the goal line the app already has, `S.targetW` (the Body weight chart,
// the MCP tool get_bodyweight), in the profile's unit. They stay one thing: setting a weight goal
// sets targetW, clearing it clears targetW, and targetW is the target whatever the entry says. The
// entry adds the deadline, the start and the note only while it still describes that target: once
// the goal line is moved in the app, the weight goal is the app's number, with no start or deadline.
import { weightRate } from './bodyweight.js'
import { inbodyScans } from './inbody.js'
import { measurementValue } from './measurements.js'
import { highestStamp } from './sync-merge.js'

const LB_PER_KG = 2.2046226218
const DAY = 86400000
const ISO = /^\d{4}-\d{2}-\d{2}$/
const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const round = (x, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp
const isoOf = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const dayIso = ms => isoOf(new Date(ms))
const noon = iso => new Date(iso + 'T12:00:00').getTime()
const realDate = v => typeof v === 'string' && ISO.test(v) && isoOf(new Date(v + 'T12:00:00')) === v
/** Whole days from `a` to `b` (ISO dates). */
export const daysBetween = (a, b) => Math.round((noon(b) - noon(a)) / DAY)

/**
 * The metrics a goal can be set on. `unit` 'w' is the profile's weight unit. `range` is what a body
 * can have, in the stored unit; `tol` how close counts as there for a goal with no direction.
 */
export const GOAL_METRICS = [
  { key: 'weight', label: 'Body weight', unit: 'w', range: [20, 400], tol: 0.3 },
  { key: 'pbf', label: 'Body fat', unit: '%', range: [2, 70], tol: 0.3 },
  { key: 'smm', label: 'Skeletal muscle mass', unit: 'kg', range: [5, 120], tol: 0.2 },
  { key: 'fat', label: 'Body fat mass', unit: 'kg', range: [1, 250], tol: 0.2 },
]
export const GOAL_KEYS = GOAL_METRICS.map(m => m.key)
// What an assistant calls each metric (the MCP tools' `metric`, and goalBrief's).
export const GOAL_NAMES = { weight: 'weight', pbf: 'body_fat_percent', smm: 'skeletal_muscle_mass', fat: 'body_fat_mass' }
const METRIC = Object.fromEntries(GOAL_METRICS.map(m => [m.key, m]))
export const GOAL_NOTE_MAX = 140
// Older than this, a reading is said to be old: a scan a month on, a weigh-in two weeks on.
export const STALE_DAYS = { scan: 28, measurement: 28, 'weigh-in': 14 }
// The furthest a deadline may be set, in days.
const BY_MAX_DAYS = 5 * 366

/**
 * One line of plain text: control and direction-override characters taken out, runs of spaces
 * made one, trimmed. What every short text an assistant writes into the profile goes through.
 */
export const cleanLine = v => (typeof v === 'string' ? v : '')
  .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
  .replace(/\s+/g, ' ').trim()

const unitOf = S => (S?.unit === 'lb' ? 'lb' : 'kg')
const toProfile = (kg, S) => (unitOf(S) === 'lb' ? round(kg * LB_PER_KG, 1) : round(kg, 1))
const toKg = (v, unit) => (unit === 'lb' ? v / LB_PER_KG : v)
/** The unit a metric's values are given in, for profile `S`. */
export const goalUnit = (S, metric) => (METRIC[metric]?.unit === 'w' ? unitOf(S) : METRIC[metric]?.unit || '')
// A stored value in the unit it is read in: the weight goal's in the profile's unit.
const shown = (S, metric, v) => (v == null ? null : metric === 'weight' ? toProfile(v, S) : round(v, 1))

const entryOf = (S, metric) => {
  const e = isMap(S?.bodyGoals) ? S.bodyGoals[metric] : null
  return isMap(e) && Number(e.target) > 0 ? e : null
}

/**
 * The goals of profile `S`, one per metric that has one, in GOAL_METRICS order:
 * [{ metric, label, unit, target, by, base: { value, date } | null, note, set, fromApp? }], values
 * in the unit they are read in. `fromApp`: a weight goal that is only the app's goal line.
 */
export function readGoals(S) {
  const out = []
  for (const m of GOAL_METRICS) {
    const e = entryOf(S, m.key)
    if (m.key === 'weight') {
      const tw = Number(S?.targetW)
      if (!(tw > 0)) continue
      const same = e && Math.abs(toKg(tw, unitOf(S)) - Number(e.target)) <= 0.1
      out.push(same ? goalOf(S, m, e, tw) : { metric: m.key, label: m.label, unit: unitOf(S), target: tw, by: null, base: null, note: null, set: null, fromApp: true })
      continue
    }
    if (e) out.push(goalOf(S, m, e, round(Number(e.target), 1)))
  }
  return out
}
function goalOf(S, m, e, target) {
  const base = isMap(e.base) && Number.isFinite(Number(e.base.v)) && realDate(e.base.d) ? { value: shown(S, m.key, Number(e.base.v)), date: e.base.d } : null
  return {
    metric: m.key, label: m.label, unit: goalUnit(S, m.key), target,
    by: realDate(e.by) ? e.by : null, base, note: cleanLine(e.note).slice(0, GOAL_NOTE_MAX) || null, set: realDate(e.at) ? e.at : null,
  }
}

/**
 * Where a metric stands now: { value, date, source } in the unit it is read in, or null. Weight is
 * the day's value of the latest weigh-in (the one the app shows, its daily-value setting's), the
 * rest the latest InBody scan's; body fat falls back to the check-in's body fat field when the
 * profile has no scan with it. `source`: 'weigh-in', 'scan' or 'measurement'.
 */
export function currentValue(S, metric, { now = Date.now() } = {}) {
  return readingsOf(S, metric, { now })[0] || null
}

// Every reading of a metric up to today, newest first (the two newest give a pace), in the unit it
// is read in: { value, date, source }. Exported for lib/goal-path.js, which draws them.
export function readingsOf(S, metric, { now = Date.now() } = {}) {
  const today = dayIso(now)
  if (metric === 'weight') {
    return (Array.isArray(S?.bodyweight) ? S.bodyweight : [])
      .filter(b => b && realDate(b.d) && b.d <= today && Number(b.w) > 0)
      .sort((a, b) => b.d.localeCompare(a.d))
      .map(b => ({ value: Number(b.w), date: b.d, source: 'weigh-in' }))
  }
  if (!METRIC[metric]) return []
  const scans = inbodyScans(S).filter(s => s.d <= today && Number.isFinite(s.v[metric]))
  if (scans.length || metric !== 'pbf') return scans.map(s => ({ value: s.v[metric], date: s.d, source: 'scan' }))
  return (Array.isArray(S?.measurements) ? S.measurements : [])
    .filter(e => e && realDate(e.d) && e.d <= today && measurementValue(e, 'bodyFat') != null)
    .sort((a, b) => b.d.localeCompare(a.d))
    .map(e => ({ value: measurementValue(e, 'bodyFat'), date: e.d, source: 'measurement' }))
}

/**
 * How fast a metric moves, per week, in the unit it is read in, or null when that cannot be said.
 * Weight: the trend line through the last four weeks of weigh-ins (lib/bodyweight.js weightRate,
 * which wants enough of them). The rest: the last two readings, at least a week apart.
 */
export function actualPace(S, metric, { now = Date.now() } = {}) {
  if (metric === 'weight') {
    const r = weightRate(S?.bodyweight, { now, days: 28 })
    return r.enough ? round(r.perWeek, 2) : null
  }
  const [a, b] = readingsOf(S, metric, { now })
  if (!a || !b) return null
  const days = daysBetween(b.date, a.date)
  return days >= 7 ? round((a.value - b.value) / days * 7, 2) : null
}

/**
 * Sets goal `input` in profile `S` (mutated): { metric, target, unit?, by?, note? }. `unit` is the
 * unit of `target`: kg or lb for the weight and the masses (the profile's unit for the weight, kg
 * for the masses, when left out), % for body fat. `by` a date after today; `note` one line.
 * A new target records where the metric stands today as the start; the same target again keeps
 * its start and changes only the deadline and the note (null clears either).
 * Returns { problems: [{ field, problem }] } and leaves `S` alone, or { goal } (readGoals' shape).
 */
export function setGoal(S, input, { now = Date.now() } = {}) {
  const problems = []
  const today = dayIso(now)
  const m = METRIC[input?.metric]
  if (!m) problems.push({ field: 'metric', problem: `must be one of ${GOAL_KEYS.join(', ')}` })
  const unit = input?.unit == null ? (m?.unit === 'w' ? unitOf(S) : m?.unit || 'kg') : input.unit
  const units = m?.unit === '%' ? ['%'] : ['kg', 'lb']
  if (m && !units.includes(unit)) problems.push({ field: 'unit', problem: `must be ${units.join(' or ')} for ${m.label.toLowerCase()}` })
  const raw = typeof input?.target === 'number' && Number.isFinite(input.target) ? input.target : null
  const stored = raw == null || !m ? null : m.unit === '%' ? raw : toKg(raw, unit)
  if (raw == null) problems.push({ field: 'target', problem: 'must be a number' })
  else if (m && (stored < m.range[0] || stored > m.range[1])) {
    problems.push({ field: 'target', problem: `${raw} ${unit} is not a ${m.label.toLowerCase()} a body can have` })
  }
  let by = null
  if (input?.by != null) {
    if (!realDate(input.by)) problems.push({ field: 'by', problem: 'must be a real YYYY-MM-DD date' })
    else if (input.by <= today) problems.push({ field: 'by', problem: 'must be after today' })
    else if (daysBetween(today, input.by) > BY_MAX_DAYS) problems.push({ field: 'by', problem: 'is more than five years away' })
    else by = input.by
  }
  const note = input?.note == null ? '' : cleanLine(input.note)
  if (note.length > GOAL_NOTE_MAX) problems.push({ field: 'note', problem: `is longer than ${GOAL_NOTE_MAX} characters` })
  if (problems.length) return { problems }

  const target = round(stored, 2)
  const had = readGoals(S).find(g => g.metric === m.key && !g.fromApp)
  const old = entryOf(S, m.key)
  const keepStart = !!had && !!old && Math.abs(Number(old.target) - target) < 0.05
  const cur = currentValue(S, m.key, { now })
  const base = keepStart ? (isMap(old.base) ? { ...old.base } : null)
    : cur ? { v: m.key === 'weight' ? round(toKg(cur.value, unitOf(S)), 2) : cur.value, d: cur.date } : null
  const stamp = Math.max(now, highestStamp(S) + 1)
  const entry = { target, ...(by ? { by } : {}), ...(base ? { base } : {}), ...(note ? { note } : {}), at: keepStart && realDate(old.at) ? old.at : today, _ts: stamp }
  S.bodyGoals = { ...(isMap(S.bodyGoals) ? S.bodyGoals : {}), [m.key]: entry }
  // The goal line the app draws, in the profile's unit, to the tenth its weigh-ins have.
  if (m.key === 'weight') S.targetW = unitOf(S) === unit ? round(raw, 1) : toProfile(stored, S)
  S._ts = Math.max(Number(S._ts) || 0, stamp)
  return { goal: readGoals(S).find(g => g.metric === m.key) }
}

/** Clears the goal of `metric` in `S` (mutated); the weight goal's line with it. False when there was none. */
export function clearGoal(S, metric, { now = Date.now() } = {}) {
  if (!METRIC[metric]) return false
  const had = readGoals(S).some(g => g.metric === metric) || !!entryOf(S, metric)
  if (!had) return false
  const stamp = Math.max(now, highestStamp(S) + 1)
  S.bodyGoals = { ...(isMap(S.bodyGoals) ? S.bodyGoals : {}), [metric]: { _ts: stamp } }
  if (metric === 'weight') S.targetW = null
  S._ts = Math.max(Number(S._ts) || 0, stamp)
  return true
}

/**
 * Every goal measured against the profile, as of `now`:
 * [{ metric, label, unit, target, by, note, set, base, fromApp?,
 *    current: { value, date, source, ageDays } | null,
 *    toGo        target less current, signed (negative: to lose)
 *    progressPct how much of the way from the start is done, 0 at the start, 100 there; null with no start
 *    daysLeft    to the deadline (negative once it passed), null with none
 *    neededPerWeek the change a week the rest of the way takes by the deadline
 *    actualPerWeek the change a week the readings show (actualPace)
 *    verdict     'reached' | 'ahead' | 'on track' | 'behind' | 'no deadline' | 'no data'
 *    stale       a sentence when the reading is old ("The latest scan is 66 days old."), else null }]
 *
 * The verdict: no current reading is 'no data'; at or past the target (in the direction from the
 * start, or within a few tenths of it when there is no start) is 'reached'; with no deadline,
 * 'no deadline'; past the deadline, 'behind'. Otherwise the pace says it: where the actual pace
 * would be by the deadline reaches the target, a quarter faster than needed or more is 'ahead',
 * else 'on track', and short of it is 'behind'. With no pace yet, the share of the way done
 * against the share of the time gone (within a tenth either way is 'on track'), and with neither,
 * 'no data'.
 */
export function goalStatus(S, { now = Date.now() } = {}) {
  const today = dayIso(now)
  return readGoals(S).map(g => {
    const m = METRIC[g.metric]
    const cur = currentValue(S, g.metric, { now })
    const out = { ...g, current: null, toGo: null, progressPct: null, daysLeft: g.by ? daysBetween(today, g.by) : null, neededPerWeek: null, actualPerWeek: null, verdict: 'no data', stale: null }
    if (!cur) return out
    const ageDays = daysBetween(cur.date, today)
    out.current = { ...cur, value: round(cur.value, 1), ageDays }
    if (ageDays > STALE_DAYS[cur.source]) out.stale = `The latest ${cur.source === 'scan' ? 'scan' : cur.source === 'weigh-in' ? 'weigh-in' : 'body fat check-in'} is ${ageDays} days old.`
    const toGo = round(g.target - cur.value, 2)
    out.toGo = round(toGo, 1)
    const span = g.base ? g.target - g.base.value : 0
    if (g.base && Math.abs(span) > 1e-9) out.progressPct = Math.round((cur.value - g.base.value) / span * 100) || 0
    out.actualPerWeek = actualPace(S, g.metric, { now })
    const dir = Math.abs(span) > 1e-9 ? Math.sign(span) : 0
    const reached = dir ? (cur.value - g.target) * dir >= 0 : Math.abs(toGo) <= m.tol
    if (reached) { out.verdict = 'reached'; return out }
    if (!g.by) { out.verdict = 'no deadline'; return out }
    if (out.daysLeft <= 0) { out.verdict = 'behind'; return out }
    const weeks = out.daysLeft / 7
    out.neededPerWeek = round(toGo / weeks, 2)
    if (out.actualPerWeek != null) {
      const there = (cur.value + out.actualPerWeek * weeks - g.target) * Math.sign(toGo) >= 0
      out.verdict = !there ? 'behind' : out.actualPerWeek / out.neededPerWeek >= 1.25 ? 'ahead' : 'on track'
    } else if (out.progressPct != null && g.set && g.set < g.by) {
      const timeGone = daysBetween(g.set, today) / daysBetween(g.set, g.by)
      const done = out.progressPct / 100
      out.verdict = done >= timeGone + 0.1 ? 'ahead' : done >= timeGone - 0.1 ? 'on track' : 'behind'
    }
    return out
  })
}

/**
 * The goal status in short, for an assistant's context (with `est`, the estimate beside an old reading): one small object per goal, with only what
 * is known. Keys are snake_case, as the MCP tools answer.
 */
/**
 * The estimate (lib/body-estimate.js estimateBody's answer, `est`) of a goal's metric for today,
 * when its measured value is older than today: { value, range, from_scan } in the goal's unit, or
 * null. Never a measurement: the goal's own `current` stays what was measured.
 */
export function goalEstimate(g, est) {
  const e = est?.today?.[g?.metric]
  if (!e || e.kind !== 'estimate' || !g.current || g.current.date >= est.date) return null
  const lb = g.metric === 'weight' && g.unit === 'lb'
  const conv = v => (lb ? round(v / 0.45359237, 1) : round(v, 1))
  return { value: conv(e.value), range: conv(e.range), from_scan: est.anchor.date }
}

export function goalBrief(status, est = null) {
  return (Array.isArray(status) ? status : []).map(g => ({
    metric: GOAL_NAMES[g.metric], target: g.target, unit: g.unit,
    ...(g.current ? { now: g.current.value, as_of: g.current.date } : {}),
    ...(g.toGo != null ? { to_go: g.toGo } : {}),
    ...(g.by ? { by: g.by } : {}),
    ...(g.progressPct != null ? { done_pct: g.progressPct } : {}),
    ...(g.neededPerWeek != null ? { need_per_week: g.neededPerWeek } : {}),
    ...(g.actualPerWeek != null ? { pace_per_week: g.actualPerWeek } : {}),
    verdict: g.verdict,
    ...(g.stale ? { stale: g.stale } : {}),
    ...(goalEstimate(g, est) ? { estimate_today: goalEstimate(g, est) } : {}),
  }))
}

/**
 * The goal status as one sentence per goal, the shortest form ("Body weight 85 kg, goal 80 kg by
 * 2027-03-28: on track (needs -0.29 a week, doing -0.34)."), for a context that has little room.
 */
export function goalLines(status, est = null) {
  const u = g => (g.unit === '%' ? '%' : ' ' + g.unit)
  return (Array.isArray(status) ? status : []).map(g => {
    const now = g.current ? `${g.current.value}${u(g)}` : 'not measured'
    const pace = [g.neededPerWeek != null ? `needs ${g.neededPerWeek} a week` : null, g.actualPerWeek != null ? `doing ${g.actualPerWeek}` : null].filter(Boolean).join(', ')
    const e = goalEstimate(g, est)
    const guess = e ? ` Estimated today, not measured: ${e.value}${u(g)} give or take ${e.range}, from the ${e.from_scan} scan.` : ''
    return `${g.label} ${now}, goal ${g.target}${u(g)}${g.by ? ` by ${g.by}` : ''}: ${g.verdict}${pace ? ` (${pace})` : ''}.${g.stale ? ' ' + g.stale : ''}${guess}`
  })
}
