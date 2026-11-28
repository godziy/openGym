// The path to a body target, worked out from made-up people: a weight to lose, muscle to gain,
// a goal with no deadline, a goal whose only reading is older than it, checkpoints across a
// year end and February, and the dates in two time zones where the UTC day is not the local one.
import { afterEach, describe, expect, it } from 'vitest'
import { goalPaths, pathAt, pathGroups, monthEnd, addDays, daysFrom, PATH_DAYS, estimateSteps } from './goal-path.js'
import { setGoal, goalStatus, goalEstimate } from './body-goals.js'
import { estimateBody } from './body-estimate.js'

const at = iso => new Date(iso + 'T12:00:00').getTime()
const SET = at('2026-10-04')
const NOW = at('2027-01-11')
const scan = (d, v) => ({ d, scan: { src: 'inbody', at: '07:15', v }, t: 1 })

// Weighs in now and then from July on; scans in September and December.
function person() {
  const S = {
    unit: 'kg', weekStart: 1,
    bodyweight: [
      { d: '2026-05-01', w: 88.0 }, { d: '2026-07-15', w: 87.2 }, { d: '2026-10-01', w: 86.0 }, { d: '2026-10-04', w: 86.0 },
      { d: '2026-10-31', w: 84.8 }, { d: '2026-11-28', w: 84.5 }, { d: '2026-12-20', w: 83.0 }, { d: '2027-01-08', w: 81.7 },
    ],
    measurements: [scan('2026-09-01', { smm: 30.0, fat: 18.0, pbf: 21.0 }), scan('2026-12-01', { smm: 30.2, fat: 17.0, pbf: 20.1 })],
  }
  expect(setGoal(S, { metric: 'weight', target: 80, by: '2027-03-10' }, { now: SET }).goal).toBeTruthy()
  expect(setGoal(S, { metric: 'smm', target: 33, by: '2027-04-01' }, { now: SET }).goal).toBeTruthy()
  expect(setGoal(S, { metric: 'fat', target: 12 }, { now: SET }).goal).toBeTruthy()
  // body fat set after the last scan: nothing measured since
  expect(setGoal(S, { metric: 'pbf', target: 16, by: '2027-06-30' }, { now: at('2027-01-05') }).goal).toBeTruthy()
  return S
}
const of = (S, metric, now = NOW) => goalPaths(S, { now }).find(g => g.metric === metric)

describe('days', () => {
  it('month ends, February and leap years included; days across a year end', () => {
    expect(monthEnd('2026-10-04')).toBe('2026-10-31')
    expect(monthEnd('2027-02-01')).toBe('2027-02-28')
    expect(monthEnd('2028-02-10')).toBe('2028-02-29')
    expect(monthEnd('2026-12-31')).toBe('2026-12-31')
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02')
    expect(daysFrom('2026-10-04', '2027-03-10')).toBe(157)
  })
})

describe('a weight to lose', () => {
  const S = person()
  const g = of(S, 'weight')

  it('keeps goalStatus\'s goal and verdict as they are', () => {
    const st = goalStatus(S, { now: NOW }).find(x => x.metric === 'weight')
    expect(g).toMatchObject({ ...st })
    expect(g.state).toBe(st.verdict)
    expect(g.way).toBe(-1)
    expect(g.sinceSet).toBe(true)
  })
  it('the path runs from the day it was set at its start to the target on the deadline', () => {
    expect(g.path).toMatchObject({ from: { date: '2026-10-04', value: 86 }, to: { date: '2027-03-10', value: 80 }, days: 157 })
    expect(pathAt(g.path, '2026-10-04')).toBe(86)
    expect(pathAt(g.path, '2027-03-10')).toBe(80)
    // before the goal and after the deadline it holds its ends
    expect(pathAt(g.path, '2026-09-01')).toBe(86)
    expect(pathAt(g.path, '2027-05-01')).toBe(80)
    // 99 of 157 days gone: 86 - 6 * 99 / 157
    expect(g.path.today).toBe(82.22)
    expect(g.path.timeGonePct).toBe(63)
  })
  it('the last weigh-in under today\'s path is ahead of it on a goal to lose', () => {
    expect(g.current).toMatchObject({ value: 81.7, date: '2027-01-08', ageDays: 3 })
    expect(g.gap).toEqual({ value: -0.5, side: 'ahead', estimated: false })
    // no scan with weight and fat mass to start from: nothing is estimated
    expect(g.estimate).toBeNull()
    expect(g.now).toEqual({ value: 81.7, date: '2027-01-08', estimated: false, toGo: -1.7 })
    expect(g.pace).toEqual({ perWeek: g.actualPerWeek, estimated: false })
  })
  it('draws the weigh-ins from a little before the goal to today', () => {
    expect(g.readings[0]).toEqual({ date: '2026-07-15', value: 87.2 })
    expect(g.readings.at(-1)).toEqual({ date: '2027-01-08', value: 81.7 })
    expect(g.readings.some(r => r.date === '2026-05-01')).toBe(false)
    expect(g.span).toEqual({ from: '2026-07-15', to: '2027-03-10' })
  })
  it('a checkpoint at every month end, across the year and through February, the deadline last', () => {
    expect(g.checkpoints.map(c => c.date)).toEqual(['2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-10'])
    expect(g.checkpoints.map(c => c.deadline)).toEqual([false, false, false, false, false, true])
    expect(g.checkpoints.map(c => c.past)).toEqual([true, true, true, false, false, false])
    expect(g.checkpoints.filter(c => c.next).map(c => c.date)).toEqual(['2027-01-31'])
    const [oct, nov, dec] = g.checkpoints
    // a weigh-in on the day itself, under the path: a hit
    expect(oct).toMatchObject({ value: 84.97, reading: { date: '2026-10-31', value: 84.8 }, hit: true })
    // two days off and over the path: a miss
    expect(nov).toMatchObject({ value: 83.82, reading: { date: '2026-11-28', value: 84.5 }, hit: false })
    // nothing within PATH_DAYS.near days
    expect(dec).toMatchObject({ value: 82.64, reading: null, hit: null })
    expect(PATH_DAYS.near).toBe(4)
  })
})

