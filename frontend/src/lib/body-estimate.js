// A daily estimate of body composition between InBody scans: what the latest scan measured, moved
// by the training logged since, by the drift this profile's own scans show, and by the latest
// weigh-in, which is a fact. It is worked out on the spot from what the profile already holds
// (scans, weigh-ins, workouts), so every device gets the same answer, nothing is stored and
// nothing syncs. It is never written anywhere: not to the weight log, the scans, the measurements
// or any other number of the app. Every answer says it is an estimate, with a give-or-take range
// taken from how well this way of estimating would have predicted the profile's past scans.
//
// All masses are kg and body fat is percent, whatever unit the profile weighs in (the profile's
// unit is only for showing the weight). Days are local calendar days, as in lib/body-goals.js.
import { inbodyScans } from './inbody.js'
import { workoutDuration } from './history.js'
import { weekKey, weekStartOf } from './format.js'
import { workingSets, isCardioEntry } from './group-sets.js'

/**
 * Every assumption the estimate makes, in one place. They are assumptions, not measurements: a
 * scan corrects all of them, and the range says how far they have been off for this profile.
 */
export const ESTIMATE_ASSUMPTIONS = {
  // Energy above rest, in MET above 1 (net MET) × body weight in kg × hours.
  strengthNetMet: 2.5,
  // A session with no length: this many minutes of lifting per working set.
  minutesPerSetWithoutLength: 2.5,
  // Cardio by its speed in km/h: under 6, 6 to 8, over 8, and a set with no speed.
  cardioNetMet: { slow: 3.0, moderate: 6.0, fast: 8.5, unknown: 5.0 },
  cardioSpeedKmh: { slowBelow: 6, fastAbove: 8 },
  // Half of the energy training burns is eaten back; the rest comes off as fat at 7700 kcal a kg.
  eatenBackShare: 0.5,
  kcalPerKgFat: 7700,
  // Lean mass a working resistance set adds, capped per calendar week.
  leanPerSetKg: 0.0006,
  leanCapPerWeekKg: 0.06,
  // Drift (food, mostly): learned from consecutive scans at least this many days apart, each
  // interval's leftover per day clamped, recent intervals weigh more (1, 0.5, 0.25 …), an interval
  // the app knows no training for weighs a quarter, and the mean is shrunk towards zero as if
  // one more interval had said zero.
  minScanGapDays: 5,
  driftClampKgPerDay: { fat: 0.08, lean: 0.03 },
  recencyFactor: 0.5,
  untrackedWeight: 0.25,
  shrinkWeight: 1,
  // A weigh-in after the scan: the gap to the estimated weight goes three quarters to fat.
  weighInFatShare: 0.75,
  // The give-or-take: the mean miss of the last three checks against past scans, as at 28 days,
  // or these priors before there is any; scaled by the square root of days since the scan.
  rangeDays: 28,
  backtests: 3,
  priorRange28: { weight: 0.8, pbf: 1.0, smm: 0.6, fat: 0.8 },
  rangeFloor: { weight: 0.3, pbf: 0.3, smm: 0.2, fat: 0.3 },
  rangeCapTimes28: 3,
  // Nothing below these: a body keeps some fat and most of its lean mass.
  floorFatKg: 1,
  floorLeanShare: 0.8,
  // A chart's series: daily up to this many points, weekly beyond.
  seriesMaxPoints: 60,
}
const A = ESTIMATE_ASSUMPTIONS
export const ESTIMATE_METRICS = ['weight', 'pbf', 'smm', 'fat']

const DAY = 86400000
const KG_PER_LB = 0.45359237
const ISO = /^\d{4}-\d{2}-\d{2}$/
const list = v => (Array.isArray(v) ? v : [])
const r2 = x => Math.round(x * 100) / 100
const r4 = x => Math.round(x * 10000) / 10000
const isoOf = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const noon = iso => new Date(iso + 'T12:00:00').getTime()
const days = (a, b) => Math.round((noon(b) - noon(a)) / DAY)
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d) }
const realDate = v => typeof v === 'string' && ISO.test(v) && isoOf(new Date(v + 'T12:00:00')) === v

