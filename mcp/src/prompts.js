/* The prompts the server offers (MCP prompts/list): ready-made requests a client can show as a
   button or a slash command, each a short instruction naming the tools to call. A prompt is
   offered only when the token may use every tool in its `tools` (server.js). */
import { z } from 'zod'
import { MINUTES_RANGE } from '../../frontend/src/lib/training-context.js'

// A prompt's arguments arrive as text: the minutes the user typed, if they are a number in range.
const minutesOf = v => {
  const n = Math.round(Number(String(v ?? '').trim()))
  return Number.isFinite(n) && n >= MINUTES_RANGE[0] && n <= MINUTES_RANGE[1] ? n : null
}

export const PROMPTS = [
  {
    name: 'plan_today', title: 'Plan today\'s workout',
    description: 'A session for today from your own exercises and numbers, fitted to the time you have.',
    args: { minutes: z.string().optional().describe(`How long you have, in minutes (${MINUTES_RANGE[0]} to ${MINUTES_RANGE[1]}); two hours when left out.`) },
    tools: ['get_training_context'],
    text: ({ minutes }) => {
      const m = minutesOf(minutes)
      return [
        `Plan my workout for today${m ? `: I have ${m} minutes` : ''}.`,
        `Call get_training_context${m ? ` with minutes: ${m}` : ''} first. Build the session from the exercises I actually do and my last numbers, around what the week plan has for today, what is rested and what is not, and my targets, and fit it to the time: it is the whole visit, strength and cardio together, split the way my recent sessions are.`,
        'Answer in the chat: the exercises in order with sets, reps and weights, then the cardio. Do not start a session or log anything unless I ask.',
      ].join(' ')
    },
  },
  {
    name: 'whats_next', title: 'What\'s next?',
    description: 'What to do next: the next exercise in a running workout, or the next session.',
    tools: ['get_training_context'],
    text: () => 'What should I do next? Call get_training_context, and get_current_session if you have it to see whether a workout is running. If one is, tell me the next exercise and its sets from my numbers; if not, tell me what my next session should be. A few lines in the chat, nothing saved.',
  },
  {
    name: 'make_today_lighter', title: 'Make today lighter',
    description: 'A lighter version of today\'s session, sparing what is still tired.',
    tools: ['get_training_context'],
    text: () => 'Make today\'s session lighter. Call get_training_context, take what the plan has for today (or the session you would plan), and give me a lighter version: fewer sets or less weight, the muscle groups that are still recovering spared, the cardio kept easy. Answer in the chat; nothing is saved unless I ask.',
  },
  {
    name: 'workout_done', title: 'I am done with my workout',
    description: 'Finish the running workout, then a refreshed weekly review and a short summary of what today did.',
    tools: ['after_workout_sweep', 'save_weekly_review'],
    text: () => 'I am done with my workout. If a workout is running in the app and you have finish_session, finish it (confirm: true). Then call after_workout_sweep once, save a refreshed weekly review with save_weekly_review from those facts only, and tell me in a few lines what today did: the session, my estimate against my target (say it is an estimate, with its give-or-take; never log it), and what is next.',
  },
  {
    name: 'weekly_review', title: 'Weekly review',
    description: 'A review of this week against last week and your targets, saved in the app.',
    tools: ['get_week_context', 'save_weekly_review'],
    text: () => 'Write my weekly review. Call get_week_context for this week, write the review from those numbers and my targets only, save it with save_weekly_review, and show me what you saved. If this week already has one, write it again and save over it.',
  },
]
