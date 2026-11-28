import { describe, expect, it } from 'vitest'
import { trainingContext, topSetText, bodyLine, usualExercises, MINUTES_RANGE } from './training-context.js'
import { trainingProfile } from './fixtures/training-profile.js'

const SAT = new Date('2026-11-28T09:00:00').getTime()
const MON = new Date('2026-11-30T06:00:00').getTime()

describe('trainingContext', () => {
  const S = trainingProfile(SAT)
  const c = trainingContext(S, { now: SAT })

  it('today, with nothing planned, says what is next', () => {
    expect(c.today).toEqual({ date: '2026-11-28', day: 'Saturday', planned: [], next_planned: 'Mon 2026-11-30: Push' })
    expect(c.time_budget_min).toBe(120)
    // 20, 15, 15 and 25 minutes a session, the last two weeks
    expect(c.cardio_per_session_min).toBe(19)
  })

  it('a planned day lists the routine as the plan sets it out', () => {
    const m = trainingContext(trainingProfile(MON), { now: MON, minutes: 75 })
    expect(m.today.planned).toEqual(['Push'])
    expect(m.today.plan).toEqual(['barbell bench press 4×6 87.5 kg', 'barbell seated overhead press 3×8 48 kg', 'dumbbell lateral raise 3×15 10 kg', 'cable pushdown 3×12 25 kg', 'run on treadmill 20 min'])
    expect(m.time_budget_min).toBe(75)
    // Monday morning: a new week with nothing in it yet
    expect(m.this_week).toEqual([])
    expect(m.last_week.sessions).toBe(4)
  })

  it('this week day by day: name, groups, top sets and cardio', () => {
    expect(c.this_week.map(d => d.day)).toEqual(['Mon 2026-11-23', 'Tue 2026-11-24', 'Thu 2026-11-26', 'Fri 2026-11-27'])
    expect(c.this_week[2]).toEqual({
      day: 'Thu 2026-11-26', name: 'Legs', groups: ['legs', 'back', 'core'],
      top_sets: ['barbell full squat: 117.5 kg × 5, 5 sets', 'barbell romanian deadlift: 97.5 kg × 8, 3 sets', 'lever leg extension: 50 kg × 12, 3 sets', 'lever lying leg curl: 40 kg × 12, 3 sets'],
      cardio_min: 15,
    })
  })

  it('last week per group, when each group was trained and how rested it is', () => {
    expect(c.last_week).toMatchObject({ sessions: 4, cardio_min: 75, sets_by_group: { legs: 14 } })
    expect(c.last_trained.legs).toBe('2 days ago, fatigued')
    expect(c.last_trained.chest).toBe('1 day ago, recovering')
    expect(Object.keys(c.last_trained)).toEqual(['chest', 'back', 'shoulders', 'arms', 'core', 'legs'])
  })

  it('goals and the body each in a line', () => {
    expect(c.goals[0]).toBe('Body weight 85 kg, goal 80 kg by 2027-03-28: on track (needs -0.29 a week, doing -0.34).')
    expect(c.goals[1]).toMatch(/^Body fat 20.9%, goal 16% by 2027-03-28: behind .* The latest scan is 31 days old\. Estimated today, not measured: 19.7% give or take 1.1, from the 2026-10-28 scan\.$/)
    // the weigh-in is today's: no estimate beside it
    expect(c.goals[0]).not.toMatch(/Estimated/)
    expect(c.body).toBe('Weight 85 kg on 2026-11-28, trend -0.34 kg a week over four weeks. Latest scan 2026-10-28, 31 days ago (old): body fat 20.9%, muscle 37.4 kg, fat mass 18 kg.')
  })

  it('their own exercises per group, most used first, with the last time', () => {
    expect(c.your_exercises.legs[0]).toBe('barbell full squat (0043): 117.5 kg × 5, 5 sets on 2026-11-26, 4 times')
    expect(c.your_exercises.chest).toEqual(['barbell bench press (0025): 82.5 kg × 8, 3 sets on 2026-11-27, 8 times'])
    expect(c.your_exercises.cardio[0]).toBe('run on treadmill (2197): 25 min at 9 km/h on 2026-11-27, 8 times')
    expect(Object.values(c.your_exercises).every(xs => xs.length <= 3)).toBe(true)
  })

  it('never the full history, the catalogue or the whole scan; about 4 KB', () => {
    const text = JSON.stringify(c)
    expect(text.length).toBeLessThan(4000)
    expect(text).not.toMatch(/score|"workouts"|"measurements"/)
  })

  it('the time budget is held to its range; an empty profile still answers', () => {
    expect(trainingContext(S, { now: SAT, minutes: 5 }).time_budget_min).toBe(MINUTES_RANGE[0])
    expect(trainingContext(S, { now: SAT, minutes: 999 }).time_budget_min).toBe(MINUTES_RANGE[1])
    const empty = trainingContext({}, { now: SAT })
    expect(empty).toMatchObject({ today: { planned: [] }, this_week: [], goals: [], body: null, your_exercises: {} })
    expect(empty.last_trained.legs).toBe('not in the record, ready')
    expect('cardio_per_session_min' in empty).toBe(false)
  })

  it('a session already done today is said', () => {
    const P = trainingProfile(SAT)
    P.workouts.push({ id: 'today', d: '2026-11-28', start: SAT - 3600e3, end: SAT, name: 'Arms', entries: [{ id: '0294', sets: [{ w: 16, r: 10, done: true }] }] })
    expect(trainingContext(P, { now: SAT }).today.already_trained).toEqual(['Arms'])
  })
})

describe('topSetText', () => {
  const S = { unit: 'lb' }
  it('weights, bodyweight, holds, cardio and nothing done', () => {
    expect(topSetText({ id: '0025', sets: [{ w: 185, r: 5, done: true }, { w: 205, r: 3, done: true }, { w: 225, r: 1, done: false }] }, S)).toBe('205 lb × 3, 2 sets')
    expect(topSetText({ id: '0652', sets: [{ w: 0, r: 9, done: true }] }, S)).toBe('9 reps')
    expect(topSetText({ id: 'x', target: { mode: 'time' }, sets: [{ sec: 40, done: true }, { sec: 60, done: true }] }, S)).toBe('60 s, 2 sets')
    expect(topSetText({ id: '2197', sets: [{ min: 12, speed: 8, done: true }, { min: 8, speed: 10, done: true }] }, S)).toBe('20 min at 10 km/h')
    expect(topSetText({ id: '0025', sets: [{ w: 60, r: 10, done: true, warmup: true }] }, S)).toBeNull()
  })
})

describe('bodyLine and usualExercises', () => {
  it('weight without a trend, no scan', () => {
    expect(bodyLine({ unit: 'kg', bodyweight: [{ d: '2026-11-27', w: 80.04 }] }, { now: SAT })).toBe('Weight 80 kg on 2026-11-27.')
  })
  it('the profile\'s own exercise counts under its body part', () => {
    const S = { customEx: [{ id: 'cu_1', n: 'landmine press', bp: 'shoulders', custom: true }], workouts: [{ id: 'w', d: '2026-11-27', entries: [{ id: 'cu_1', sets: [{ w: 20, r: 10, done: true }] }] }] }
    expect(usualExercises(S, { now: SAT })).toEqual({ shoulders: ['landmine press (cu_1): 20 kg × 10 on 2026-11-27, 1 time'] })
  })
})
