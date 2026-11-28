import { describe, expect, it } from 'vitest'
import { setGoal, clearGoal, readGoals, goalStatus, goalBrief, goalEstimate, currentValue, actualPace, cleanLine, GOAL_KEYS } from './body-goals.js'
import { mergeStates, stampChange, STAMPED_MAPS } from './sync-merge.js'
import { convertStateUnit } from './units.js'

const NOW = new Date('2026-11-28T09:00:00').getTime()
const DAY = 86400000
const iso = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
const daysAgo = n => iso(NOW - n * DAY)
const scan = (d, v) => ({ d, scan: { src: 'inbody', at: '07:30', v }, t: 1 })

// A made-up lifter: weighs in most mornings, losing about 0.3 kg a week, two InBody scans.
function profile(over = {}) {
  const bodyweight = []
  for (let i = 30; i >= 0; i -= 2) bodyweight.push({ d: daysAgo(i), w: Math.round((85 - (30 - i) * 0.3 / 7) * 10) / 10, t: NOW - i * DAY })
  return {
    unit: 'kg', _ts: NOW - 5000, targetW: null, bodyweight,
    measurements: [
      scan(daysAgo(66), { w: 85.2, smm: 36.0, fat: 17.5, pbf: 20.5 }),
      scan(daysAgo(36), { w: 84.1, smm: 36.4, fat: 16.2, pbf: 19.3 }),
    ],
    ...over,
  }
}

describe('setGoal', () => {
  it('a weight goal sets the app\'s goal line, with a start from the latest weigh-in', () => {
    const S = profile()
    const r = setGoal(S, { metric: 'weight', target: 78, by: '2027-03-01', note: '  cut for summer\n' }, { now: NOW })
    expect(r.problems).toBeUndefined()
    expect(S.targetW).toBe(78)
    expect(S.bodyGoals.weight).toMatchObject({ target: 78, by: '2027-03-01', note: 'cut for summer', at: '2026-11-28', base: { v: 83.7, d: '2026-11-28' } })
    expect(S.bodyGoals.weight._ts).toBeGreaterThanOrEqual(NOW)
    expect(r.goal).toMatchObject({ metric: 'weight', target: 78, unit: 'kg', by: '2027-03-01', base: { value: 83.7, date: '2026-11-28' } })
  })

  it('composition goals start from the latest scan, masses in kg whatever the profile weighs in', () => {
    const S = profile({ unit: 'lb' })
    expect(setGoal(S, { metric: 'pbf', target: 15 }, { now: NOW }).goal).toMatchObject({ target: 15, unit: '%', base: { value: 19.3, date: daysAgo(36) } })
    expect(setGoal(S, { metric: 'smm', target: 88.2, unit: 'lb' }, { now: NOW }).goal).toMatchObject({ target: 40, unit: 'kg' })
    expect(S.targetW).toBeNull()
    expect(readGoals(S).map(g => g.metric)).toEqual(['pbf', 'smm'])
  })

  it('a weight goal in the other unit lands in the profile\'s unit', () => {
    const S = profile({ unit: 'lb', bodyweight: [{ d: daysAgo(1), w: 180, t: 1 }] })
    setGoal(S, { metric: 'weight', target: 75, unit: 'kg' }, { now: NOW })
    expect(S.targetW).toBe(165.3)
    expect(S.bodyGoals.weight.target).toBe(75)
    expect(readGoals(S)[0]).toMatchObject({ target: 165.3, unit: 'lb', base: { value: 180 } })
  })

  it('every problem at once, and nothing changed', () => {
    const S = profile()
    const before = JSON.stringify(S)
    const r = setGoal(S, { metric: 'pbf', target: 95, unit: 'kg', by: '2026-11-01', note: 'x'.repeat(141) }, { now: NOW })
    expect(r.problems.map(p => p.field)).toEqual(['unit', 'target', 'by', 'note'])
    expect(setGoal(S, { metric: 'waist', target: 80 }, { now: NOW }).problems[0].field).toBe('metric')
    expect(setGoal(S, { metric: 'weight', target: '78' }, { now: NOW }).problems[0].field).toBe('target')
    expect(setGoal(S, { metric: 'weight', target: 78, by: '2026-02-30' }, { now: NOW }).problems[0].problem).toMatch(/real/)
    expect(setGoal(S, { metric: 'weight', target: 78, by: '2033-01-01' }, { now: NOW }).problems[0].problem).toMatch(/five years/)
    expect(JSON.stringify(S)).toBe(before)
  })

  it('the same target again keeps its start; a new target records a new one', () => {
    const S = profile()
    setGoal(S, { metric: 'pbf', target: 15 }, { now: NOW - 10 * DAY })
    S.measurements.push(scan(daysAgo(3), { w: 83.5, smm: 36.6, fat: 15.1, pbf: 18.1 }))
    setGoal(S, { metric: 'pbf', target: 15, by: '2027-02-01' }, { now: NOW })
    expect(S.bodyGoals.pbf).toMatchObject({ base: { v: 19.3 }, at: daysAgo(10), by: '2027-02-01' })
    setGoal(S, { metric: 'pbf', target: 14 }, { now: NOW })
    expect(S.bodyGoals.pbf).toMatchObject({ base: { v: 18.1, d: daysAgo(3) }, at: '2026-11-28' })
    expect(S.bodyGoals.pbf.by).toBeUndefined()
  })

  it('a goal with nothing measured yet has no start', () => {
    const S = { unit: 'kg' }
    expect(setGoal(S, { metric: 'fat', target: 12 }, { now: NOW }).goal).toMatchObject({ base: null })
    expect(goalStatus(S, { now: NOW })[0]).toMatchObject({ metric: 'fat', current: null, verdict: 'no data' })
  })
})

