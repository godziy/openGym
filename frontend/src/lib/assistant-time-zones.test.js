// Every date the assistant's contexts and goals derive (today, its weekday, the week, days left,
// the day a goal is set) is the process's local date, never the UTC one. The MCP container sets
// TZ to the user's zone (docker-compose.yml); here each case sets it, the way streak.test.js does
// (Node reads process.env.TZ again when it changes), at an instant whose UTC date is not the local one.
import { afterEach, describe, expect, it } from 'vitest'
import { weekStartFor, weekContext, weekFigures } from './week-review.js'
import { trainingContext } from './training-context.js'
import { setGoal, goalStatus } from './body-goals.js'
import { trainingProfile } from './fixtures/training-profile.js'

const CASES = [
  // 01:00 on Saturday in India is still Friday in UTC.
  { zone: 'Asia/Kolkata', now: Date.parse('2026-11-28T01:00:00+05:30'), today: '2026-11-28', day: 'Saturday', utc: '2026-11-27', soFar: 6, daysLeft: 93 },
  // 20:00 on Friday in California is already Saturday in UTC.
  { zone: 'America/Los_Angeles', now: Date.parse('2026-11-27T20:00:00-08:00'), today: '2026-11-27', day: 'Friday', utc: '2026-11-28', soFar: 5, daysLeft: 94 },
]

describe('the assistant\'s dates are local dates', () => {
  const tz = process.env.TZ
  afterEach(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })

  for (const c of CASES) {
    it(`in ${c.zone}, when UTC says ${c.utc}`, () => {
      process.env.TZ = c.zone
      expect(new Date(c.now).toISOString().slice(0, 10)).toBe(c.utc)
      const S = trainingProfile(c.now)
      expect(weekStartFor(S, 'this', { now: c.now })).toBe('2026-11-23')
      expect(weekStartFor(S, 'last', { now: c.now })).toBe('2026-11-16')
      const t = trainingContext(S, { now: c.now })
      expect(t.today).toMatchObject({ date: c.today, day: c.day })
      expect(t.this_week.every(d => d.day.slice(4) <= c.today)).toBe(true)
      const w = weekContext(S, { now: c.now })
      expect(w.week).toEqual({ start: '2026-11-23', end: '2026-11-29', days_so_far: c.soFar })
      expect(weekFigures(S, c.today).week).toBe('2026-11-23')
      const r = setGoal(S, { metric: 'weight', target: 79, by: '2027-03-01' }, { now: c.now })
      expect(r.goal.set).toBe(c.today)
      expect(goalStatus(S, { now: c.now }).find(g => g.metric === 'weight').daysLeft).toBe(c.daysLeft)
      // The weigh-in of the local today is today's: 0 days old.
      expect(goalStatus(S, { now: c.now })[0].current).toMatchObject({ date: c.today, ageDays: 0 })
    })
  }

  it('a Sunday-first week in India at the same instant', () => {
    process.env.TZ = 'Asia/Kolkata'
    const S = { ...trainingProfile(CASES[0].now), weekStart: 0 }
    expect(weekStartFor(S, 'this', { now: CASES[0].now })).toBe('2026-11-22')
    expect(weekContext(S, { now: CASES[0].now }).week).toEqual({ start: '2026-11-22', end: '2026-11-28', days_so_far: 7 })
  })
})