describe('muscle to gain', () => {
  const g = of(person(), 'smm')
  it('a scan under today\'s path is off it on a goal to gain', () => {
    expect(g.way).toBe(1)
    expect(g.path.from).toEqual({ date: '2026-10-04', value: 30 })
    expect(g.path.today).toBe(31.66)
    expect(g.gap).toEqual({ value: -1.5, side: 'off', estimated: false })
    expect(g.estimate).toBeNull()
    expect(g.readings.map(r => r.date)).toEqual(['2026-09-01', '2026-12-01'])
    expect(g.checkpoints.at(-1)).toMatchObject({ date: '2027-04-01', deadline: true })
    expect(g.checkpoints[2]).toMatchObject({ date: '2026-12-31', reading: null, past: true })
  })
})

describe('no deadline, and a reading older than the goal', () => {
  const S = person()
  it('a goal with no deadline has no path, no gap and no checkpoints, and the chart runs past today', () => {
    const g = of(S, 'fat')
    expect(g.state).toBe('no deadline')
    expect(g.path).toBeNull()
    expect(g.gap).toBeNull()
    expect(g.checkpoints).toEqual([])
    expect(g.span.to).toBe(addDays('2027-01-11', PATH_DAYS.after))
  })
  it('with no scan since the goal was set it needs a scan, whatever the old scans would say', () => {
    const g = of(S, 'pbf')
    expect(g.verdict).not.toBe('needs a scan')
    expect(g.state).toBe('needs a scan')
    expect(g.tone).toBe('flat')
    expect(g.sinceSet).toBe(false)
    expect(g.current).toMatchObject({ date: '2026-12-01', source: 'scan' })
  })
  it('a weight goal with no weigh-in since it was set needs a weigh-in', () => {
    const P = { unit: 'kg', bodyweight: [{ d: '2026-10-01', w: 90 }], measurements: [] }
    setGoal(P, { metric: 'weight', target: 85, by: '2027-02-01' }, { now: SET })
    expect(of(P, 'weight').state).toBe('needs a weigh-in')
    P.bodyweight.push({ d: '2026-10-20', w: 89 })
    expect(of(P, 'weight').state).not.toBe('needs a weigh-in')
  })
  it('groups the goals for the lead sentence', () => {
    const groups = pathGroups(goalPaths(S, { now: NOW }))
    expect(groups.needsReading.map(g => g.metric)).toEqual(['pbf'])
    expect(groups.other.map(g => g.metric)).toEqual(['fat'])
    expect([...groups.onPath, ...groups.behind, ...groups.reached].map(g => g.metric).sort()).toEqual(['smm', 'weight'])
  })
  it('no goals, no paths', () => {
    expect(goalPaths({ unit: 'kg', bodyweight: [] }, { now: NOW })).toEqual([])
    expect(pathGroups([])).toEqual({ onPath: [], behind: [], needsReading: [], reached: [], other: [] })
  })
})

