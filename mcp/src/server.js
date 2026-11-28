/* The tools as one MCP server, for either transport: stdio (index.js) and Streamable HTTP
   (http.js). With a scoped token's `scopes`, only the tools it can use are listed: a token that
   may only see workouts gets no plan tools and no write tools. The api checks every read and
   write again on its side (api/tokens.js); this list is so a client does not offer what would
   only be refused. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS } from './tools.js'
import { WRITE_TOOLS } from './write-tools.js'
import { ROUTINE_TOOLS } from './routine-tools.js'
import { LIVE_TOOLS } from './live.js'
import { BODY_TOOLS } from './body-tools.js'
import { INBODY_TOOLS } from './inbody-tools.js'
import { GOAL_TOOLS } from './goal-tools.js'
import { REVIEW_TOOLS } from './review-tools.js'
import { PLAN_TOOLS } from './plan-tools.js'
import { SWEEP_TOOLS } from './sweep-tools.js'
import { PROMPTS } from './prompts.js'

export const VERSION = '0.6.0'
export const ALL_TOOLS = [...TOOLS, ...LIVE_TOOLS, ...WRITE_TOOLS, ...ROUTINE_TOOLS, ...BODY_TOOLS, ...INBODY_TOOLS, ...GOAL_TOOLS, ...REVIEW_TOOLS, ...PLAN_TOOLS, ...SWEEP_TOOLS]

// What each tool needs of a scoped token: [category, level] (api/tokens.js TOKEN_CATEGORIES).
export const TOOL_NEEDS = {
  list_routines: ['plans', 'view'], get_routine: ['plans', 'view'], preview_session: ['plans', 'view'],
  get_week_plan: ['plans', 'view'], get_programme: ['plans', 'view'],
  list_workouts: ['workouts', 'view'], get_workout: ['workouts', 'view'], estimate_1rm: ['workouts', 'view'],
  muscle_balance: ['workouts', 'view'], get_bodyweight: ['bodyweight', 'view'],
  // The library is not the user's data: any token that may see workouts or plans gets it.
  search_exercises: [['workouts', 'view'], ['plans', 'view']],
  log_workout: ['workouts', 'apply'],
  // The running workout (live.js): reading it is reaching into the session on the phone, which
  // the api gives only to a token that may change workouts.
  get_current_session: ['workouts', 'apply'], log_sets: ['workouts', 'apply'],
  start_session: ['workouts', 'apply'], finish_session: ['workouts', 'apply'],
  undo_last_set: ['workouts', 'apply'], swap_exercise: ['workouts', 'apply'],
  create_routine: ['plans', 'apply'], update_routine: ['plans', 'apply'], delete_routine: ['plans', 'apply'],
  // A weigh-in or a measurement: either is enough to be offered the tool, each part is checked.
  log_body: [['bodyweight', 'apply'], ['measurements', 'apply']],
  get_body_measurements: ['measurements', 'view'],
  import_inbody_csv: [['bodyweight', 'apply'], ['measurements', 'apply']],
  get_body_composition: ['measurements', 'view'],
  // Body targets are kept with either body category (api/tokens.js); a weight goal needs Body
  // weight, the others Body measurements, which set_goal and clear_goal check part by part.
  set_goal: [['bodyweight', 'apply'], ['measurements', 'apply']], clear_goal: [['bodyweight', 'apply'], ['measurements', 'apply']],
  get_goals: [['bodyweight', 'view'], ['measurements', 'view']],
  get_week_context: ['workouts', 'view'], get_weekly_review: ['workouts', 'view'], save_weekly_review: ['workouts', 'apply'],
  get_training_context: ['workouts', 'view'], after_workout_sweep: ['workouts', 'view'],
}
const RANK = { off: 0, view: 1, apply: 2 }
const WRITES = new Set(['log_workout', 'create_routine', 'update_routine', 'delete_routine', 'log_sets', 'start_session', 'finish_session', 'undo_last_set', 'swap_exercise', 'log_body', 'import_inbody_csv', 'set_goal', 'clear_goal', 'save_weekly_review'])
// The same call again changes nothing: a workout by its description, a check-in by its day.
const IDEMPOTENT = new Set(['log_workout', 'log_body', 'import_inbody_csv', 'start_session', 'finish_session', 'swap_exercise', 'set_goal', 'clear_goal', 'save_weekly_review'])

/** Whether a token holding `scopes` can use tool `name`. No scopes (the data folder, a paired
 *  session): every tool. A tool not in TOOL_NEEDS is never offered to a scoped token. */
