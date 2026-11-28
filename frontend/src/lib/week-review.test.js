import { describe, expect, it } from 'vitest'
import { weekContext, weekStartFor, weekFigures, scanLine, cleanReview, saveReview, reviewOf, reviewsOf, REVIEW_LIMITS } from './week-review.js'
import { mergeStates, stampChange, STAMPED_MAPS } from './sync-merge.js'
import { trainingProfile } from './fixtures/training-profile.js'

// Saturday morning: this week is Monday 23 to Sunday 29 November.
const NOW = new Date('2026-11-28T09:00:00').getTime()
const DAY = 86400000

describe('weekStartFor', () => {
  it('this, last, or any day of a week; the profile\'s first weekday', () => {
    const S = { weekStart: 1 }
    expect(weekStartFor(S, 'this', { now: NOW })).toBe('2026-11-23')
    expect(weekStartFor(S, 'last', { now: NOW })).toBe('2026-11-16')
    expect(weekStartFor(S, '2026-11-04', { now: NOW })).toBe('2026-11-02')
    expect(weekStartFor({ weekStart: 0 }, 'this', { now: NOW })).toBe('2026-11-22')
    expect(weekStartFor(S, '2026-12-01', { now: NOW })).toBeNull()
    expect(weekStartFor(S, '2026-02-30', { now: NOW })).toBeNull()
    expect(weekStartFor(S, 'next', { now: NOW })).toBeNull()
  })
})

describe('weekContext', () => {
  const S = trainingProfile(NOW)
  const c = weekContext(S, { now: NOW })

  it('the sessions of the week against the week before', () => {
    expect(c.week).toEqual({ start: '2026-11-23', end: '2026-11-29', days_so_far: 6 })
    expect(c.sessions).toMatchObject({ count: 4, minutes: 460 })
    expect(c.sessions.days.map(d => [d.day, d.name, d.min])).toEqual([['Mon', 'Push', 115], ['Tue', 'Pull', 115], ['Thu', 'Legs', 115], ['Fri', 'Upper', 115]])
    expect(c.last_week).toMatchObject({ count: 4, minutes: 460 })
    expect(c.sessions.volume).toBeGreaterThan(c.last_week.volume)
  })

  it('working sets per muscle group, this week and last, warm-ups and cardio left out', () => {
    // Legs: 5 squat + 3 RDL + 3 extension + 3 curl, one set each; the treadmill counts nowhere.
    expect(c.sets_by_group.legs).toEqual([14, 14])
    expect(c.sets_by_group.chest[0]).toBeCloseTo(4 + 3 + 3 * 0.4, 1)
    expect(Object.keys(c.sets_by_group)).toEqual(['chest', 'back', 'shoulders', 'arms', 'core', 'legs'])
  })

  it('records, cardio, the weigh-ins and the plan', () => {
    expect(c.records).toEqual([
      { exercise: 'barbell bench press', date: '2026-11-23', set: '87.5 kg × 6' },
      { exercise: 'barbell full squat', date: '2026-11-26', set: '117.5 kg × 5' },
      { exercise: 'barbell romanian deadlift', date: '2026-11-26', set: '97.5 kg × 8' },
    ])
    // 20 + 15 + 15 + 25 on the machines, and a 35-minute run; last week a 90-minute match
    expect(c.cardio_min).toEqual([110, 165])
    expect(c.activities).toEqual(['Wed run 35 min'])
    expect(c.weight).toMatchObject({ weigh_ins: 6, change: -0.4 })
    expect(c.plan).toEqual({ planned_days: 4, done: 3, missed: ['Wed Legs'], unplanned_sessions: 1 })
  })

  it('the goals in short and the scan as one line, never the whole scan', () => {
    expect(c.goals.map(g => [g.metric, g.verdict])).toEqual([['weight', 'on track'], ['body_fat_percent', 'behind'], ['skeletal_muscle_mass', 'no deadline']])
    expect(c.goals[1].stale).toBe('The latest scan is 31 days old.')
    // beside the 31-day-old scan, today's estimate, said to be one; none beside today's weigh-in
    expect(c.goals[1].estimate_today).toEqual({ value: 19.7, range: 1.1, from_scan: '2026-10-28' })
    expect(c.goals[0].estimate_today).toBeUndefined()
    expect(c.scan).toBe('Latest scan 2026-10-28 (31 days ago, old): since 2026-09-23: weight -1.1 kg, muscle +0.3 kg, fat -1.4 kg.')
    expect(JSON.stringify(c)).not.toMatch(/score/)
  })

  it('stays small: a full week serialises to under 3 KB', () => {
    expect(JSON.stringify(c).length).toBeLessThan(3000)
  })

  it('last week, an empty week and a week that has not begun', () => {
    const last = weekContext(S, { now: NOW, week: 'last' })
    expect(last.week).toEqual({ start: '2026-11-16', end: '2026-11-22' })
    expect(last.plan).toEqual({ planned_days: 4, done: 4 })
    const empty = weekContext({ unit: 'lb' }, { now: NOW })
    expect(empty).toMatchObject({ unit: 'lb', sessions: { count: 0, minutes: 0, volume: 0, days: [] }, sets_by_group: {}, cardio_min: [0, 0] })
    expect(empty.plan).toBeUndefined()
    expect(weekContext(S, { now: NOW, week: '2026-12-07' })).toBeNull()
  })

  it('today planned and not trained yet is still to come, not missed', () => {
    const P = { ...trainingProfile(NOW), week: { 1: ['push'], 6: ['legs'] } }
    expect(weekContext(P, { now: NOW }).plan).toEqual({ planned_days: 1, done: 1, unplanned_sessions: 3, still_planned: 1 })
  })

  it('says when a review of the week is saved', () => {
    const P = trainingProfile(NOW)
    saveReview(P, 'this', { headline: 'Solid week', changed: ['Squat up 2.5 kg'], next: ['Keep going'] }, { now: NOW })
    expect(weekContext(P, { now: NOW }).saved_review).toEqual({ written: new Date(NOW).toISOString(), headline: 'Solid week' })
  })
})