// The scans that can anchor an estimate (weight and fat mass), oldest first, up to `day`.
function anchorsOf(S, day) {
  return inbodyScans(S).filter(s => s.d <= day && s.v.w > 0 && s.v.fat > 0 && s.v.fat < s.v.w)
    .map(s => ({ d: s.d, at: s.at, t: s.t, w: s.v.w, fat: s.v.fat, lean: s.v.w - s.v.fat, smm: s.v.smm > 0 ? s.v.smm : null, pbf: s.v.pbf > 0 ? s.v.pbf : s.v.fat / s.v.w * 100 }))
    .reverse()
}

// Whether workout `w` falls after scan `a` and on or before `day`. A session on the scan's own day
// counts only when it is known to have started after the scan: with no start time it may have
// been before, and the scan already measured it.
const dayOf = w => (realDate(w?.d) ? w.d : null)
function after(w, a, day) {
  const d = dayOf(w)
  if (!d || d > day || d < a.d) return false
  return d > a.d || (Number.isFinite(w.start) && w.start > a.t)
}

const cardioMet = speed => {
  if (!(speed > 0)) return A.cardioNetMet.unknown
  return speed < A.cardioSpeedKmh.slowBelow ? A.cardioNetMet.slow : speed > A.cardioSpeedKmh.fastAbove ? A.cardioNetMet.fast : A.cardioNetMet.moderate
}

/** One session's training, for a body of `kg`: { kcal, sets (working resistance sets), cardioMin }. */
export function sessionLoad(w, S, kg) {
  let sets = 0, cardioMin = 0, cardioKcal = 0
  for (const e of list(w?.entries)) {
    if (isCardioEntry(e, S)) {
      for (const s of workingSets(e)) {
        const min = Number(s.min) > 0 ? Number(s.min) : Number(s.sec) > 0 ? Number(s.sec) / 60 : 0
        cardioMin += min
        cardioKcal += cardioMet(Number(s.speed)) * kg * min / 60
      }
    } else sets += workingSets(e).length
  }
  const length = workoutDuration(w) / 60000
  const liftMin = length > 0 ? Math.max(0, length - cardioMin) : sets * A.minutesPerSetWithoutLength
  return { kcal: A.strengthNetMet * kg * liftMin / 60 + cardioKcal, sets, cardioMin }
}

// The training between scan `a` and the end of `day`: what it did to fat and lean, and the counts.
function trainingSince(S, a, day) {
  const ws = weekStartOf(S)
  const perWeek = new Map()
  const out = { fat: 0, lean: 0, kcal: 0, sessions: 0, sets: 0, cardioMin: 0, today: null }
  for (const w of list(S?.workouts)) {
    if (!after(w, a, day)) continue
    const l = sessionLoad(w, S, a.w)
    const key = weekKey(w.d, ws)
    const room = Math.max(0, A.leanCapPerWeekKg - (perWeek.get(key) || 0))
    const lean = Math.min(room, l.sets * A.leanPerSetKg)
    perWeek.set(key, (perWeek.get(key) || 0) + lean)
    const fat = -(1 - A.eatenBackShare) * l.kcal / A.kcalPerKgFat
    out.fat += fat; out.lean += lean; out.kcal += l.kcal
    out.sessions++; out.sets += l.sets; out.cardioMin += l.cardioMin
    if (w.d === day) {
      const t = out.today || (out.today = { sessions: 0, sets: 0, cardioMin: 0, kcal: 0, fat: 0, lean: 0 })
      t.sessions++; t.sets += l.sets; t.cardioMin += l.cardioMin; t.kcal += l.kcal; t.fat += fat; t.lean += lean
    }
  }
  return out
}

const firstWorkoutDay = S => list(S?.workouts).map(dayOf).filter(Boolean).sort()[0] || null
// Whether the app knows the training of the interval from scan `a` to scan `b`: it holds a
// workout in it, or the profile was already logging workouts when it began.
function tracked(S, a, b, first) {
  return list(S?.workouts).some(w => after(w, a, b.d) && dayOf(w) <= b.d) || (!!first && a.d > first)
}