describe('the weight goal and targetW are one thing', () => {
  it('targetW moved in the app is the target, without the start and deadline of the old one', () => {
    const S = profile()
    setGoal(S, { metric: 'weight', target: 78, by: '2027-03-01' }, { now: NOW })
    S.targetW = 76
    expect(readGoals(S)).toEqual([{ metric: 'weight', label: 'Body weight', unit: 'kg', target: 76, by: null, base: null, note: null, set: null, fromApp: true }])
    expect(goalStatus(S, { now: NOW })[0]).toMatchObject({ target: 76, verdict: 'no deadline', toGo: -7.7 })
  })
  it('a goal line set only in the app reads as a weight goal', () => {
    expect(readGoals(profile({ targetW: 80 }))[0]).toMatchObject({ metric: 'weight', target: 80, fromApp: true })
  })
  it('targetW cleared in the app: no weight goal', () => {
    const S = profile()
    setGoal(S, { metric: 'weight', target: 78 }, { now: NOW })
    S.targetW = null
    expect(readGoals(S)).toEqual([])
  })
  it('a kg/lb switch keeps the goal (the line converts, the entry is kept in kg)', () => {
    const S = profile()
    setGoal(S, { metric: 'weight', target: 78.5, by: '2027-03-01' }, { now: NOW })
    const lb = convertStateUnit(S, 'lb')
    expect(readGoals(lb)[0]).toMatchObject({ target: 173.1, unit: 'lb', by: '2027-03-01', base: { value: 184.5 } })
  })
  it('clearing the weight goal clears targetW, and the entry is a stamped empty one', () => {
    const S = profile()
    setGoal(S, { metric: 'weight', target: 78 }, { now: NOW })
    expect(clearGoal(S, 'weight', { now: NOW + 1000 })).toBe(true)
    expect(S.targetW).toBeNull()
    expect(Object.keys(S.bodyGoals.weight)).toEqual(['_ts'])
    expect(clearGoal(S, 'weight', { now: NOW + 2000 })).toBe(false)
    expect(clearGoal(S, 'nope')).toBe(false)
  })
  it('a goal line that only the app set can be cleared too', () => {
    const S = profile({ targetW: 80 })
    expect(clearGoal(S, 'weight', { now: NOW })).toBe(true)
    expect(S.targetW).toBeNull()
  })
})