describe('the local day, in two zones where UTC says another', () => {
  const tz = process.env.TZ
  afterEach(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })
  const CASES = [
    // 01:00 on Monday 30 November in India is still the 29th in UTC.
    { zone: 'Asia/Kolkata', now: Date.parse('2026-11-30T01:00:00+05:30'), utc: '2026-11-29' },
    // 20:00 on Monday 30 November in California is already 1 December in UTC.
    { zone: 'America/Los_Angeles', now: Date.parse('2026-11-30T20:00:00-08:00'), utc: '2026-12-01' },
  ]
  for (const c of CASES) {
    it(`in ${c.zone}, when UTC says ${c.utc}`, () => {
      process.env.TZ = c.zone
      expect(new Date(c.now).toISOString().slice(0, 10)).toBe(c.utc)
      const P = { unit: 'kg', bodyweight: [{ d: '2026-11-30', w: 90 }], measurements: [] }
      expect(setGoal(P, { metric: 'weight', target: 87, by: '2027-01-31' }, { now: c.now }).goal.set).toBe('2026-11-30')
      const g = goalPaths(P, { now: c.now })[0]
      expect(g.path.from).toEqual({ date: '2026-11-30', value: 90 })
      expect(g.path.today).toBe(90)
      expect(g.path.timeGonePct).toBe(0)
      expect(g.current).toMatchObject({ date: '2026-11-30', ageDays: 0 })
      // the month end the goal starts on is no checkpoint; the rest are the real days
      expect(g.checkpoints.map(x => x.date)).toEqual(['2026-12-31', '2027-01-31'])
      expect(g.checkpoints[0].value).toBe(pathAt(g.path, '2026-12-31'))
      expect(g.checkpoints[0].next).toBe(true)
    })
  }
})