/**
 * The drift per day, { fat, lean, intervals }, learned from consecutive scans of `scans` (oldest
 * first): the change each interval measured less what its training explains, per day, clamped,
 * weighted by recency and by whether the app knew the interval's training, shrunk towards zero.
 */
export function driftOf(S, scans) {
  const first = firstWorkoutDay(S)
  const pairs = []
  for (let i = 1; i < scans.length; i++) {
    const a = scans[i - 1], b = scans[i], n = days(a.d, b.d)
    if (n < A.minScanGapDays) continue
    const tr = trainingSince(S, a, b.d)
    const clamp = (x, c) => Math.max(-c, Math.min(c, x))
    pairs.push({
      fat: clamp((b.fat - a.fat - tr.fat) / n, A.driftClampKgPerDay.fat),
      lean: clamp((b.lean - a.lean - tr.lean) / n, A.driftClampKgPerDay.lean),
      known: tracked(S, a, b, first),
    })
  }
  let sw = 0, fat = 0, lean = 0
  pairs.reverse().forEach((p, i) => {
    const w = A.recencyFactor ** i * (p.known ? 1 : A.untrackedWeight)
    sw += w; fat += w * p.fat; lean += w * p.lean
  })
  return { fat: fat / (sw + A.shrinkWeight), lean: lean / (sw + A.shrinkWeight), intervals: pairs.length }
}

// The latest weigh-in after scan `a`'s day, on or before `day` (strictly before `before` when
// given), in kg: { d, kg } or null. The scan's own day is the scan's.
function weighInAfter(S, a, day, before = null) {
  const lb = S?.unit === 'lb'
  const b = list(S?.bodyweight).filter(x => realDate(x?.d) && x.d > a.d && x.d <= day && (!before || x.d < before) && Number(x.w) > 0)
    .sort((x, y) => y.d.localeCompare(x.d))[0]
  return b ? { d: b.d, kg: lb ? Number(b.w) * KG_PER_LB : Number(b.w) } : null
}

// The estimate on `day` from scan `a` with drift `drift`: every part on its own, so the working
// can be shown. `before`: only weigh-ins before that day (a check against a past scan).
function project(S, a, drift, day, before = null) {
  const n = Math.max(0, days(a.d, day))
  const tr = trainingSince(S, a, day)
  const parts = { n, tr, drift: { fat: drift.fat * n, lean: drift.lean * n }, wi: null }
  const wi = weighInAfter(S, a, day, before)
  if (wi) {
    const at = trainingSince(S, a, wi.d)
    const nw = days(a.d, wi.d)
    const est = a.w + at.fat + at.lean + (drift.fat + drift.lean) * nw
    const diff = wi.kg - est
    parts.wi = { d: wi.d, kg: wi.kg, fat: diff * A.weighInFatShare, lean: diff * (1 - A.weighInFatShare) }
  }
  return parts
}

// The four metrics after each step, in order: the scan, training, drift, the weigh-in.
function steps(a, p) {
  const floorFat = x => Math.max(A.floorFatKg, x), floorLean = x => Math.max(a.lean * A.floorLeanShare, x)
  // The scan's own body fat percent can differ a little from its fat over its weight (the device's
  // rounding); that offset is kept, so the scan's value is where the estimate starts.
  const offset = a.pbf - a.fat / a.w * 100
  const at = (fat, lean) => {
    const f = floorFat(fat), l = floorLean(lean), w = f + l
    return { weight: w, fat: f, lean: l, pbf: f / w * 100 + offset, smm: a.smm != null ? a.smm * l / a.lean : null }
  }
  const s0 = { weight: a.w, fat: a.fat, lean: a.lean, pbf: a.pbf, smm: a.smm }
  let fat = a.fat + p.tr.fat, lean = a.lean + p.tr.lean
  const s1 = at(fat, lean)
  fat += p.drift.fat; lean += p.drift.lean
  const s2 = at(fat, lean)
  if (p.wi) { fat += p.wi.fat; lean += p.wi.lean }
  const s3 = p.wi ? at(fat, lean) : null
  return { s0, s1, s2, s3, end: s3 || s2 }
}

