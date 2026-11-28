import { afterEach, describe, expect, it } from 'vitest'
import { estimateBody, estimateBodyOn, driftOf, sessionLoad, ESTIMATE_ASSUMPTIONS as A, ESTIMATE_METRICS } from './body-estimate.js'

// Saturday morning. Every person here is made up.
const NOW = new Date('2026-11-28T09:00:00').getTime()
const DAY = 86400000
const iso = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
const ago = n => iso(NOW - n * DAY)
const at = (n, hh) => new Date(ago(n) + `T${hh}:00`).getTime()
const scan = (n, v, time = '07:00') => ({ d: ago(n), scan: { src: 'inbody', at: time, v }, t: 1 })
const lift = sets => ({ id: '0025', sets: [{ w: 40, r: 10, done: true, warmup: true }, ...Array.from({ length: sets }, () => ({ w: 80, r: 6, done: true }))] })
const run = (min, speed) => ({ id: '2197', target: { mode: 'cardio' }, sets: [{ min, ...(speed ? { speed } : {}), done: true }] })
// A session on day `n` ago at 07:30, `min` long.
const session = (n, { sets = 20, min = 60, cardio = null, start = at(n, '07:30'), id = 'w' + n } = {}) => ({
  id, d: ago(n), start, ...(min ? { end: start + min * 60e3 } : { start: undefined }), entries: [lift(sets), ...(cardio ? [run(...cardio)] : [])],
})
const person = over => ({ unit: 'kg', weekStart: 1, bodyweight: [], workouts: [], measurements: [], ...over })
const kg80 = { w: 80, fat: 16, smm: 36, pbf: 20 }

describe('nothing to start from', () => {
  it('no scan, or a scan without weight and fat mass', () => {
    expect(estimateBody(person(), { now: NOW })).toBeNull()
    expect(estimateBody(person({ measurements: [scan(3, { smm: 36, pbf: 20 })] }), { now: NOW })).toBeNull()
    expect(estimateBodyOn(person(), ago(1))).toBeNull()
    expect(estimateBodyOn(person({ measurements: [scan(3, kg80)] }), 'soon')).toBeNull()
  })
})

describe('one scan, no training', () => {
  const S = person({ measurements: [scan(10, kg80)] })
  const e = estimateBody(S, { now: NOW })
  it('stays at the scan, as an estimate, with the prior range for its days', () => {
    expect(e.anchor).toEqual({ date: ago(10), time: '07:00', weight: 80, fat: 16, lean: 64, smm: 36, pbf: 20 })
    expect(e.days).toBe(10)
    for (const m of ESTIMATE_METRICS) expect(e.today[m]).toMatchObject({ value: kg80[m === 'weight' ? 'w' : m], kind: 'estimate' })
    // 0.8 × √(10 / 28)
    expect(e.today.weight.range).toBe(0.48)
    expect(e.today.pbf.range).toBe(0.6)
    expect(e.today.smm.range).toBe(0.36)
    expect(e.trust).toEqual({ checked: 0, miss: null })
    expect(e.drift).toEqual({ fat: 0, lean: 0, intervals: 0 })
  })
  it('the range grows with the days, between its floor and three times the 28-day value', () => {
    const r = n => estimateBody(person({ measurements: [scan(n, kg80)] }), { now: NOW }).today
    expect(r(1).smm.range).toBe(A.rangeFloor.smm)
    expect(r(56).weight.range).toBe(1.13)
    expect(r(400).weight.range).toBe(2.4)
  })
  it('the scan\'s own day is measured, not estimated', () => {
    const t = estimateBody(person({ measurements: [scan(0, kg80, '07:00')] }), { now: NOW }).today
    for (const m of ESTIMATE_METRICS) expect(t[m]).toMatchObject({ kind: 'measured', range: null })
    expect(t.weight.value).toBe(80)
  })
})