describe('current values and pace', () => {
  it('weight from the weigh-ins, composition from the latest scan, body fat from a check-in when there is no scan', () => {
    const S = profile()
    expect(currentValue(S, 'weight', { now: NOW })).toEqual({ value: 83.7, date: '2026-11-28', source: 'weigh-in' })
    expect(currentValue(S, 'smm', { now: NOW })).toEqual({ value: 36.4, date: daysAgo(36), source: 'scan' })
    const noScan = profile({ measurements: [{ d: daysAgo(20), bodyFat: 21, t: 1 }, { d: daysAgo(5), bodyFat: 20.2, t: 1 }] })
    expect(currentValue(noScan, 'pbf', { now: NOW })).toEqual({ value: 20.2, date: daysAgo(5), source: 'measurement' })
    expect(currentValue(noScan, 'smm', { now: NOW })).toBeNull()
    expect(actualPace(noScan, 'pbf', { now: NOW })).toBe(-0.37)
  })
  it('weight pace is the four-week trend; composition the last two scans, a week apart at least', () => {
    const S = profile()
    expect(actualPace(S, 'weight', { now: NOW })).toBeCloseTo(-0.3, 1)
    expect(actualPace(S, 'fat', { now: NOW })).toBe(-0.3)
    S.measurements.push(scan(daysAgo(33), { smm: 36.5, fat: 16, pbf: 19.1 }))
    expect(actualPace(S, 'fat', { now: NOW })).toBeNull()
    expect(actualPace({ bodyweight: [{ d: daysAgo(1), w: 80 }] }, 'weight', { now: NOW })).toBeNull()
  })
  it('a reading dated in the future is not the current one', () => {
    const S = profile()
    S.bodyweight.push({ d: '2026-12-05', w: 70, t: 1 })
    expect(currentValue(S, 'weight', { now: NOW }).value).toBe(83.7)
  })
})

describe('goalStatus', () => {
  it('on track, behind, ahead and reached, by the pace', () => {
    const S = profile()
    // -0.3 kg a week, 13 weeks to lose 3.7: needs -0.28 → on track
    setGoal(S, { metric: 'weight', target: 80, by: daysAgo(-91) }, { now: NOW })
    let st = goalStatus(S, { now: NOW })[0]
    expect(st).toMatchObject({ metric: 'weight', target: 80, toGo: -3.7, daysLeft: 91, progressPct: 0, verdict: 'on track' })
    expect(st.neededPerWeek).toBeCloseTo(-0.28, 2)
    expect(st.current).toEqual({ value: 83.7, date: '2026-11-28', source: 'weigh-in', ageDays: 0 })
    // the same in four weeks: behind
    setGoal(S, { metric: 'weight', target: 80, by: daysAgo(-28) }, { now: NOW })
    expect(goalStatus(S, { now: NOW })[0].verdict).toBe('behind')
    // a year: well ahead
    setGoal(S, { metric: 'weight', target: 80, by: daysAgo(-365) }, { now: NOW })
    expect(goalStatus(S, { now: NOW })[0].verdict).toBe('ahead')
    // a weigh-in past the target
    S.bodyweight[S.bodyweight.length - 1].w = 79.9
    st = goalStatus(S, { now: NOW })[0]
    expect(st).toMatchObject({ verdict: 'reached', progressPct: 103, toGo: 0.1 })
  })

  it('progress from the start, and a gain goal reached past its target', () => {
    const S = profile()
    setGoal(S, { metric: 'smm', target: 37.4 }, { now: NOW - 40 * DAY })
    expect(S.bodyGoals.smm.base).toEqual({ v: 36, d: daysAgo(66) })
    let st = goalStatus(S, { now: NOW })[0]
    expect(st).toMatchObject({ progressPct: 29, toGo: 1, verdict: 'no deadline', actualPerWeek: 0.09 })
    S.measurements.push(scan(daysAgo(2), { smm: 37.6, fat: 15, pbf: 18 }))
    st = goalStatus(S, { now: NOW })[0]
    expect(st).toMatchObject({ verdict: 'reached', progressPct: 114, toGo: -0.2 })
  })

  it('an old scan is said to be old, and a passed deadline is behind', () => {
    const S = profile()
    setGoal(S, { metric: 'pbf', target: 15, by: daysAgo(10) }, { now: NOW - 70 * DAY })
    const st = goalStatus(S, { now: NOW })[0]
    expect(st.stale).toBe('The latest scan is 36 days old.')
    expect(st.daysLeft).toBe(-10)
    expect(st.verdict).toBe('behind')
  })

  it('with no pace yet, the share of the way done against the time gone', () => {
    const S = profile({ measurements: [scan(daysAgo(30), { smm: 36, fat: 18, pbf: 20 })] })
    setGoal(S, { metric: 'fat', target: 14, by: daysAgo(-30) }, { now: NOW - 30 * DAY })
    S.measurements.push(scan(daysAgo(5), { smm: 36, fat: 16.4, pbf: 19.1 }), scan(daysAgo(3), { smm: 36, fat: 16.2, pbf: 19 }))
    // the last two scans are too close for a pace; 45 % done at 50 % of the time
    const st = goalStatus(S, { now: NOW })[0]
    expect(st.actualPerWeek).toBeNull()
    expect(st).toMatchObject({ progressPct: 45, verdict: 'on track' })
  })

  it('goalBrief keeps only what is known', () => {
    const S = profile()
    setGoal(S, { metric: 'weight', target: 80, by: daysAgo(-91) }, { now: NOW })
    setGoal(S, { metric: 'fat', target: 12 }, { now: NOW })
    const brief = goalBrief(goalStatus(S, { now: NOW }))
    expect(brief[0]).toMatchObject({ metric: 'weight', target: 80, unit: 'kg', now: 83.7, to_go: -3.7, by: daysAgo(-91), done_pct: 0, verdict: 'on track' })
    expect(brief[1]).toEqual({ metric: 'body_fat_mass', target: 12, unit: 'kg', now: 16.2, as_of: daysAgo(36), to_go: -4.2, done_pct: 0, pace_per_week: -0.3, verdict: 'no deadline', stale: 'The latest scan is 36 days old.' })
  })
})