describe('weekFigures', () => {
  const S = trainingProfile(NOW)
  it('sessions, working sets and the mean weigh-in, each against the week before', () => {
    // 13 + 14 + 14 + 15 work sets: warm-ups and the cardio at the end of each session left out
    expect(weekFigures(S, '2026-11-23')).toEqual({ week: '2026-11-23', sessions: { count: 4, last: 4 }, sets: { count: 56, change: 0 }, weight: { avg: 84.9, change: -0.4 } })
    // any day of the week, and the same numbers as the week's context
    const c = weekContext(S, { now: NOW })
    const f = weekFigures(S, '2026-11-27')
    expect(f.week).toBe(c.week.start)
    expect([f.sessions.count, f.sessions.last, f.weight.avg, f.weight.change]).toEqual([c.sessions.count, c.last_week.count, c.weight.avg, c.weight.change])
  })
  it('a week with one session against an empty one, no weigh-ins, a bad date', () => {
    const P = { weekStart: 1, workouts: [{ id: 'a', d: '2026-11-24', entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 8, done: false }] }] }] }
    expect(weekFigures(P, '2026-11-23')).toEqual({ week: '2026-11-23', sessions: { count: 1, last: 0 }, sets: { count: 1, change: 1 }, weight: { avg: null, change: null } })
    expect(weekFigures(P, '2026-11-30').sets).toEqual({ count: 0, change: -1 })
    expect(weekFigures(P, 'this')).toBeNull()
  })
})

describe('scanLine', () => {
  it('one scan, no scan', () => {
    const one = { measurements: [{ d: '2026-11-27', scan: { src: 'inbody', v: { w: 80.04, smm: 35, fat: 14.2 } } }] }
    expect(scanLine(one, { now: NOW })).toBe('Latest scan 2026-11-27 (yesterday): weight 80 kg, muscle 35 kg, fat 14.2 kg.')
    expect(scanLine({}, { now: NOW })).toBeNull()
  })
})

const REVIEW = {
  headline: 'Four sessions and a run, volume up, weight down 0.4 kg.',
  changed: ['Bench 87.5 kg × 6, a record', 'Legs moved from Wednesday to Thursday', ''],
  next: ['Keep legs on Wednesday', 'Book a scan: the last is a month old'],
  goals: ['Weight: on track, 5 kg to go by March'],
}