// How far estimates of this kind have been off: per metric, as at 28 days, from the last
// backtests (each scan estimated from the scans before it, its interval's training known), or the
// priors. { base: { weight, pbf, smm, fat }, checked, miss } (`miss`: the mean miss, or null).
function rangeBasis(S, scans) {
  const first = firstWorkoutDay(S)
  const checks = []
  for (let k = 1; k < scans.length; k++) {
    const a = scans[k - 1], b = scans[k], n = days(a.d, b.d)
    if (n < A.minScanGapDays || !tracked(S, a, b, first)) continue
    const e = steps(a, project(S, a, driftOf(S, scans.slice(0, k)), b.d, b.d)).end
    const measured = { weight: b.w, fat: b.fat, pbf: b.pbf, smm: b.smm }
    const scale = Math.sqrt(A.rangeDays / n)
    checks.push(Object.fromEntries(ESTIMATE_METRICS.map(m => [m, e[m] != null && measured[m] != null ? { raw: Math.abs(e[m] - measured[m]), at28: Math.abs(e[m] - measured[m]) * scale } : null])))
  }
  const last = checks.slice(-A.backtests)
  const mean = (m, f) => { const xs = last.map(c => c[m]?.[f]).filter(x => x != null); return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null }
  const base = Object.fromEntries(ESTIMATE_METRICS.map(m => [m, last.length && mean(m, 'at28') != null ? mean(m, 'at28') : A.priorRange28[m]]))
  return { base, checked: checks.length, miss: last.length ? Object.fromEntries(ESTIMATE_METRICS.map(m => [m, mean(m, 'raw') == null ? null : r2(mean(m, 'raw'))])) : null }
}
const rangeAt = (basis, m, n) => r2(Math.min(A.rangeCapTimes28 * basis.base[m], Math.max(A.rangeFloor[m], basis.base[m] * Math.sqrt(n / A.rangeDays))))

/**
 * The estimate for one day `date` (YYYY-MM-DD): from the latest scan on or before it.
 * { date, anchor: date, days, weight, pbf, smm, fat, kind: 'estimate' | 'measured' } in kg and
 * percent (smm null when the scan had none), or null with no scan to start from. 'measured' on
 * the scan's own day.
 */
export function estimateBodyOn(S, date) {
  if (!realDate(date)) return null
  const scans = anchorsOf(S, date)
  const a = scans[scans.length - 1]
  if (!a) return null
  // The scan's own day is what it measured.
  const e = date === a.d ? { weight: a.w, pbf: a.pbf, smm: a.smm, fat: a.fat } : steps(a, project(S, a, driftOf(S, scans), date)).end
  return { date, anchor: a.d, days: days(a.d, date), weight: r2(e.weight), pbf: r2(e.pbf), smm: e.smm == null ? null : r2(e.smm), fat: r2(e.fat), kind: date === a.d ? 'measured' : 'estimate' }
}

/**
 * Today's estimate as of `now`, with everything a screen or an assistant shows about it, or null
 * with no scan that has weight and fat mass. Values in kg and percent to two decimals:
 * {
 *   estimate: true, date, unit,
 *   anchor: { date, time, weight, fat, lean, smm, pbf },
 *   days: since the scan,
 *   today: { weight: { value, range, kind, shown: { value, unit } }, pbf: {…}, smm: {…} | null, fat: {…} }
 *       kind 'measured' (the scan's own day; a weigh-in today for weight) or 'estimate'; range null when measured
 *   working: { weight: [...], pbf: [...], smm: [...] | null, fat: [...] }, each in order:
 *       { step: 'scan', value, date }
 *       { step: 'training', change, sessions, sets, cardio_min }
 *       { step: 'drift', change, per_day }
 *       { step: 'weigh-in', change, date, weight }      only when there is one
 *       { step: 'result', value }
 *     the changes add up from the scan's value to the result, to the two decimals shown
 *   drift: { fat, lean, intervals }   kg a day
 *   trust: { checked, miss: { weight, pbf, smm, fat } | null }   checks against past scans, mean miss of the last three
 *   today_session: { included, sessions, sets, cardio_min, fat, lean }   today's training in the estimate
 *   series: [{ d, weight, pbf, smm, fat, kind }]   the scan's day to today, daily up to 60 points, weekly beyond
 * }
 */