describe('goalEstimate', () => {
  const est = { date: '2026-11-28', anchor: { date: '2026-10-28' }, today: { weight: { value: 80.5, range: 0.6, kind: 'estimate' }, pbf: { value: 19.66, range: 1.05, kind: 'estimate' }, fat: { value: 16, range: null, kind: 'measured' } } }
  it('beside a reading older than today, in the goal\'s unit; never beside today\'s or a measured value', () => {
    expect(goalEstimate({ metric: 'pbf', unit: '%', current: { date: '2026-10-28' } }, est)).toEqual({ value: 19.7, range: 1.1, from_scan: '2026-10-28' })
    expect(goalEstimate({ metric: 'weight', unit: 'lb', current: { date: '2026-11-20' } }, est)).toEqual({ value: 177.5, range: 1.3, from_scan: '2026-10-28' })
    expect(goalEstimate({ metric: 'weight', unit: 'kg', current: { date: '2026-11-28' } }, est)).toBeNull()
    expect(goalEstimate({ metric: 'fat', unit: 'kg', current: { date: '2026-10-28' } }, est)).toBeNull()
    expect(goalEstimate({ metric: 'pbf', unit: '%', current: null }, est)).toBeNull()
    expect(goalEstimate({ metric: 'pbf', unit: '%', current: { date: '2026-10-28' } }, null)).toBeNull()
  })
})

describe('storage and sync', () => {
  it('bodyGoals is a stamped map: two devices setting different goals keep both, and a clear stays cleared', () => {
    expect(STAMPED_MAPS).toContain('bodyGoals')
    const base = profile()
    const edit = (S, fn, wall) => { const n = JSON.parse(JSON.stringify(S)); fn(n); n._ts = stampChange(S, n, wall); return n }
    const phone = edit(base, s => setGoal(s, { metric: 'pbf', target: 15 }, { now: NOW + 1000 }), NOW + 1000)
    const laptop = edit(base, s => setGoal(s, { metric: 'weight', target: 79 }, { now: NOW + 2000 }), NOW + 2000)
    for (const m of [mergeStates(phone, laptop), mergeStates(laptop, phone)]) {
      expect(readGoals(m).map(g => [g.metric, g.target])).toEqual([['weight', 79], ['pbf', 15]])
    }
    const both = mergeStates(phone, laptop)
    const cleared = edit(both, s => clearGoal(s, 'pbf', { now: NOW + 3000 }), NOW + 3000)
    // the other device still holds the goal it set, older
    expect(readGoals(mergeStates(phone, cleared)).map(g => g.metric)).toEqual(['weight'])
    expect(readGoals(mergeStates(cleared, phone)).map(g => g.metric)).toEqual(['weight'])
  })

  it('cleanLine takes out control and direction characters', () => {
    expect(cleanLine('a\u0000b\u202ec\n\td  ')).toBe('a b c d')
    expect(cleanLine(5)).toBe('')
    expect(GOAL_KEYS).toEqual(['weight', 'pbf', 'smm', 'fat'])
  })
})