// Scans with weight and fat mass, so there is an estimate between them and today.
describe('with an estimate between scans', () => {
  const lift = n => ({ id: '0025', sets: Array.from({ length: n }, () => ({ w: 70, r: 8, done: true })) })
  const run = min => ({ id: '2197', target: { mode: 'cardio' }, sets: [{ min, speed: 9, done: true }] })
  const workout = (d, sets, min = 0) => ({ id: 'w' + d, d, start: at(d) - 3600e3, end: at(d), entries: [lift(sets), ...(min ? [run(min)] : [])] })
  function scanned({ unit = 'kg', weighToday = false } = {}) {
    const k = unit === 'lb' ? 2.2046226218 : 1
    const S = {
      unit, weekStart: 1,
      bodyweight: [{ d: '2026-10-04', w: 86 * k }, { d: '2026-12-01', w: 84.6 * k }, { d: '2026-12-20', w: 84 * k }, ...(weighToday ? [{ d: '2027-01-11', w: 83.5 * k }] : [])],
      workouts: ['2026-12-03', '2026-12-08', '2026-12-15', '2026-12-29', '2027-01-05', '2027-01-09'].map(d => workout(d, 16, 20)),
      measurements: [scan('2026-09-01', { w: 86.5, smm: 30.0, fat: 18.0, pbf: 20.8 }), scan('2026-12-01', { w: 84.6, smm: 30.2, fat: 17.0, pbf: 20.1 })],
    }
    setGoal(S, { metric: 'weight', target: 80 * k, by: '2027-03-10' }, { now: SET })
    setGoal(S, { metric: 'smm', target: 33, by: '2027-04-01' }, { now: SET })
    setGoal(S, { metric: 'fat', target: 12 }, { now: SET })
    // body fat set after the last scan: without an estimate it would need one
    setGoal(S, { metric: 'pbf', target: 16, by: '2027-06-30' }, { now: at('2026-12-05') })
    return S
  }
  const est = S => estimateBody(S, { now: NOW })

  it('body fat to lose: today is the estimate, flagged, and the scan stays the last fact', () => {
    const S = scanned()
    const g = of(S, 'pbf')
    const e = goalEstimate(goalStatus(S, { now: NOW }).find(x => x.metric === 'pbf'), est(S))
    expect(g.estimate).toMatchObject({ value: e.value, range: e.range, fromScan: '2026-12-01' })
    expect(g.current).toMatchObject({ value: 20.1, date: '2026-12-01', source: 'scan' })
    expect(g.now).toEqual({ value: e.value, date: '2027-01-11', estimated: true, toGo: Math.round((16 - e.value) * 10) / 10 })
    expect(g.gap).toEqual({ value: Math.round((e.value - g.path.today) * 10) / 10, side: expect.any(String), estimated: true })
    // no scan since it was set, but the estimate on its path decides: never 'needs a scan'
    expect(g.verdict).toBe(goalStatus(S, { now: NOW }).find(x => x.metric === 'pbf').verdict)
    expect(g.stateEstimated).toBe(true)
    expect(g.state).toBe(g.gap.side === 'off' ? 'behind' : 'on track')
    expect(g.estimate.series[0]).toEqual({ date: '2026-12-01', value: 20.1 })
    expect(g.estimate.series.at(-1).date).toBe('2027-01-11')
    // doing: the estimate's change a week since the scan
    expect(g.pace).toEqual({ perWeek: Math.round((e.value - 20.1) / 41 * 7 * 100) / 100, estimated: true })
  })
  it('the working, as printed, adds up from the scan to the result', () => {
    const g = of(scanned(), 'pbf')
    const w = g.estimate.working
    expect(w.map(x => x.step)).toEqual(['scan', 'training', 'drift', 'weigh-in', 'result'])
    expect(w[0]).toEqual({ step: 'scan', value: 20.1, date: '2026-12-01' })
    expect(w[1]).toMatchObject({ sessions: 6, sets: 96, cardioMin: 120 })
    const sum = w.slice(1, -1).reduce((n, x) => n + x.change, w[0].value)
    expect(Math.round(sum * 10) / 10).toBe(w.at(-1).value)
    expect(w.at(-1).value).toBe(g.estimate.value)
    // the scans before had no training logged between them: nothing checked yet
    expect(g.estimate.trust).toEqual({ checked: 0, miss: null })
    expect(g.estimate.todaySession).toEqual({ included: false, sessions: 0, sets: 0, cardioMin: 0 })
  })
  it('muscle to gain: the state follows the estimate\'s side of the path', () => {
    const g = of(scanned(), 'smm')
    expect(g.way).toBe(1)
    expect(g.now.estimated).toBe(true)
    expect(g.state).toBe(g.gap.side === 'off' ? 'behind' : 'on track')
    expect(g.gap.side).toBe(g.gap.value === 0 ? 'on' : g.gap.value > 0 ? 'ahead' : 'off')
  })
  it('a goal with no deadline is estimated but keeps its state', () => {
    const g = of(scanned(), 'fat')
    expect(g.now.estimated).toBe(true)
    expect(g.path).toBeNull()
    expect(g.gap).toBeNull()
    expect(g.stateEstimated).toBe(false)
    expect(g.state).toBe(g.verdict)
  })
  it('a weigh-in today: weight is measured while body fat is estimated', () => {
    const S = scanned({ weighToday: true })
    const w = of(S, 'weight'), f = of(S, 'pbf')
    expect(w.estimate).toBeNull()
    expect(w.now).toMatchObject({ value: 83.5, date: '2027-01-11', estimated: false })
    expect(w.gap.estimated).toBe(false)
    expect(f.now.estimated).toBe(true)
  })
  it('weight on a lb profile is estimated in lb, its working too', () => {
    const S = scanned({ unit: 'lb' })
    const g = of(S, 'weight')
    const e = est(S)
    expect(g.unit).toBe('lb')
    expect(g.estimate.value).toBe(Math.round(e.today.weight.value / 0.45359237 * 10) / 10)
    expect(g.estimate.working[0].value).toBe(Math.round(84.6 / 0.45359237 * 10) / 10)
    expect(g.estimate.working.at(-1).value).toBe(g.estimate.value)
  })
  it('once a scan has been checked against an estimate, its miss for this metric', () => {
    const S = scanned()
    S.workouts.push(...['2026-09-10', '2026-10-01', '2026-10-20', '2026-11-10'].map(d => workout(d, 16, 20)))
    const t = of(S, 'pbf').estimate.trust
    expect(t.checked).toBe(1)
    expect(t.miss).toBe(Math.round(estimateBody(S, { now: NOW }).trust.miss.pbf * 10) / 10)
  })
  it('a session today is counted in the estimate', () => {
    const S = scanned()
    S.workouts.push(workout('2027-01-11', 10))
    expect(of(S, 'pbf').estimate.todaySession).toEqual({ included: true, sessions: 1, sets: 10, cardioMin: 0 })
  })
})

describe('estimateSteps', () => {
  it('takes each change between the rounded running values, so the printed rows add up', () => {
    const w = [{ step: 'scan', value: 32.74, date: '2026-09-23' }, { step: 'training', change: -0.36, sessions: 3, sets: 40, cardio_min: 50 },
      { step: 'drift', change: 0.07 }, { step: 'result', value: 32.45 }]
    expect(estimateSteps(w)).toEqual([
      { step: 'scan', value: 32.7, date: '2026-09-23' }, { step: 'training', change: -0.3, sessions: 3, sets: 40, cardioMin: 50 },
      { step: 'drift', change: 0.1 }, { step: 'result', value: 32.5 },
    ])
    expect(estimateSteps(null)).toEqual([])
  })
})
