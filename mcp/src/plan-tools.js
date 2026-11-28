/* Planning a day in the chat: get_training_context hands over what an answer to "plan today's
   workout", "what's next?" or "make today lighter" needs, small enough to ask for every day:
   today and its plan, this week day by day, last week in short, how rested each muscle group is,
   the targets, the body in one line, the time there is and the user's own exercises with how they
   went last time. The rules are frontend/src/lib/training-context.js. It only reads. */
import { z } from 'zod'
import { getState } from './state.js'
import { trainingContext, MINUTES_DEFAULT, MINUTES_RANGE } from '../../frontend/src/lib/training-context.js'

export const getTrainingContext = {
  name: 'get_training_context',
  description: [
    'What you need to plan the user\'s training today, in one small read: call it for "plan today\'s workout", "what should I train?", "what\'s next?" or "make today lighter".',
    'It has today and what the week plan has for it, this week day by day with top sets, last week per muscle group, when each group was last trained and how rested it is, the body targets, the body in one line,',
    'the time budget (the whole visit, strength and cardio together; `cardio_per_session_min` is how much of a session has been cardio of late), and per muscle group the exercises this person actually does with how they went last time: build the plan from those, with their numbers.',
    'Answer in the chat; nothing is saved. search_exercises and get_routine give more about an exercise or a routine; get_current_session shows a workout already running in the app.',
    'Start a session (start_session) or log sets (log_sets) only when the user asks you to.',
  ].join(' '),
  schema: {
    minutes: z.number().int().min(MINUTES_RANGE[0]).max(MINUTES_RANGE[1]).optional().describe(`How long the user has today for the whole visit, strength and cardio together, in minutes; ${MINUTES_DEFAULT} when they do not say.`),
  },
  handler: ({ minutes = MINUTES_DEFAULT } = {}) => {
    const S = getState()
    if (!S) return { error: 'no synced state yet: sign in at least once from a device so the openGym api can save a state file for this profile' }
    return trainingContext(S, { minutes })
  },
}

export const PLAN_TOOLS = [getTrainingContext]
