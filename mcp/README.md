# openGym MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) bridge that lets an external LLM
application (Claude Desktop, Cursor, Cline, Continue, etc.) read your openGym profile —
routines, workouts, body-weight log, estimated 1RMs, and muscle balance — directly from your
self-hosted `./data` directory, and log a workout you describe to it.

It runs locally as a stdio process spawned by the LLM client and adds no new container (an
optional container serves the same tools over HTTPS: [docs/MCP_REMOTE.md](../docs/MCP_REMOTE.md)). The
read tools need no authentication: they read the same `state-<uid>.json` files the openGym api
already writes, and the LLM never sees passkeys, VAPID keys, or session secrets. The one write
tool, `log_workout`, is off until you pair it with your server (see
[Logging workouts](#logging-workouts)).

The numbers it answers with are computed by the **same pure functions the React UI uses**
(`frontend/src/lib/*.js`) — `estimate1RM`, `loadOfWorkouts`, `effectiveRoutine`, etc. — so a
"what's my bench 1RM?" answer matches the Stats screen exactly.

> Phase 1 of a multi-phase plan, plus the first write tool. See **Roadmap** below.

## Quick start

### 1. Install

```bash
cd mcp
npm install
```

### 2. Point it at your data

The MCP server reads the same `./data` directory `docker compose up` creates. Pick the profile
to answer for — its user id is in `./data/db.json` under `users[].id`:

```bash
# single-user instance (the common self-hosted case) — auto-detected:
node src/index.js

# multi-user instance, or just to be explicit:
OPENGYM_UID=<your-uid> OPENGYM_DATA=/path/to/openGym/data node src/index.js
```

### 3. Register with your LLM client

Add the server to your LLM client's MCP config. For Claude Desktop, edit
`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```jsonc
{
  "mcpServers": {
    "opengym": {
      "command": "node",
      "args": ["/absolute/path/to/openGym/mcp/src/index.js"],
      "env": {
        "OPENGYM_DATA": "/absolute/path/to/openGym/data",
        "OPENGYM_UID": "<your-uid>"   // optional — auto-detected if you have one profile
      }
    }
  }
}
```

For Cursor and other MCP-compatible clients, see the client's MCP docs — the same `command` +
`args` + `env` shape is what every stdio MCP server expects.

Restart the client; you should see the openGym tools appear with "serving profile \<name\>" on
the server's stderr.

## Tools

Nineteen read-only tools, and fourteen that write:

| Tool | What it answers |
|---|---|
| `list_routines` | What routines are saved in my profile? (names + exercise counts) |
| `get_routine` | What does the Push Day routine prescribe? (sets/reps/weight and rest per exercise) |
| `preview_session` | What will the app actually put on screen when I start this routine — after the progression policy and my history have overridden the plan? |
| `get_week_plan` | What's planned when: the next seven days with their routines and how each was decided (coach week, a pinned session, an override, the weekday plan), the current coach week when one is running, and the weekday table. |
| `list_workouts` | Recent sessions — newest first, with dates, sets done/planned, volume, duration, PRs. |
| `get_workout` | Full set-by-set breakdown of one session, by `workout_id` or by date. On a day with two sessions the date alone returns both ids to pick from rather than guessing at one. `form_videos` says how many sets were filmed; the videos themselves never leave the app. A set with a note of its own (set menu → Note) carries it as `sets[].note`. |
| `get_bodyweight` | Weigh-ins, one value per day (the profile's "Daily weigh-in value": morning, average or last), each day's readings with their times, the latest weight, the goal line, and deltas vs goal. |
| `estimate_1rm` | All-time best 1RM for an exercise + the trend, or a PR table across all exercises. |
| `muscle_balance` | Which muscles I've trained this week/month/all-time, ranked + which I've neglected. |
| `get_programme` | My programmes (routines as a block of weeks with %1RM / RPE targets), and which week of the running one I'm in. |
| `search_exercises` | Which exercise ids match "romanian deadlift" or "rear delt, dumbbell"? The library (built in plus your own) with body part, target and equipment, so a routine the assistant writes uses the exact exercise. |
| `get_body_measurements` | The body measurements log: girths, body fat, blood pressure and your own fields (muscle mass, visceral fat), with the list of fields the profile has. |
| `get_body_composition` | The scans of an InBody device, newest first: every value it measured, the change of each since the scan before, how weight, muscle and fat moved, and left against right. |
| `get_current_session` | The workout running in the app right now: its exercises, each set planned or done, supersets, and whether the app is open. [The running workout](#the-running-workout). |
| `log_sets` | *Writes.* "Did 8 at 60 on bench" → ticked in the workout on your screen, as if you had tapped it: the next open set, a new set, or the exercise added. Per-side sets and supersets too. |
| `start_session` | *Writes.* Starts today's planned session, a routine by name, or a freestyle session in the app. |
| `finish_session` | *Writes.* Finishes and saves the running workout, as the Finish button does. Only with `confirm: true`. |
| `undo_last_set` | *Writes.* "Undo that" → the set done last (or the last one of an exercise) un-ticked in the running workout, as un-ticking it in the app does: the row stays, open, with its numbers. The same call twice un-ticks one set. |
| `swap_exercise` | *Writes.* "Swap bench for dumbbell press" → as the app's Coach swaps: done sets stay with the old exercise, its open sets move to the new one, at the weight you last used on it. |
| `log_workout` | *Writes.* "I did dumbbell curls, 12 kg, 12/12/10" → a logged session in your history, on every device. Cardio too: "20 min treadmill at 3.5 mph, incline 7". Per-side sets (`left`, `right`) and supersets (one `superset` label on the exercises done in turns). For a session that is over and was not tracked in the app. Needs pairing or a token: [Logging workouts](#logging-workouts). |
| `log_body` | *Writes.* A weigh-in, body measurements, and the numbers of a body-composition report (an InBody sheet, a smart scale): body fat is the built-in field, muscle mass, visceral fat and the rest become fields of your own. [Body data](#body-data). |
| `import_inbody_csv` | *Writes.* The CSV the InBody app exports, whole: every row becomes a scan on the app's Body composition screen and its weight a weigh-in. A file sent again only adds its new rows. [Body composition](#body-composition) |
| `get_goals` | My body targets measured as of today: where I started, the latest weigh-in or scan, what is left, the pace the deadline needs against the pace I have, and a verdict (reached, ahead, on track, behind, no deadline, no data). [Body targets](#body-targets) |
| `set_goal` | *Writes.* "Get me to 78 kg by March", "15 % body fat": a weight, body fat percent, skeletal muscle mass or body fat mass to reach, with a deadline and a note. The weight goal is the goal line on the Body weight chart. |
| `clear_goal` | *Writes.* Takes one target away (the weight goal's line with it). |
| `get_week_context` | The facts of one week against the week before, under 3 KB: sessions, sets per muscle group, records, cardio, the weigh-ins' mean, the plan against what was done, the targets, the latest scan in one line. [Weekly review](#weekly-review) |
| `save_weekly_review` | *Writes.* The review written from that, filed in the app: a headline, what changed, what to do next week, the targets. One per week; saving the week again replaces it. |
| `get_weekly_review` | The latest saved review, or one week's, with the weeks that have one. |
| `get_training_context` | For "plan today's workout", "what's next?", "make today lighter": today and its plan, this week day by day, last week per group, how rested each group is, the targets, the body in a line, the time there is, and my own exercises per group with how they went last time, about 4 KB. [Planning today](#planning-today) |
| `after_workout_sweep` | Once a workout is over: today's session, today's estimate of weight, body fat, muscle and fat mass between scans with its give-or-take and how it was worked out, the targets with the gap to their path, the week as `get_week_context` gives it, and whether the week has a review. Reads only. [Estimates between scans](#estimates-between-scans) |
| `create_routine` | *Writes.* "Squat 5 × 5 at 100 kg, plank 3 × 60 s, Tuesdays and Fridays" → a routine in your plan. |
| `update_routine` | *Writes.* Rename, replace or append exercises, move to other weekdays; every slot keeps the settings you did not mention. `expected_revision` makes it all-or-nothing against what you saw. |
| `delete_routine` | *Writes.* Only with `confirm: true` and the `expected_revision` from `get_routine`. |

`get_routine` and `preview_session` answer two different questions, and confusing them is the
easiest way for a coach to give wrong advice. `get_routine` reports what the routine *stores*.
`preview_session` reports what the athlete will actually *see*: a routine holding "squat 3×8 @
60 kg" opens at 75 kg if the policy progressed or deloaded from that routine's last logged
session. The routine's own weight is the last fallback the session builder consults, not the
first; its reps hold unless a policy that moves reps moved them, or the profile starts planned
sessions from the last session (`starts_from`). Ask `preview_session` before naming a weight.

An exercise merged into another in the app (an exercise's details → Merge into…) reads as the one
it went into everywhere, also in a workout another device logged against it before it synced.

Each tool returns JSON the LLM can format as it likes; structured fields (sets, dates, levels)
are pre-formatted into human-readable labels in `src/labels.js` so the LLM doesn't need to
re-interpret them.

## Logging workouts

`log_workout` lets you tell your LLM what you did instead of tapping it in:

> "Log today: dumbbell curls, 12 kg, three sets of 12 except the last was 10. Then planks, 3 × 60 s."

The LLM turns that into exercises and sets; the tool matches the exercises against your library,
builds the workout the way the app's Finish button does (PR badges, the next suggested weight,
warm-ups kept out of volume) and saves it through your openGym server, so every signed-in
device shows it within half a minute. Asking for the same thing twice logs it once.

Exercise names are matched the way a CSV import matches them. A common name resolves to the
library's default variant ("shoulder press" is the barbell one, "leg press" the 45° sled), and the
reply shows what it was matched to so the LLM can check with you. What it will not do is pick
between two entries: "lever chest press" is two in the library, and a name like that, or one that
matches nothing, comes back as a question with candidates. It only creates one of your own
exercises when you confirm the library has none.

It saves at most 20 workouts an hour (a forgotten week is fine, a client stuck in a loop is
not), and each save leaves one line on the MCP server's stderr with the workout's id, day and
the server revision it landed at. Workouts it logged have ids starting with `mw`.

### Pairing

Writes go through the api rather than straight into `./data`, because the api is what keeps a
phone's sync and this write from overwriting each other. So the MCP server needs your server's
address and a sign-in:

1. In the app, signed in as the profile to log into: **Settings → Account → Pair the mobile app**.
   It shows a one-time code (valid five minutes).
2. Turn the code into a token:

   ```bash
   node mcp/scripts/pair.mjs https://gym.example.com ABCD-1234
   ```

3. Add both to the MCP server's `env` in your client config:

   ```jsonc
   "env": {
     "OPENGYM_DATA": "/absolute/path/to/openGym/data",
     "OPENGYM_URL": "https://gym.example.com",
     "OPENGYM_TOKEN": "<the token pair.mjs printed>"
   }
   ```

Things to know about that token:

- It is a **full sign-in to your profile**, the same kind the paired phone app holds, not a
  workout-only key. Your client's config file holds it in plain text; treat it like a password.
- `OPENGYM_URL` has to be `https://` (plain `http://` only to `localhost`), so it never crosses a
  network in the clear.
- It lasts `SESSION_DAYS` (90 days by default). **Sign out everywhere** in Settings ends it at
  once. Either way `log_workout` then says the token was not accepted: pair again.
- Pairing again gets you a new token but does **not** end the old one. To retire a token you
  think has leaked, use Sign out everywhere (which also disconnects paired phones).
- If the MCP server also reads a `./data` directory, the token has to belong to the same profile
  (`OPENGYM_UID`); a token for another one is refused. The server can be remote: without
  `OPENGYM_DATA` the read tools have nothing to read, but `log_workout` still works.

### Supersets and per-side sets

Give the exercises done in turns the same `superset` label and list them next to each other; they
are saved as one superset, the way the app saves one. A per-side set is `left` and `right` on the
set, each with its reps and, when they differ, its own load:

> "Lunges, 20 kg, 10 each side, then 10 left and 8 right. Superset of curls and pushdowns, three rounds of 12."

One side alone is fine; the other counts for nothing. A per-side hold is one set per side.

### What it does not do (yet)

- Edit or delete a workout. Fix a mistake in the app's History.
- Complete a routine's session. A workout logged with `log_workout` is freestyle: it counts in
  history, stats, 1RM, PRs and the muscle map, and like any freestyle session it can inform a
  routine that has no history of its own, but it does not tick off a planned day or a coach
  week's session. For that, log into the session running in the app: see below.

## The running workout

`log_workout` files a session that is over. What you are doing right now goes into the workout
running in the app instead, with `log_sets`:

> "Did 8 at 62.5 on bench." "Another set, same weight, 7 reps." "Superset of curls and pushdowns, 12 each."

The set is ticked in the session on your screen as if you had tapped it: the next open set of that
exercise (so the planned day is the one being done), a new set after the last, or the exercise
added to the session when it is not in it. The rest timer starts, a record is marked, and Finish
saves it like any other session. `start_session` starts today's plan, a routine or a freestyle
session; `finish_session` saves it; `get_current_session` reads it.

> "Undo that." "Swap bench for dumbbell press, the bench is taken."

`undo_last_set` un-ticks the set done last, or the last one of `exercise`, through the workout
screen's own toggle: the row stays in the workout, open, with its weight and reps (a planned set and
one added beyond the plan alike), and the next set logged goes into it. A rest timer it started
keeps running. The same call again within half a minute un-ticks nothing more (`allow_repeat: true`
un-ticks the set before it). `swap_exercise` swaps an exercise of the session for one from the
library the way the app's Coach does (frontend/src/lib/coach-adapt.js): the sets already done stay
with the old exercise, its open work sets move to the new one (as many, with the plan's reps, at the
weight you last used on the new exercise, none when you never did it), in its place when it was not
started (in its superset), else right after it and its superset, on its own. A library exercise
only, one that is not in the session yet, and cardio for cardio.

How it gets there: the running workout is never in the profile's document, it stays on the device
that runs it. The app already talks to watches through a mailbox on your own server
(docs/ZEPP_OS.md); a scoped token that holds Workouts at **Change directly** reaches the same
mailbox, so to the app the assistant is one more watch. That is why:

- It needs a **scoped token** (`ogt_…`, or the connector sign-in), not a paired session, and the
  app signed in to your server, with Watch on under Settings → Modules.
- **Open the app once** after connecting the assistant: it then keeps a snapshot of the session
  on the server. Until it has, the tools say so and send nothing.
- A set shows up **when the app is in front**. While you are talking to the assistant on the same
  phone, openGym is in the background and asleep; the sets wait in order and appear the moment you
  switch back. With the app open on another screen they appear within about three seconds.
- A stock app from before this (the App Store or Play build, until it ships there) takes plain
  sets, holds and sides of exercises that are already per side. Supersets, cardio and switching an
  exercise to per side from the assistant need the app this repository builds, which your own
  server serves as the web app; undo and swap need it at `ASSIST_VERSION` 2 or later (its snapshot
  says `assist`), and the server queues neither for an older one. The tools say which it is talking to.

At most 300 sets an hour per token (`TOKEN_LIVE_PER_HOUR` on the api).

## Body composition

An InBody device's app exports its results as a CSV, one row per scan (`InBody-20261128.csv`).
`import_inbody_csv` takes that file's text as it is and files every row: the scan goes into its
day's body check-in (`scan` on the entry, lib/inbody.js), where it syncs and backs up with the rest,
and its weight goes into the weight log at the scan's time. The app shows the scans under
Stats, Body composition: the score, what the weight is made of, each arm and leg and the trunk on
the body figure, every value over time. Its own Import button reads the same file.

Sending the file again is safe: a scan already there is left alone, so the export with the whole
history only adds the rows that are new. A cell with `-` is a value the device did not measure and
is left out, never stored as a zero. `get_body_composition` reads the scans back, each with what
changed since the one before.

It needs Body weight and Body measurements at "Change directly", like `log_body`.

## Body targets

`set_goal` keeps one target per metric: body weight (in the profile's unit), body fat percent,
skeletal muscle mass and body fat mass (kg), each with an optional deadline and a one-line note
(lib/body-goals.js). Where you stand when it is set is kept as the start, so `get_goals` can say
how far along you are; the same target set again only changes its deadline or note. The current
value is the latest weigh-in for weight and the latest InBody scan for the rest, with the check-in's
body fat field when there is no scan. The pace you have is the four-week trend of the weigh-ins,
or the last two scans a week apart or more; a reading that is old says so (`stale`), so the
assistant does not talk about a scan from two months ago as today's body.

The weight goal is the goal line the app already draws on the Body weight chart (`targetW`, which
`get_bodyweight` reports): setting it moves that line, clearing it takes it away, and a line moved
in the app is the target from then on, without the old start and deadline. A weight goal needs Body
weight at "Change directly", the others Body measurements; a connector holding both, as the one the
assistant sign-in makes does, needs nothing new.

## Weekly review

`get_week_context` reads one week (`this`, `last` or any date in it, in the profile's own week)
against the week before: sessions with their time and volume, working sets per muscle group (the
muscle model of the app's maps), records, cardio minutes, the weigh-ins' mean, the week plan's days
against the days trained, the targets with their verdicts, and the latest scan as one line, never
the whole scan. The assistant writes the review from that and the targets only and files it with
`save_weekly_review`: a headline of one sentence, up to six lines on what changed and six on what
to do next week, a line per target, plain text (lib/week-review.js). One review per week, the newest
26 kept; "analyse it again" saves over the same week. Reading needs Workouts at "See", saving
Workouts at "Change directly".

## Planning today

`get_training_context` is what "plan today's workout", "what's next?" or "make today lighter"
needs, small enough to read every day (lib/training-context.js): today and what the week plan has
for it, this week day by day with top sets and cardio, last week per muscle group, when each group
was last trained and how rested it is (the recovery model of the Stats map), the targets and the
body in a line each, the time budget (`minutes`, 120 when not given), and for each muscle group the
exercises you actually do most, with their ids and how they went last time. The answer goes in the
chat; nothing is saved unless you then ask for `start_session` or `log_sets`.

The server also offers five prompts a client can show as buttons or slash commands: *Plan today's
workout* (with optional minutes), *What's next?*, *Make today lighter*, *I am done with my workout*
and *Weekly review*, each a short instruction naming the tools to call. A token is offered a prompt
only when it may use its tools.

## Estimates between scans

A scan once or twice a week leaves days in between. `after_workout_sweep`, `get_goals` (beside a
reading older than today) and the two contexts give an estimate for today, worked out each time
from what the profile holds (lib/body-estimate.js): nothing is stored, nothing syncs, and nothing is
ever written to the weight log, the scans, the measurements or any other number. It is always
labelled an estimate, with a give-or-take, and the tools tell the assistant never to log it.

It starts from the latest scan with weight and fat mass and adds three things. Training since: the
energy a session burns above rest (2.5 MET for lifting time, cardio by its speed), half of it
assumed eaten back and the rest off fat at 7700 kcal a kg, and 0.6 g of lean mass a working set, at
most 60 g a week. Drift, for food mostly: what the profile's own scans changed beyond their training,
per day, recent intervals counting most and the result pulled towards zero. And the latest weigh-in,
which is a fact: the estimate's weight is moved to it, three quarters of the gap as fat. The
give-or-take is how far this way of estimating would have missed the profile's past scans (or a
starting guess until there are some), growing with the days since the scan. The next scan corrects
everything. All the numbers it assumes are one list, `ESTIMATE_ASSUMPTIONS`.

After `finish_session` the answer points at the sweep: read it once, save a refreshed weekly review,
and tell the user in a few lines what today did.

## Body data

`log_body` files a weigh-in and a day's body measurements:

> "72.4 kg this morning." "Waist 82, body fat 18.2 %."

and the numbers of a body-composition report. Share a photo or screenshot of an InBody result
sheet (or its numbers) with the assistant: it reads them, shows you what it read, and logs the
weight as a weigh-in, body fat as the built-in field, and everything else (skeletal muscle mass,
body fat mass, body water, visceral fat level, BMI, basal metabolic rate, the InBody score) as
fields of your own, made the first time and reused after, so each becomes one line in the app's
charts. The report's own date is the date it is logged for.

There is no link to the InBody app or its cloud: the numbers come from what you show the assistant.
A scale that writes to Apple Health or Health Connect reaches openGym's weigh-ins through the phone
app by itself (docs/INTEGRATIONS.md).

It needs Body weight and Body measurements at Change directly; with only one of them, that half
works and the other is refused in words.

## Without the data folder: through your server (#880)

With `OPENGYM_URL` and `OPENGYM_TOKEN` set and no `OPENGYM_DATA`, every tool reads through the api
the way a device does (the document once, then only the revision before each tool call), so the
MCP server needs no access to `./data`, which holds every profile on the instance, and can run on
another machine. `OPENGYM_SOURCE=api` or `=data` forces one or the other.

The best token for that is a **scoped token** (`ogt_…`, Settings → Integrations → API tokens,
[docs/API_TOKENS.md](../docs/API_TOKENS.md)): it sees only the categories you tick, only the tools
it can use are listed, and it is revoked on its own without signing anything else out. A paired
session (`pair.mjs`) still works and reads everything.

## Over HTTPS

The same tools at `https://<your host>/mcp`, for assistants that cannot start a local process, run
as an optional container: [docs/MCP_REMOTE.md](../docs/MCP_REMOTE.md).

"Today", the weekday, the week and a goal's days left are read on the server's own clock. Set `TZ`
to your time zone (`TZ=Europe/Zurich` in `.env` for the container, or in the client's config for
stdio) when the server runs elsewhere; without it the server's clock decides, which in the
container is UTC.

## How it reuses the training logic

The MCP server imports the training helpers under `frontend/src/lib/` directly as Node ESM
and calls the same functions the React UI does (`history.js`, `onerm.js`, `muscles.js`,
`exercises.js`). The numbers it returns match what the Stats screen shows, because they are
the same code.

The one lib file that wasn't Node-safe was `i18n.js` (Vite's `import.meta.glob` at module
top level) — split into `i18n-core.js` (pure, Node-safe) + `i18n.js` (Vite/React bits,
re-exports from core). `exercises.js` got a one-line `import.meta.env || {}` guard. No new
dependencies landed in `frontend/`, no public exports changed.

## Design constraints honoured

- **One runtime dependency beyond the MCP SDK:** none. No database driver, no HTTP framework.
- **No new container.** stdio transport is spawned by the LLM client; nothing to add to
  `docker-compose.yml`.
- **No new auth.** The read tools' boundary is the filesystem — same as `docker compose`
  running on the user's box. No passkey material, VAPID keys, or session secrets ever cross it.
  `log_workout` uses the paired-session token the phone app already uses; no new kind of
  credential, no new api route.
- **No telemetry.** The read tools make no network call. `log_workout` talks to your own
  openGym server and nothing else. The process exits when the LLM client disconnects.

## Tests

```bash
cd mcp && npm test
```

58 cases seeding state from `frontend/src/lib/demoSeed.js` (the same deterministic fixture
the public demo runs on). Pins JSON shape and the user-facing edge cases: rest-day override,
missing routine, zero-workout history, no synced state, superset links, three 1RM formulas.
"Today" is pinned via `vi.useFakeTimers({ now: ..., toFake: ['Date'] })` so date-dependent
tools see consistent values regardless of when the suite runs. The pure lib functions have
their own 92 tests in `frontend/src/lib/*.test.js`.

`log_workout` has two more files: `write-tools.test.js` against a stand-in api (conflicts,
retries, a rejected token, dry runs, duplicates), and `log-workout.e2e.test.js` against the real
`api/server.js` on a temp data directory, which needs `npm ci` in `api/` (it skips without it on
a laptop and fails under `CI`). The workout it builds is tested in
`frontend/src/lib/log-workout.test.js`.

The targets, the weekly review and the planning context have `assistant-tools.test.js` (a stand-in
api for the writes, a scoped token told what it may not change, the prompts listed per token) and a
case in `live.e2e.test.js` against the real api; their rules are tested in
`frontend/src/lib/body-goals.test.js`, `week-review.test.js`, `training-context.test.js` and
`group-sets.test.js`, with the made-up lifter of `frontend/src/lib/fixtures/training-profile.js`.

## Roadmap

- **Done (Phase 1):** read-only stdio, 8 tools, direct `./data` access.
- **Done (Phase 1.5):** `preview_session` — the policy's next prescription, the opening set
  rows it produces, and which of plan / confirmed weight / history each number came from.
- **Phase 2:** read+write over stdio, in pieces (#116). Writes go through the api's own
  `PUT /api/data` with the revision they read, as a paired device does, rather than into
  `state-<uid>.json` directly: the api is the one writer of that file, and its sync stamps are
  what keep a write from being undone by the next phone that merges.
  - **Done:** `log_workout`, on the paired-session token (`scripts/pair.mjs`).
  - **Done:** routines (`create_routine`, `update_routine`, `delete_routine`), body data
    (`log_body`), supersets and per-side sets, and the running workout (`log_sets`,
    `start_session`, `finish_session`, `undo_last_set`, `swap_exercise`) through the watch mailbox.
  - **Done:** body targets (`set_goal`, `clear_goal`), the weekly review (`save_weekly_review`) and
    the planning context (`get_training_context`), with four prompts.
  - Next: `override_day`, log corrections.
- **Phase 3:** Streamable HTTP transport, opt-in 4th container in `docker-compose.yml`. Same
  tool implementations, second transport — the MCP SDK supports both behind one tool registration.

## License

AGPL-3.0-or-later, same as openGym.