describe('training', () => {
  it('energy above rest: lifting time at 2.5 MET, cardio by its speed', () => {
    expect(sessionLoad(session(1, { sets: 20, min: 60 }), {}, 80)).toEqual({ kcal: 200, sets: 20, cardioMin: 0 })
    // 30 of the 60 minutes on the treadmill at 10 km/h: 8.5 MET; the other 30 lifting
    expect(sessionLoad(session(1, { min: 60, cardio: [30, 10] }), {}, 80).kcal).toBe(100 + 340)
    expect(sessionLoad(session(1, { min: 60, cardio: [30, 5] }), {}, 80).kcal).toBe(100 + 120)
    expect(sessionLoad(session(1, { min: 60, cardio: [30, 7] }), {}, 80).kcal).toBe(100 + 240)
    expect(sessionLoad(session(1, { min: 60, cardio: [30, 0] }), {}, 80).kcal).toBe(100 + 200)
    // no length: 2.5 minutes a working set
    expect(sessionLoad(session(1, { sets: 12, min: 0 }), {}, 80).kcal).toBe(2.5 * 80 * 0.5)
  })
  it('moves fat down and lean up, the lean within its weekly cap', () => {
    const one = estimateBody(person({ measurements: [scan(10, kg80)], workouts: [session(2)] }), { now: NOW })
    expect(one.today.fat.value).toBe(r2(16 - 0.5 * 200 / 7700))
    expect(one.today.weight.value).toBe(r2(80 - 0.5 * 200 / 7700 + 20 * 0.0006))
    expect(one.today.smm.value).toBeGreaterThan(36)
    // ten sessions of 20 sets in one week: 0.12 kg asked, 0.06 given
    const many = person({ measurements: [scan(13, kg80)], workouts: [12, 11, 10, 9, 8, 7].flatMap(n => [session(n, { id: 'a' + n }), session(n, { id: 'b' + n, start: at(n, '18:00') })]).slice(0, 10) })
    const e = estimateBody(many, { now: NOW })
    const lean = e.today.weight.value - e.today.fat.value
    expect(lean).toBeCloseTo(64 + A.leanCapPerWeekKg, 2)
    expect(e.working.weight[1]).toMatchObject({ step: 'training', sessions: 10, sets: 200 })
  })
  it('a session on the scan\'s day counts only when it started after the scan', () => {
    const base = { measurements: [scan(5, kg80, '07:00')] }
    const later = estimateBody(person({ ...base, workouts: [session(5, { start: at(5, '18:00') })] }), { now: NOW })
    const before = estimateBody(person({ ...base, workouts: [session(5, { start: at(5, '06:00') })] }), { now: NOW })
    const noClock = estimateBody(person({ ...base, workouts: [{ id: 'x', d: ago(5), entries: [lift(20)] }] }), { now: NOW })
    expect(later.working.fat[1].sessions).toBe(1)
    expect(before.working.fat[1].sessions).toBe(0)
    expect(noClock.working.fat[1].sessions).toBe(0)
  })
  it('today\'s session is in today\'s estimate, and says so', () => {
    const e = estimateBody(person({ measurements: [scan(10, kg80)], workouts: [session(0, { start: at(0, '06:30') })] }), { now: NOW })
    expect(e.today_session).toEqual({ included: true, sessions: 1, sets: 20, cardio_min: 0, fat: -0.01, lean: 0.01 })
    expect(estimateBody(person({ measurements: [scan(10, kg80)] }), { now: NOW }).today_session.included).toBe(false)
  })
})

const r2 = x => Math.round(x * 100) / 100
// Scans with lean fixed at 64 and fat moving `perDay` a day, at days ago `ns`.
const series = (ns, perDay, from = 20) => ns.map((n, i) => scan(n, { w: 64 + from + perDay * (ns[0] - n), fat: from + perDay * (ns[0] - n), smm: 36 }))
// The profile logged workouts long before, so every interval is one whose training the app knows.
const logging = { workouts: [{ id: 'old', d: ago(400), start: at(400, '07:30'), end: at(400, '08:30'), entries: [lift(10)] }] }

describe('drift', () => {
  it('learned from scan pairs, shrunk towards zero, the recent interval weighing most', () => {
    const one = person({ ...logging, measurements: series([60, 30], -0.02) })
    const d1 = driftOf(one, [...series([60, 30], -0.02)].map(x => ({ d: x.d, t: new Date(x.d + 'T07:00:00').getTime(), w: x.scan.v.w, fat: x.scan.v.fat, lean: 64, smm: 36 })))
    expect(d1.fat).toBeCloseTo(-0.01, 6)
    expect(estimateBody(one, { now: NOW }).drift).toEqual({ fat: -0.01, lean: 0, intervals: 1 })
    // two intervals that agree: (1 + 0.5) × -0.02 / (1.5 + 1)
    expect(estimateBody(person({ ...logging, measurements: series([90, 60, 30], -0.02) }), { now: NOW }).drift.fat).toBe(-0.012)
    // clamped at 0.08 a day: -0.2 becomes -0.08, then shrunk
    expect(estimateBody(person({ ...logging, measurements: series([40, 30], -0.2) }), { now: NOW }).drift.fat).toBe(-0.04)
    // pairs closer than five days teach nothing
    expect(estimateBody(person({ ...logging, measurements: series([33, 30], -0.02) }), { now: NOW }).drift.intervals).toBe(0)
  })
  it('an interval the app knows no training for weighs a quarter', () => {
    expect(estimateBody(person({ measurements: series([60, 30], -0.02) }), { now: NOW }).drift.fat).toBe(-0.004)
  })
  it('what the training explains is not drift', () => {
    // the scans moved exactly what three sessions would: nothing is left for drift
    const ws = [50, 45, 40].map(n => session(n))
    const fat = 16 + 3 * -0.5 * 200 / 7700, lean = 64 + 60 * 0.0006
    const S = person({ workouts: ws, measurements: [scan(60, kg80), scan(30, { w: fat + lean, fat, smm: 36 * lean / 64 })] })
    const e = estimateBody(S, { now: NOW })
    expect(Math.abs(e.drift.fat)).toBeLessThan(0.0001)
    expect(Math.abs(e.drift.lean)).toBeLessThan(0.0001)
  })
  it('the estimate carries the drift on to today', () => {
    const e = estimateBody(person({ ...logging, measurements: series([60, 30], -0.02) }), { now: NOW })
    // 30 days at -0.01 from the scan's 19.4
    expect(e.today.fat.value).toBe(19.1)
    expect(e.working.fat.map(s => s.step)).toEqual(['scan', 'training', 'drift', 'result'])
    expect(e.working.fat[2]).toEqual({ step: 'drift', change: -0.3, per_day: -0.01 })
  })
})