describe('cleanReview', () => {
  it('plain lines, empty ones dropped', () => {
    const r = cleanReview({ ...REVIEW, headline: '  Four\tsessions \u0007and a run ' })
    expect(r.review.headline).toBe('Four sessions and a run')
    expect(r.review.changed).toEqual(['Bench 87.5 kg × 6, a record', 'Legs moved from Wednesday to Thursday'])
    expect(r.review.goals).toHaveLength(1)
  })
  it('every problem at once, too long refused rather than cut', () => {
    const r = cleanReview({ headline: 'x'.repeat(141), changed: Array(7).fill('a'), next: [5, 'b'.repeat(201)], goals: 'on track' })
    expect(r.problems.map(p => p.field)).toEqual(['headline', 'changed', 'next[0]', 'next[1]', 'goals'])
    expect(r.problems[0].problem).toBe('is 141 characters; 140 at most')
    expect(cleanReview({ headline: 'ok', changed: [], next: ['  '] }).problems.map(p => p.field)).toEqual(['changed', 'next'])
    expect(cleanReview({}).problems.map(p => p.field)).toEqual(['headline', 'changed', 'next'])
  })
})

describe('saveReview', () => {
  it('one per week, by its start; written again, replaced', () => {
    const S = { weekStart: 1 }
    const a = saveReview(S, '2026-11-25', REVIEW, { now: NOW })
    expect(a).toMatchObject({ week: '2026-11-23', replaced: false, review: { week: '2026-11-23', by: 'claude', at: NOW, headline: REVIEW.headline } })
    expect(S.weekReviews['2026-11-23']._ts).toBeGreaterThanOrEqual(NOW)
    const b = saveReview(S, 'this', { ...REVIEW, headline: 'Redone' }, { now: NOW + 1000 })
    expect(b.replaced).toBe(true)
    expect(reviewOf(S, '2026-11-23').headline).toBe('Redone')
    expect(Object.keys(S.weekReviews)).toEqual(['2026-11-23'])
  })
  it('refuses a week to come and a bad review, all at once, and changes nothing', () => {
    const S = { weekStart: 1 }
    const r = saveReview(S, '2026-12-08', { headline: '' }, { now: NOW })
    expect(r.problems.map(p => p.field)).toEqual(['week', 'headline', 'changed', 'next'])
    expect(S.weekReviews).toBeUndefined()
  })
  it('keeps the newest 26 weeks', () => {
    const S = { weekStart: 1 }
    for (let i = 30; i >= 0; i--) saveReview(S, new Date(NOW - i * 7 * DAY).toISOString().slice(0, 10), REVIEW, { now: NOW })
    expect(Object.keys(S.weekReviews)).toHaveLength(REVIEW_LIMITS.keep)
    const weeks = reviewsOf(S).map(r => r.week)
    expect(weeks[0]).toBe('2026-11-23')
    expect(weeks).toHaveLength(26)
    expect(weeks[25] > '2026-05-01').toBe(true)
  })
  it('a broken stored entry reads as none', () => {
    const S = { weekReviews: { '2026-11-23': { _ts: 5 }, '2026-11-16': { headline: 'Ok', changed: ['a', 7], next: 'b' }, junk: { headline: 'x' } } }
    expect(reviewOf(S, '2026-11-23')).toBeNull()
    expect(reviewsOf(S)).toEqual([{ week: '2026-11-16', at: 0, by: 'claude', headline: 'Ok', changed: ['a'], next: [] }])
  })
  it('weekReviews syncs per week: two devices\' reviews both stay, the later write of a week wins', () => {
    expect(STAMPED_MAPS).toContain('weekReviews')
    const base = { weekStart: 1, _ts: NOW - 5000 }
    const edit = (S, fn, wall) => { const n = JSON.parse(JSON.stringify(S)); fn(n); n._ts = stampChange(S, n, wall); return n }
    const a = edit(base, s => saveReview(s, 'last', REVIEW, { now: NOW }), NOW)
    const b = edit(base, s => saveReview(s, 'this', REVIEW, { now: NOW + 10 }), NOW + 10)
    for (const m of [mergeStates(a, b), mergeStates(b, a)]) expect(reviewsOf(m).map(r => r.week)).toEqual(['2026-11-23', '2026-11-16'])
    const later = edit(a, s => saveReview(s, 'last', { ...REVIEW, headline: 'Second look' }, { now: NOW + 20 }), NOW + 20)
    for (const m of [mergeStates(later, b), mergeStates(b, later), mergeStates(a, later)]) expect(reviewOf(m, '2026-11-16').headline).toBe('Second look')
  })
})
