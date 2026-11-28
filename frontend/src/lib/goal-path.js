// The path to a body target (views/Targets.jsx): a straight line from where the metric stood on
// the day the goal was set to the target on its deadline, the readings against it, how far off
// it today's reading is, and a checkpoint at every month end on the way. Built on
// lib/body-goals.js: its goals, its verdicts (goalStatus, unchanged) and its readings.
//
// Every date is an ISO day. Today is the local day (as everywhere in body-goals.js); the arithmetic
// between days counts calendar days alone, so no time zone can move a checkpoint or a deadline.
import { goalStatus, readingsOf, goalEstimate } from './body-goals.js'
import { estimateBody } from './body-estimate.js'

const DAY = 86400000
const ISO = /^\d{4}-\d{2}-\d{2}$/
const round = (x, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp + 0
const localDay = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
const dayNo = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY
const isoOfDay = n => new Date(n * DAY).toISOString().slice(0, 10)
const isDay = v => typeof v === 'string' && ISO.test(v) && isoOfDay(dayNo(v)) === v

/** `iso` moved by `n` days. */
export const addDays = (iso, n) => isoOfDay(dayNo(iso) + n)
/** Whole days from `a` to `b`. */
export const daysFrom = (a, b) => dayNo(b) - dayNo(a)
/** The last day of the month `iso` is in. */
export const monthEnd = iso => isoOfDay(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7), 0) / DAY)

/**
 * `before`: how far back before the goal was set its readings are drawn, in days. `lead`: the
 * chart starts at least this many days before the goal. `after`: with no deadline, how far past
 * today it ends. `near`: a reading this many days or fewer from a checkpoint counts for it.
 */
export const PATH_DAYS = { before: 100, lead: 21, after: 35, near: 4 }

/** The path's value on day `iso`: the start before the goal was set, the target after its deadline. */
export function pathAt(path, iso) {
  if (!path || !isDay(iso)) return null
  const a = dayNo(path.from.date), b = dayNo(path.to.date)
  const f = Math.max(0, Math.min(1, (dayNo(iso) - a) / (b - a)))
  return round(path.from.value + (path.to.value - path.from.value) * f, 2)
}

const LB_PER_KG = 1 / 0.45359237
const TONE = { reached: 'good', ahead: 'good', 'on track': 'good', behind: 'bad' }
// Which way the goal runs: from its start to the target, or, with no start, from now to it.
const wayOf = g => (g.base && g.target !== g.base.value ? Math.sign(g.target - g.base.value) : Math.sign(g.toGo || 0))
// A difference to a tenth on the goal's side of the path: 'ahead', 'on' it, or 'off' it.
const sideOf = (diff, way) => { const d = round(diff, 1); return d === 0 ? 'on' : way && d * way > 0 ? 'ahead' : 'off' }

/**
 * Every goal of `S` (goalStatus, in its order) with its path, as of `now`. Each is goalStatus's
 * goal, unchanged, and:
 *   way         1 for a goal to gain, -1 to lose, 0 when that cannot be said
 *   state       the verdict, or 'needs a scan' / 'needs a weigh-in' when no reading was taken
 *               since the goal was set, so the verdict would come from readings older than it
 *   tone        'good' | 'bad' | 'flat': how the state reads
 *   sinceSet    a reading was taken after the day the goal was set
 *   readings    [{ date, value }] oldest first, from PATH_DAYS.before days before the goal to today
 *   path        null without a deadline or a start, else { from: { date, value }, to: { date, value },
 *               today: the path's value today, timeGonePct: 0 to 100, days: its length }
 *   gap         null without a path or a reading, else { value: the reading less today's path,
 *               signed, to a tenth; side: 'ahead' | 'on' | 'off' }
 *   checkpoints [] without a path, else one per month end from the goal's start to its deadline,
 *               the deadline last: { date, value: the path's, reading: { date, value } | null (the
 *               one nearest the day, within PATH_DAYS.near), hit: on the goal's side of the path
 *               or on it (null with no reading), past, next (the first not past), deadline }
 *   span        { from, to }: the days the chart covers
 *   estimate    null, or today's estimate (lib/body-estimate.js, never stored) when the metric's
 *               measured reading is older than today: { value, range, fromScan (the scan's day),
 *               series: [{ date, value }] from the scan to today within the span, working: the
 *               steps to it (estimateSteps), trust: { checked, miss (this metric's, or null) },
 *               todaySession: { included, sessions, sets, cardioMin } }, in the goal's unit
 *   now         what the screen reads as the value today: { value, date, estimated, toGo }, the
 *               estimate when there is one, else the measured reading (`current` stays that), or null
 *   gap         as above, from `now`, with `estimated`
 *   state       with an estimate and a path: 'on track' when the estimate is on its side of
 *               today's path or on it, 'behind' when off it (and `stateEstimated`); `verdict`
 *               stays goalStatus's own
 *   pace        { perWeek, estimated }: with an estimate, its change a week since the scan; else
 *               goalStatus's actualPerWeek
 */