describe('a weigh-in is a fact', () => {
  it('the estimated weight on its day is the weigh-in, three quarters of the gap in fat', () => {
    const S = person({ measurements: [scan(20, kg80)], bodyweight: [{ d: ago(5), w: 79, t: 1 }] })
    const on = estimateBodyOn(S, ago(5))
    expect(on).toMatchObject({ weight: 79, fat: 15.25, kind: 'estimate' })
    const e = estimateBody(S, { now: NOW })
    expect(e.today.weight).toMatchObject({ value: 79, kind: 'estimate' })
    expect(e.working.weight.find(s => s.step === 'weigh-in')).toEqual({ step: 'weigh-in', change: -1, date: ago(5), weight: 79 })
    expect(e.working.fat.find(s => s.step === 'weigh-in').change).toBe(-0.75)
    // the day before the weigh-in it was not known yet
    expect(estimateBodyOn(S, ago(6)).weight).toBe(80)
  })
  it('the latest one wins; one today makes today\'s weight measured', () => {
    const S = person({ measurements: [scan(20, kg80)], bodyweight: [{ d: ago(9), w: 78, t: 1 }, { d: ago(0), w: 79.4, t: 1 }] })
    expect(estimateBody(S, { now: NOW }).today.weight).toMatchObject({ value: 79.4, kind: 'measured', range: null })
  })
  it('the scan\'s own weigh-in (the import files one) is the scan\'s', () => {
    const S = person({ measurements: [scan(20, kg80)], bodyweight: [{ d: ago(20), w: 80, t: 1 }] })
    expect(estimateBody(S, { now: NOW }).working.weight.map(s => s.step)).not.toContain('weigh-in')
  })
  it('an lb profile: weigh-ins in lb, the estimate in kg, the weight shown in lb', () => {
    const S = person({ unit: 'lb', measurements: [scan(20, kg80)], bodyweight: [{ d: ago(5), w: 174.2, t: 1 }] })
    const e = estimateBody(S, { now: NOW })
    expect(e.unit).toBe('lb')
    expect(e.today.weight.value).toBe(r2(174.2 * 0.45359237))
    expect(e.today.weight.shown).toEqual({ value: 174.2, unit: 'lb' })
    expect(e.anchor.weight).toBe(80)
  })
})

describe('the range from checks against past scans', () => {
  it('good predictions narrow it below the prior; the miss is said', () => {
    const S = person({ ...logging, measurements: series([120, 90, 60, 30], -0.02) })
    const e = estimateBody(S, { now: NOW })
    expect(e.trust.checked).toBe(3)
    expect(e.trust.miss.fat).toBeLessThan(0.6)
    expect(e.today.fat.range).toBeLessThan(A.priorRange28.fat * Math.sqrt(30 / 28))
    // a further, well predicted scan: narrower again
    const more = estimateBody(person({ ...logging, measurements: series([150, 120, 90, 60, 30], -0.02) }), { now: NOW })
    expect(more.trust.miss.fat).toBeLessThan(e.trust.miss.fat)
    expect(more.today.fat.range).toBeLessThanOrEqual(e.today.fat.range)
  })
  it('checks of intervals the app knows no training for do not count', () => {
    const e = estimateBody(person({ measurements: series([90, 60, 30], -0.02) }), { now: NOW })
    expect(e.trust).toEqual({ checked: 0, miss: null })
  })
  it('bad predictions widen it, never past three times its 28-day value', () => {
    const zig = [120, 90, 60, 30].map((n, i) => scan(n, { w: 64 + (i % 2 ? 24 : 18), fat: i % 2 ? 24 : 18, smm: 36 }))
    const e = estimateBody(person({ ...logging, measurements: zig }), { now: NOW })
    expect(e.today.fat.range).toBeGreaterThan(A.priorRange28.fat)
  })
})