export function estimateBody(S, { now = Date.now() } = {}) {
  const today = isoOf(new Date(now))
  const scans = anchorsOf(S, today)
  const a = scans[scans.length - 1]
  if (!a) return null
  const drift = driftOf(S, scans)
  // On the scan's own day the scan is the answer: a session after it counts from tomorrow.
  const onScan = today === a.d
  const p = onScan ? { n: 0, tr: trainingSince({ ...S, workouts: [] }, a, today), drift: { fat: 0, lean: 0 }, wi: null } : project(S, a, drift, today)
  const st = steps(a, p)
  const basis = rangeBasis(S, scans)
  const weighedToday = p.wi?.d === today
  const unit = S?.unit === 'lb' ? 'lb' : 'kg'
  const metric = (m, v) => {
    if (v == null) return null
    const measured = onScan || (m === 'weight' && weighedToday)
    return { value: r2(v), range: measured ? null : rangeAt(basis, m, p.n), kind: measured ? 'measured' : 'estimate' }
  }
  const todayOut = Object.fromEntries(ESTIMATE_METRICS.map(m => [m, metric(m, st.end[m])]))
  todayOut.weight.shown = { value: unit === 'lb' ? Math.round(st.end.weight / KG_PER_LB * 10) / 10 : Math.round(st.end.weight * 10) / 10, unit }

  const working = m => {
    if (st.s0[m] == null) return null
    const v = [st.s0, st.s1, st.s2, st.s3].map(s => (s ? r2(s[m]) : null))
    const rows = [
      { step: 'scan', value: v[0], date: a.d },
      { step: 'training', change: r2(v[1] - v[0]), sessions: p.tr.sessions, sets: p.tr.sets, cardio_min: Math.round(p.tr.cardioMin) },
      { step: 'drift', change: r2(v[2] - v[1]), per_day: r4(m === 'fat' ? drift.fat : m === 'smm' ? (a.smm * drift.lean / a.lean) : m === 'weight' ? drift.fat + drift.lean : (v[2] - v[1]) / Math.max(1, p.n)) },
    ]
    if (p.wi) rows.push({ step: 'weigh-in', change: r2(v[3] - v[2]), date: p.wi.d, weight: r2(p.wi.kg) })
    rows.push({ step: 'result', value: v[p.wi ? 3 : 2] })
    return rows
  }

  const n = days(a.d, today)
  const step = n + 1 > A.seriesMaxPoints ? 7 : 1
  const dates = []
  for (let i = 0; i < n; i += step) dates.push(addDays(a.d, i))
  dates.push(today)
  const t = p.tr.today
  return {
    estimate: true, date: today, unit,
    anchor: { date: a.d, time: a.at, weight: r2(a.w), fat: r2(a.fat), lean: r2(a.lean), smm: a.smm == null ? null : r2(a.smm), pbf: r2(a.pbf) },
    days: n,
    today: todayOut,
    working: Object.fromEntries(ESTIMATE_METRICS.map(m => [m, working(m)])),
    drift: { fat: r4(drift.fat), lean: r4(drift.lean), intervals: drift.intervals },
    trust: { checked: basis.checked, miss: basis.miss },
    today_session: { included: !!t, sessions: t?.sessions || 0, sets: t?.sets || 0, cardio_min: Math.round(t?.cardioMin || 0), fat: r2(t?.fat || 0), lean: r2(t?.lean || 0) },
    series: dates.map(d => { const e = estimateBodyOn(S, d); return { d, weight: e.weight, pbf: e.pbf, smm: e.smm, fat: e.fat, kind: e.kind } }),
  }
}