export function goalPaths(S, { now = Date.now() } = {}) {
  const today = localDay(now)
  const est = estimateBody(S, { now })
  return goalStatus(S, { now }).map(g => {
    const way = wayOf(g)
    const anchor = g.set || today
    const all = readingsOf(S, g.metric, { now }).map(r => ({ date: r.date, value: round(r.value, 2) })).reverse()
    const readings = all.filter(r => r.date >= addDays(anchor, -PATH_DAYS.before))
    const sinceSet = !!g.set && all.some(r => r.date > g.set)
    const needs = g.current && g.set && !sinceSet
    const state = needs ? (g.metric === 'weight' ? 'needs a weigh-in' : 'needs a scan') : g.verdict
    const path = g.by && g.set && g.base && g.set < g.by ? (() => {
      const p = { from: { date: g.set, value: g.base.value }, to: { date: g.by, value: g.target } }
      const days = daysFrom(g.set, g.by)
      return { ...p, today: pathAt(p, today), timeGonePct: Math.max(0, Math.min(100, Math.round(daysFrom(g.set, today) / days * 100))), days }
    })() : null

    const checkpoints = []
    if (path) {
      for (let end = monthEnd(g.set); ; end = monthEnd(addDays(end, 1))) {
        const d = end < g.by ? end : g.by
        if (d > g.set) {
          const value = pathAt(path, d)
          const near = all.filter(r => Math.abs(daysFrom(r.date, d)) <= PATH_DAYS.near)
            .sort((a, b) => Math.abs(daysFrom(a.date, d)) - Math.abs(daysFrom(b.date, d)) || b.date.localeCompare(a.date))[0] || null
          checkpoints.push({ date: d, value, reading: near, hit: near ? sideOf(near.value - value, way) !== 'off' : null, past: d < today, next: false, deadline: d === g.by })
        }
        if (d >= g.by) break
      }
      const next = checkpoints.find(c => !c.past)
      if (next) next.next = true
    }
    const first = readings[0]?.date
    const lead = addDays(anchor, -PATH_DAYS.lead)
    const span = { from: first && first < lead ? first : lead, to: path ? path.to.date : addDays(today, PATH_DAYS.after) }

    const estimate = estimateOf(g, est, span)
    const nowValue = estimate ? estimate.value : g.current?.value
    const nowAt = g.current ? { value: nowValue, date: estimate ? today : g.current.date, estimated: !!estimate, toGo: round(g.target - nowValue, 1) } : null
    const gap = path && nowAt ? { value: round(nowAt.value - path.today, 1), side: sideOf(nowAt.value - path.today, way), estimated: !!estimate } : null
    // An estimate on a path says where the goal stands today; without a path it says nothing new.
    const stateEstimated = !!(estimate && gap)
    const shown = stateEstimated ? (gap.side === 'off' ? 'behind' : 'on track') : state
    const anchorValue = estimate ? estimate.working?.[0]?.value : null
    const pace = estimate && est.days > 0 && anchorValue != null
      ? { perWeek: round((estimate.value - anchorValue) / est.days * 7, 2), estimated: true }
      : { perWeek: g.actualPerWeek, estimated: false }
    return { ...g, way, state: shown, stateEstimated, tone: TONE[shown] || 'flat', sinceSet, readings, path, gap, checkpoints, span, estimate, now: nowAt, pace }
  })
}

// The estimate's numbers in the goal's unit: lb for the weight on a lb profile.
const inUnit = g => (g.metric === 'weight' && g.unit === 'lb' ? v => v * LB_PER_KG : v => v)

/**
 * The working of an estimate (lib/body-estimate.js `working[metric]`) as it is printed: each step
 * to `dp` decimals in the goal's unit, the changes taken between the rounded running values so
 * that, as printed, they add up from the scan to the result exactly. Steps:
 * { step: 'scan', value, date } · { step: 'training', change, sessions, sets, cardioMin } ·
 * { step: 'drift', change } · { step: 'weigh-in', change, date } · { step: 'result', value }.
 */
export function estimateSteps(working, conv = v => v, dp = 1) {
  if (!Array.isArray(working) || !working.length) return []
  const out = []
  let run = null, shown = null
  for (const w of working) {
    if (w.step === 'scan') { run = conv(w.value); shown = round(run, dp); out.push({ step: 'scan', value: shown, date: w.date }); continue }
    if (w.step === 'result') { out.push({ step: 'result', value: shown }); continue }
    run += conv(w.change)
    const next = round(run, dp)
    const change = round(next - shown, dp)
    shown = next
    const row = { step: w.step, change }
    if (w.step === 'training') Object.assign(row, { sessions: w.sessions, sets: w.sets, cardioMin: w.cardio_min })
    if (w.step === 'weigh-in') row.date = w.date
    out.push(row)
  }
  return out
}

function estimateOf(g, est, span) {
  const e = est && goalEstimate(g, est)
  if (!e) return null
  const conv = inUnit(g)
  const key = g.metric
  const series = est.series.filter(p => p[key] != null && p.d >= span.from && p.d <= span.to).map(p => ({ date: p.d, value: round(conv(p[key]), 2) }))
  const miss = est.trust.miss?.[key]
  const t = est.today_session
  return {
    value: e.value, range: e.range, fromScan: e.from_scan, series,
    working: estimateSteps(est.working[key], conv),
    trust: { checked: est.trust.checked, miss: miss == null ? null : round(conv(miss), 1) },
    todaySession: { included: t.included, sessions: t.sessions, sets: t.sets, cardioMin: t.cardio_min },
  }
}

/**
 * The goals by how they stand, for the screen's lead sentence and the card's count:
 * { onPath (on track or ahead), behind, needsReading, reached, other (no deadline, no data) }.
 */
export function pathGroups(paths) {
  const list = Array.isArray(paths) ? paths : []
  const of = (...states) => list.filter(p => states.includes(p.state))
  return {
    onPath: of('on track', 'ahead'), behind: of('behind'), needsReading: of('needs a scan', 'needs a weigh-in'),
    reached: of('reached'), other: of('no deadline', 'no data'),
  }
}