describe('a new scan', () => {
  it('becomes the anchor, and the estimate starts again from it', () => {
    const S = person({ ...logging, measurements: [...series([60, 30], -0.02), scan(2, { w: 82, fat: 17, smm: 36.5, pbf: 20.7 })] })
    const e = estimateBody(S, { now: NOW })
    expect(e.anchor).toMatchObject({ date: ago(2), weight: 82, fat: 17, pbf: 20.7 })
    expect(Math.abs(e.today.fat.value - 17)).toBeLessThan(0.1)
    expect(e.today.pbf.value).toBeCloseTo(20.7, 0)
    // a day before it, the older scan is still the anchor
    expect(estimateBodyOn(S, ago(3)).anchor).toBe(ago(30))
  })
})

describe('the working and the series', () => {
  const S = person({ ...logging, measurements: series([60, 30], -0.02).map(s => ({ ...s, scan: { ...s.scan, v: { ...s.scan.v, pbf: 23.3 } } })), workouts: [...logging.workouts, session(20, { cardio: [20, 9] }), session(12), session(3)], bodyweight: [{ d: ago(8), w: 82.9, t: 1 }] })
  const e = estimateBody(S, { now: NOW })
  it('adds up from the scan to the result, to the two decimals shown, for every metric', () => {
    for (const m of ESTIMATE_METRICS) {
      const w = e.working[m]
      expect(w.map(s => s.step)).toEqual(['scan', 'training', 'drift', 'weigh-in', 'result'])
      const sum = w.slice(1, -1).reduce((n, s) => n + s.change, w[0].value)
      expect(r2(sum)).toBe(w.at(-1).value)
      expect(w.at(-1).value).toBe(e.today[m].value)
    }
    expect(e.working.fat[1]).toMatchObject({ sessions: 3, sets: 60, cardio_min: 20 })
  })
  it('the series runs from the scan\'s day to today, its first point measured, its last today\'s estimate', () => {
    expect(e.series).toHaveLength(31)
    expect(e.series[0]).toMatchObject({ d: ago(30), kind: 'measured', fat: 19.4, pbf: 23.3 })
    expect(e.series.at(-1)).toEqual({ d: ago(0), weight: e.today.weight.value, pbf: e.today.pbf.value, smm: e.today.smm.value, fat: e.today.fat.value, kind: 'estimate' })
    const long = estimateBody(person({ measurements: [scan(200, kg80)] }), { now: NOW }).series
    expect(long.length).toBeLessThanOrEqual(A.seriesMaxPoints)
    expect(long[1].d).toBe(ago(193))
    expect(long.at(-1).d).toBe(ago(0))
  })
  it('the same input gives the same answer, and the input is not changed', () => {
    const before = JSON.stringify(S)
    expect(estimateBody(S, { now: NOW })).toEqual(e)
    expect(JSON.stringify(S)).toBe(before)
  })
})

describe('in the user\'s time zone', () => {
  const tz = process.env.TZ
  afterEach(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })
  const CASES = [
    { zone: 'Asia/Kolkata', now: Date.parse('2026-11-28T01:00:00+05:30'), today: '2026-11-28' },
    { zone: 'America/Los_Angeles', now: Date.parse('2026-11-27T20:00:00-08:00'), today: '2026-11-27' },
  ]
  for (const c of CASES) {
    it(`${c.zone}: today, the days since the scan and a session on its day are local`, () => {
      process.env.TZ = c.zone
      const scanDay = '2026-11-20'
      const S = person({
        measurements: [{ d: scanDay, scan: { src: 'inbody', at: '07:00', v: kg80 }, t: 1 }],
        workouts: [{ id: 'same', d: scanDay, start: new Date(scanDay + 'T18:00:00').getTime(), end: new Date(scanDay + 'T19:00:00').getTime(), entries: [lift(20)] },
          { id: 'today', d: c.today, start: new Date(c.today + 'T00:30:00').getTime(), end: new Date(c.today + 'T00:50:00').getTime(), entries: [lift(5)] }],
      })
      const e = estimateBody(S, { now: c.now })
      expect(e.date).toBe(c.today)
      expect(e.days).toBe(Number(c.today.slice(8)) - 20)
      expect(e.today_session).toMatchObject({ included: true, sessions: 1, sets: 5 })
      expect(e.working.fat[1]).toMatchObject({ sessions: 2, sets: 25 })
      expect(e.series.at(-1).d).toBe(c.today)
    })
  }
})
