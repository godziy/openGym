/* Body targets: set_goal, get_goals and clear_goal. A goal is a body weight, a body fat percentage,
   a skeletal muscle mass or a body fat mass to reach, by a date or not, read back measured against
   the weigh-ins and the InBody scans in the profile. The rules are frontend/src/lib/body-goals.js;
   the weight goal is the same number as the goal line on the app's Body weight chart (targetW).
   The save goes through the openGym api (profile-write.js), with a paired session or a scoped
   token: a weight goal needs Body weight at "Change directly", the others Body measurements. */
import { z } from 'zod'
import { isoDate } from './tools.js'
import { getState } from './state.js'
import { writeProfile } from './profile-write.js'
import { setGoal, clearGoal, goalStatus, goalEstimate, GOAL_NOTE_MAX, GOAL_NAMES } from '../../frontend/src/lib/body-goals.js'
import { estimateBody } from '../../frontend/src/lib/body-estimate.js'

// The names a caller uses, and the profile's keys.
export const METRIC_NAMES = Object.fromEntries(Object.entries(GOAL_NAMES).map(([k, n]) => [n, k]))
const NAME_OF = GOAL_NAMES
const METRIC = z.enum(Object.keys(METRIC_NAMES))
const needsOf = key => [key === 'weight' ? 'bodyweight' : 'measurements']
const NO_STATE = { error: 'no synced state yet: sign in at least once from a device so the openGym api can save a state file for this profile' }

/** What the tools say about every estimate they answer with. */
export const ESTIMATE_NOTE = 'estimate_today is worked out from the latest scan, the training logged since and the latest weigh-in: an estimate, not a measurement. Say it is one, with its give-or-take, and never log it with log_body or any other tool.'

/** A goal's status (goalStatus) as the tools answer it; with `est` (estimateBody), today's
 *  estimate beside a reading older than today. */
export function goalView(g, est = null) {
  const e = goalEstimate(g, est)
  return {
    metric: NAME_OF[g.metric], name: g.label, target: g.target, unit: g.unit,
    ...(g.by ? { by: g.by } : {}), ...(g.note ? { note: g.note } : {}), ...(g.set ? { set_on: g.set } : {}),
    ...(g.fromApp ? { set_in_app: 'the goal line on the Body weight chart, set in the app: no start or deadline on record' } : {}),
    ...(g.base ? { start: g.base } : {}),
    now: g.current ? { value: g.current.value, date: g.current.date, from: g.current.source, days_old: g.current.ageDays } : null,
    ...(g.toGo != null ? { to_go: g.toGo } : {}),
    ...(g.progressPct != null ? { done_pct: g.progressPct } : {}),
    ...(g.daysLeft != null ? { days_left: g.daysLeft } : {}),
    ...(g.neededPerWeek != null ? { need_per_week: g.neededPerWeek } : {}),
    ...(g.actualPerWeek != null ? { pace_per_week: g.actualPerWeek } : {}),
    verdict: g.verdict,
    ...(g.stale ? { stale: g.stale } : {}),
    ...(e ? { estimate_today: { ...e, kind: 'estimate' } } : {}),
  }
}
const viewOf = (S, key, now) => {
  const g = goalStatus(S, { now }).find(x => x.metric === key)
  return g ? goalView(g, estimateBody(S, { now })) : null
}

export const setGoalTool = {
  name: 'set_goal',
  description: [
    'Set one of the user\'s body targets in openGym: a body weight, a body fat percentage, a skeletal muscle mass or a body fat mass to reach, with an optional deadline and a short note.',
    'Use it when the user says what they want to reach ("get to 78 kg by March", "15 % body fat"). Say back what you understood and set it once they agree.',
    'The weight goal is the goal line on the app\'s Body weight chart, in the profile\'s unit. Body fat percent, muscle and fat mass are measured against the latest InBody scan.',
    'Where the user stands today is recorded as the start, so progress can be measured. Setting the same target again changes only its deadline and note and keeps the start; a new target starts again from today.',
    'The answer is the goal measured as of today (get_goals reads them all).',
  ].join(' '),
  schema: {
    metric: METRIC.describe('weight, body_fat_percent, skeletal_muscle_mass or body_fat_mass.'),
    target: z.number().positive().max(1000).describe('The value to reach, in `unit`.'),
    unit: z.enum(['kg', 'lb', '%']).optional().describe('kg or lb for weight and the masses (the profile\'s unit for weight, kg for the masses, when left out); % for body fat.'),
    by: isoDate().optional().describe('The deadline, YYYY-MM-DD, after today. Leave out for no deadline.'),
    note: z.string().max(GOAL_NOTE_MAX * 2).optional().describe(`One line on the goal, ${GOAL_NOTE_MAX} characters at most ("for the summer", "lean bulk").`),
  },
  handler: async (params, { env, fetchImpl } = {}) => {
    const key = METRIC_NAMES[params.metric]
    const now = Date.now()
    return writeProfile('set_goal', {
      env, fetchImpl, now, needs: needsOf(key),
      change: S => {
        const r = setGoal(S, { metric: key, target: params.target, unit: params.unit, by: params.by, note: params.note }, { now })
        if (r.problems) return { result: { saved: false, problems: r.problems, next: 'Nothing was saved. Fix these (ask the user when a number, a unit or a date is unclear) and call again.' } }
        return { save: { saved: true, goal: viewOf(S, key, now) }, log: `${params.metric} ${params.target}` }
      },
    })
  },
}

export const clearGoalTool = {
  name: 'clear_goal',
  description: 'Take away one of the user\'s body targets (set_goal), only when they ask for it. Clearing the weight goal also takes the goal line off the app\'s Body weight chart.',
  schema: { metric: METRIC.describe('weight, body_fat_percent, skeletal_muscle_mass or body_fat_mass.') },
  handler: async (params, { env, fetchImpl } = {}) => {
    const key = METRIC_NAMES[params.metric]
    const now = Date.now()
    return writeProfile('clear_goal', {
      env, fetchImpl, now, needs: needsOf(key),
      change: S => clearGoal(S, key, { now })
        ? { save: { cleared: true, metric: params.metric }, log: params.metric }
        : { result: { cleared: false, metric: params.metric, note: 'There is no such goal to clear.' } },
    })
  },
}

export const getGoalsTool = {
  name: 'get_goals',
  description: [
    'The user\'s body targets (set_goal) measured as of today: for each, the target and its deadline, where they started, the latest reading (weight from the weigh-ins, body fat, muscle and fat mass from the latest InBody scan) with its date,',
    'how much is left, how far along they are, the change a week the deadline needs and the change a week the readings show, and a verdict: reached, ahead, on track, behind, no deadline, or no data.',
    '`stale` says when the latest scan or weigh-in is old: say so ("your last scan was 40 days ago") rather than talking about it as today\'s body.',
    'Beside an old reading, `estimate_today` is an estimate for today with its give-or-take (`range`) and the scan it starts from: report it as an estimate, never as a measurement, and never log it.',
  ].join(' '),
  schema: {},
  handler: () => {
    const S = getState()
    if (!S) return NO_STATE
    const est = estimateBody(S)
    const goals = goalStatus(S).map(g => goalView(g, est))
    return {
      unit: S.unit === 'lb' ? 'lb' : 'kg', count: goals.length, goals,
      ...(goals.some(g => g.estimate_today) ? { about_estimates: ESTIMATE_NOTE } : {}),
      ...(goals.length ? {} : { note: 'No goals yet. set_goal sets one when the user says what they want to reach.' }),
    }
  },
}

export const GOAL_TOOLS = [setGoalTool, getGoalsTool, clearGoalTool]
