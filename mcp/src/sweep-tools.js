/* After the workout: after_workout_sweep hands over, in one read, what an assistant needs once a
   session is over: today's session, today's estimate of body composition with its range and how
   it was worked out (frontend/src/lib/body-estimate.js), the targets measured and estimated with
   the gap to their path, the week so far exactly as get_week_context gives it, and whether the
   week has a review yet. It only reads, and the estimate is never written anywhere. */
import { getState } from './state.js'
import { goalView, ESTIMATE_NOTE } from './goal-tools.js'
import { goalStatus, goalEstimate, daysBetween } from '../../frontend/src/lib/body-goals.js'
import { estimateBody } from '../../frontend/src/lib/body-estimate.js'
import { weekContext, reviewOf } from '../../frontend/src/lib/week-review.js'
import { topSetText } from '../../frontend/src/lib/training-context.js'
import { groupsTrained, cardioMinutes, workingSets, isCardioEntry, exerciseName } from '../../frontend/src/lib/group-sets.js'
import { workoutDuration, sessionVolume } from '../../frontend/src/lib/history.js'

const isoOf = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const r1 = x => Math.round(x * 10) / 10

/**
 * Where a goal with a deadline should be today, on a straight line from its start (the value it
 * was set at, on the day it was set) to its target on its deadline, and how far the measured value
 * and today's estimate are from it (signed: above the path is positive). Null without a deadline.
 */
export function pathOf(g, est, today) {
  if (!g.by || !g.set || !g.base || g.set >= g.by) return null
  const share = Math.min(1, Math.max(0, daysBetween(g.set, today) / daysBetween(g.set, g.by)))
  const value = r1(g.base.value + (g.target - g.base.value) * share)
  const e = goalEstimate(g, est)
  return {
    today: value,
    ...(g.current ? { gap_measured: r1(g.current.value - value) } : {}),
    ...(e ? { gap_estimated: r1(e.value - value) } : {}),
  }
}

// Today's sessions, in short: what they were and what they did.
function todaysSessions(S, today) {
  return (Array.isArray(S.workouts) ? S.workouts : []).filter(w => w?.d === today).map(w => ({
    name: w.name || 'Workout',
    min: Math.round(workoutDuration(w) / 60000),
    working_sets: (w.entries || []).filter(e => !isCardioEntry(e, S)).reduce((n, e) => n + workingSets(e).length, 0),
    cardio_min: cardioMinutes(w, S),
    volume: Math.round(sessionVolume(w, S)),
    groups: groupsTrained(w, S),
    top_sets: (w.entries || []).filter(e => !isCardioEntry(e, S)).map(e => { const t = topSetText(e, S); return t ? `${exerciseName(e.id, S, e)}: ${t}` : null }).filter(Boolean).slice(0, 8),
    ...((w.prs || []).length ? { records: [...new Set(w.prs)].map(id => exerciseName(id, S)) } : {}),
  }))
}

export const afterWorkoutSweep = {
  name: 'after_workout_sweep',
  description: [
    'Everything to read once a workout is over, in one call: today\'s session, today\'s estimate of body weight, body fat, muscle and fat mass between scans (with its give-or-take and how it was worked out), the targets with the gap to where they should be today, this week as get_week_context gives it, and whether this week has a review yet.',
    'The routine: after finish_session succeeds, or when the user says the workout is done, call this once; save a refreshed weekly review with save_weekly_review from these facts only; then tell the user in a few lines what today did: the session, the estimate against the target, and what is next.',
    'The estimates are estimates, not measurements: say so each time, with the give-or-take, and never log them with log_body or any other tool. A new scan corrects them.',
  ].join(' '),
  schema: {},
  handler: () => {
    const S = getState()
    if (!S) return { error: 'no synced state yet: sign in at least once from a device so the openGym api can save a state file for this profile' }
    const now = Date.now()
    const today = isoOf(new Date(now))
    const est = estimateBody(S, { now })
    const week = weekContext(S, { now, week: 'this' })
    const goals = goalStatus(S, { now }).map(g => {
      const p = pathOf(g, est, today)
      return { ...goalView(g, est), ...(p ? { path: p } : {}) }
    })
    const sessions = todaysSessions(S, today)
    return {
      date: today,
      today: sessions.length ? sessions : 'No session is in the history for today yet: a workout just finished in the app reaches it once the app has synced, usually within half a minute.',
      estimate: est ? {
        about: ESTIMATE_NOTE.replace('estimate_today is', 'This is'),
        from_scan: est.anchor, days_since_scan: est.days, unit: 'kg and %', today: est.today, working: est.working,
        today_session: est.today_session, trust: est.trust,
      } : { about: 'No estimate: it needs an InBody scan with weight and fat mass to start from (import_inbody_csv).' },
      goals,
      week,
      review_saved_this_week: !!reviewOf(S, week.week.start),
      next: 'Save a refreshed weekly review with save_weekly_review from these facts, then tell the user in a few lines what today did. Never log an estimate.',
    }
  },
}

export const SWEEP_TOOLS = [afterWorkoutSweep]
