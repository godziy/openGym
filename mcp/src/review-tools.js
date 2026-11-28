/* The weekly review: get_week_context hands over the facts of one training week against the week
   before, save_weekly_review files the review written from them in the app (one per week), and
   get_weekly_review reads one back. The rules are frontend/src/lib/week-review.js. Saving goes
   through the openGym api (profile-write.js) and needs Workouts at "Change directly"; reading,
   Workouts at "See". */
import { z } from 'zod'
import { isoDate } from './tools.js'
import { getState } from './state.js'
import { writeProfile } from './profile-write.js'
import { weekContext, weekStartFor, saveReview, reviewOf, reviewsOf, REVIEW_LIMITS } from '../../frontend/src/lib/week-review.js'

const NO_STATE = { error: 'no synced state yet: sign in at least once from a device so the openGym api can save a state file for this profile' }
const WEEK = z.union([z.enum(['this', 'last']), isoDate()])
const fail = (code, message) => Object.assign(new Error(message), { code })
const L = REVIEW_LIMITS

// A stored review as the tools answer it: when it was written as an ISO time.
const reviewView = r => (r ? { week: r.week, written: new Date(r.at).toISOString(), by: r.by, headline: r.headline, changed: r.changed, next: r.next, ...(r.goals ? { goals: r.goals } : {}) } : null)

export const getWeekContext = {
  name: 'get_week_context',
  description: [
    'The facts of one training week against the week before, small and complete, for writing the user\'s weekly review: sessions (which days, time, volume), working sets per muscle group this week and last,',
    'records, cardio minutes, the average weigh-in this week and last, the plan against what was done, the body targets with their verdicts, and the latest InBody scan in one line.',
    'The weekly review goes like this: call this, write the review from these numbers and the user\'s targets only (nothing you cannot point to here), and save it with save_weekly_review.',
    'When the user asks to analyse or refresh a week, call this again and save the new review over that week\'s.',
    '`saved_review` says that week already has one.',
  ].join(' '),
  schema: { week: WEEK.optional().describe("'this' (the default: the week so far), 'last', or any date YYYY-MM-DD in the week. The week starts on the profile's first weekday.") },
  handler: ({ week = 'this' } = {}) => {
    const S = getState()
    if (!S) return NO_STATE
    const c = weekContext(S, { week })
    if (!c) throw fail('EINVAL', `${week} is not a week that has begun: use 'this', 'last' or a date up to today`)
    return c
  },
}

export const saveWeeklyReview = {
  name: 'save_weekly_review',
  description: [
    'File the weekly review you wrote in the user\'s openGym app, where they read it. Write it from get_week_context and the user\'s targets (get_goals) only, in plain words, no markdown:',
    `a headline (one sentence, ${L.headline} characters at most), \`changed\`: up to ${L.lines} short lines on what changed this week, \`next\`: up to ${L.lines} short lines on what to do next week,`,
    `and \`goals\` if they have targets: up to ${L.goals} one-line statuses ("Weight: 2.1 kg to go, on track for March").`,
    'One review per week: saving a week again replaces its review, which is how "analyse it again" or "refresh the review" is done.',
  ].join(' '),
  schema: {
    week: WEEK.optional().describe("The week the review is of: 'this' (the default), 'last' or a date in it."),
    headline: z.string().min(1).max(L.headline * 2).describe(`One sentence on the week, ${L.headline} characters at most.`),
    changed: z.array(z.string().max(L.line * 2)).min(1).max(L.lines * 2).describe(`What changed this week, ${L.lines} lines at most, ${L.line} characters each.`),
    next: z.array(z.string().max(L.line * 2)).min(1).max(L.lines * 2).describe(`What to do next week, ${L.lines} lines at most.`),
    goals: z.array(z.string().max(L.line * 2)).max(L.goals * 2).optional().describe(`One line per target, ${L.goals} at most.`),
  },
  handler: async (params, { env, fetchImpl } = {}) => {
    const now = Date.now()
    return writeProfile('save_weekly_review', {
      env, fetchImpl, now, needs: ['workouts'],
      change: S => {
        const r = saveReview(S, params.week || 'this', { headline: params.headline, changed: params.changed, next: params.next, goals: params.goals }, { now, by: 'claude' })
        if (r.problems) return { result: { saved: false, problems: r.problems, next: 'Nothing was saved. Shorten or fix these and call again.' } }
        return { save: { saved: true, replaced: r.replaced, review: reviewView(r.review) }, log: `week of ${r.week}` }
      },
    })
  },
}

export const getWeeklyReview = {
  name: 'get_weekly_review',
  description: 'A weekly review saved in the app (save_weekly_review): the latest, or the one of a given week, with the weeks that have one. To refresh it, read get_week_context again and save over it.',
  schema: { week: WEEK.optional().describe("'this', 'last' or a date in the week; leave out for the latest review.") },
  handler: ({ week } = {}) => {
    const S = getState()
    if (!S) return NO_STATE
    const all = reviewsOf(S)
    const weeks = all.map(r => r.week)
    if (week == null) return all.length ? { review: reviewView(all[0]), weeks } : { review: null, weeks, note: 'No weekly review saved yet: get_week_context, then save_weekly_review.' }
    const start = weekStartFor(S, week)
    if (!start) throw fail('EINVAL', `${week} is not a week that has begun: use 'this', 'last' or a date up to today`)
    const r = reviewOf(S, start)
    return r ? { review: reviewView(r), weeks } : { review: null, week: start, weeks, note: 'That week has no review.' }
  },
}

export const REVIEW_TOOLS = [getWeekContext, saveWeeklyReview, getWeeklyReview]