export function toolAllowed(name, scopes) {
  if (!scopes) return true
  const need = TOOL_NEEDS[name]
  if (!need) return false
  const alternatives = Array.isArray(need[0]) ? need : [need]
  return alternatives.some(([cat, lv]) => (RANK[scopes[cat]] || 0) >= RANK[lv])
}

/* What the assistant reads once when it connects (MCP `instructions`): how the tools fit together,
   so Claude, ChatGPT or Gemini plan with the library's ids and ask before they write. */
export const INSTRUCTIONS = [
  'openGym is the user\'s own gym tracker: their routines, weekly plan, logged workouts and body weight.',
  'Read before you advise: list_routines and get_week_plan for the plan, list_workouts and estimate_1rm for how training went, muscle_balance for what is under- or over-trained.',
  'To build or change a plan, find each exercise with search_exercises and pass its id, then call create_routine or update_routine with dry_run: true, show the user the preview and save only after they agree.',
  'What the user is doing in the gym right now goes into the workout running in their app: log_sets (get_current_session shows it, start_session and finish_session begin and end it). It is on their screen as if they had tapped it. log_workout is only for a session that is already over and was not tracked in the app (dry_run first if you had to guess anything).',
  'Both take per-side sets (left and right) and supersets (one label on the exercises done in turns).',
  'In the running workout, undo_last_set un-ticks the last set ("undo that") and swap_exercise swaps an exercise for a library one, its done sets kept.',
  'Body data, also read off a scale or InBody report the user shares, goes in with log_body: the weigh-in, body fat, and the report\'s other numbers as named fields. Show what you read before saving.',
  'The CSV file the InBody app exports goes in whole with import_inbody_csv (its text as it is, never retyped): every row becomes a scan on the app\'s Body composition screen. get_body_composition reads the scans back with what changed.',
  'Body targets (a weight, body fat, muscle or fat mass to reach, by a date or not) are set_goal when the user says one, get_goals measures them against the latest weigh-in and scan, clear_goal takes one away.',
  'For "plan today\'s workout", "what\'s next?" or "make today lighter", read get_training_context and answer in the chat from it; nothing is saved unless the user asks.',
  'The weekly review: get_week_context, then a review from those numbers and the targets only, saved with save_weekly_review (the same week again replaces it); get_weekly_review reads it back.',
  'When a workout is over (finish_session succeeded, or the user says it is done), call after_workout_sweep once, save a refreshed weekly review from it, and tell the user in a few lines what today did. Its body figures between scans are estimates: say so, give the range, and never log them.',
  'Weights are in the profile\'s unit (kg or lb) unless you say otherwise. Deleting needs the user\'s explicit yes.',
  'A tool that is missing was not granted: the user picks what you may see and change when they connect openGym.',
].join(' ')

/** A McpServer with the tools `scopes` allow. `around(fn)` runs each call (the HTTP server puts
 *  the request's profile around it). */
export function buildServer({ scopes = null, around = fn => fn() } = {}) {
  // `name` is the id clients key tools by (mcp__opengym__…); `title` is what a client shows.
  const server = new McpServer({ name: 'opengym', title: 'openGym', version: VERSION, websiteUrl: 'https://opengym.ch' }, { instructions: INSTRUCTIONS })
  for (const t of ALL_TOOLS) {
    if (!toolAllowed(t.name, scopes)) continue
    const annotations = WRITES.has(t.name)
      ? { readOnlyHint: false, destructiveHint: t.name === 'delete_routine', idempotentHint: IDEMPOTENT.has(t.name), openWorldHint: false }
      : { readOnlyHint: true, openWorldHint: false }
    server.tool(t.name, t.description, t.schema, annotations, async params => {
      try {
        const result = await around(() => t.handler(params || {}))
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: `${err.code || 'ERROR'}: ${err.message}` }] }
      }
    })
  }
  // The prompts a client offers as ready-made requests (prompts.js), each only when its tools are.
  for (const p of PROMPTS) {
    if (!p.tools.every(n => toolAllowed(n, scopes))) continue
    server.registerPrompt(p.name, { title: p.title, description: p.description, ...(p.args ? { argsSchema: p.args } : {}) }, args => ({
      description: p.description,
      messages: [{ role: 'user', content: { type: 'text', text: p.text(args || {}) } }],
    }))
  }
  return server
}
