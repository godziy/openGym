/* Body data: log_body files a weigh-in and a day's body measurements the user describes or reads
   off a report (a smart scale's, an InBody sheet: weight, body fat, muscle mass, visceral fat),
   and get_body_measurements reads them back. The rules are frontend/src/lib/log-body.js; the save
   goes through the openGym api like every other write here (api-client.js), with a paired session
   or a scoped token that holds Body weight and Body measurements at "Change directly".

   Numbers the app has no built-in field for become fields of the profile's own, made by name the
   first time and reused after, so a report logged every month draws one line per number. */
import crypto from 'node:crypto'
import { z } from 'zod'
import { isoDate } from './tools.js'
import { getState, localUid, invalidate } from './state.js'
import { apiConfig, apiFetch, profilePaths, isScoped } from './api-client.js'
import { savesOf, WRITE_LIMIT } from './write-tools.js'
import { logBody, BODY_FIELDS, BODY_LIMITS } from '../../frontend/src/lib/log-body.js'
import { CUSTOM_MEASUREMENT_UNITS, MEASUREMENT_FIELDS, builtinUnit, lengthUnitOf, measurementValue, customDisplayValue } from '../../frontend/src/lib/measurements.js'

const MAX_ATTEMPTS = 3
const fail = (code, message) => Object.assign(new Error(message), { code })
const localIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const LENGTH_KEYS = BODY_FIELDS.filter(f => f.unit === 'length').map(f => f.key)

const inputOf = p => ({
  date: p.date, time: p.time, weight: p.weight, unit: p.unit,
  measurements: p.measurements, lengthUnit: p.length_unit,
  custom: (p.custom || []).map(c => ({ name: c.name, value: c.value, unit: c.unit })),
  note: p.note,
})

export const logBodyTool = {
  name: 'log_body',
  description: [
    'Log body data into the user\'s openGym profile (it syncs to all their devices): a weigh-in, body measurements, and the numbers of a body-composition report (an InBody sheet, a smart scale).',
    'From a photo or a screenshot of a report the user shares, read the numbers and their date, show the user what you read, and log them once they agree: weight as `weight`; body fat percentage as measurements.bodyFat; everything the app has no built-in for under `custom`, each with a name and a unit: "Skeletal muscle mass" (kg), "Body fat mass" (kg), "Total body water" (kg), "Visceral fat level" (none), "BMI" (none), "Basal metabolic rate" (none, kcal), "InBody score" (none).',
    'Use the same names every time: a field is made the first time it is named and reused after, so each number becomes one line in the app\'s charts. get_body_measurements lists the fields the profile already has.',
    'Built-in measurements are girths (waist, hips, chest, upper arms, thighs, calves…) in length_unit, bodyFat in percent, and blood pressure (bpSys, bpDia, pulse).',
    'A second call for the same day fills in or corrects what it names and keeps the rest. Call with dry_run: true first when you read the numbers off an image.',
  ].join(' '),
  schema: {
    date: isoDate().optional().describe('YYYY-MM-DD the reading was taken (the report\'s date, not today, when it says one); defaults to today. Not in the future.'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24 h').optional().describe('Time of the weigh-in, HH:MM, if known.'),
    weight: z.number().positive().max(1500).optional().describe('Body weight in `unit`.'),
    unit: z.enum(['kg', 'lb']).optional().describe('The unit of `weight`; defaults to the profile\'s. Converted when it differs.'),
    measurements: z.record(z.string(), z.number()).optional().describe(`Built-in fields by key: bodyFat (percent), bpSys/bpDia (mmHg), pulse (bpm), and lengths in length_unit: ${LENGTH_KEYS.join(', ')}.`),
    length_unit: z.enum(['cm', 'in']).optional().describe('The unit the lengths in `measurements` are given in; defaults to the profile\'s.'),
    custom: z.array(z.object({
      name: z.string().min(1).max(60).describe('The field\'s name, e.g. "Skeletal muscle mass". An existing field is matched by name, whatever the case.'),
      value: z.number(),
      unit: z.enum(CUSTOM_MEASUREMENT_UNITS).optional().describe('kg or lb for a mass, % for a percentage, cm or in for a length, none for a score, a level or a count. Needed the first time a field is named; converted after (lb into a kg field).'),
    })).max(BODY_LIMITS.maxCustom).optional().describe('Numbers the app has no built-in field for.'),
    note: z.string().max(500).optional().describe('A note on the check-in ("InBody 270 at the gym, fasted").'),
    dry_run: z.boolean().optional().describe('Check and return what would be saved, without saving.'),
  },
  handler: async (params, { env = process.env, fetchImpl } = {}) => {
    const cfg = apiConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const paths = profilePaths(cfg)
    const now = Date.now()
    const saves = savesOf(crypto.createHash('sha256').update(cfg.token).digest('hex'), now)
    if (!params.dry_run && saves.length >= WRITE_LIMIT) throw fail('ERATE', `already ${WRITE_LIMIT} saves in the last hour, the most this takes in one go; nothing was saved`)
    const input = inputOf({ ...params, date: params.date || localIso(new Date(now)) })
    const me = await apiFetch(cfg, paths.me, opts)
    const uid = me.body?.user?.id
    if (typeof uid !== 'string' || !uid) throw fail('EAPI', `the openGym server did not say which profile the token belongs to (GET ${paths.me}); nothing was saved`)
    const local = localUid()
    if (local && local !== uid) {
      console.error(`[opengym-mcp] the token is for profile ${uid}, this server reads ${local}`)
      throw fail('EPROFILE', 'the token belongs to another profile than the one this server reads: nothing was saved (the ids are on the server\'s stderr)')
    }
    // A scoped token says what it may change: told now, in words, rather than as a refused save.
    const scopes = isScoped(cfg.token) ? me.body?.token?.scopes : null
    if (scopes) {
      const lacks = []
      if (input.weight != null && scopes.bodyweight !== 'apply') lacks.push('Body weight')
      if ((Object.keys(input.measurements || {}).length || input.custom.length) && scopes.measurements !== 'apply') lacks.push('Body measurements')
      if (lacks.length) throw fail('ESCOPE', `this connection may not change ${lacks.join(' or ')}: reconnect the assistant (or make a new token) with "Change directly" for ${lacks.join(' and ')}. Nothing was saved.`)
    }
    let got = await apiFetch(cfg, paths.data, opts)
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const doc = got.body?.state
      if (!doc || typeof doc !== 'object') throw fail('ENOSTATE', 'this profile has no synced data on the server yet: open openGym and sign in on a device once, then try again')
      const rev = got.body.rev ?? 0
      const S = structuredClone(doc)
      const out = logBody(S, input, { now })
      if (out.problems) return { logged: false, problems: out.problems, fields: { built_in: BODY_FIELDS.map(f => f.key), yours: (doc.customMeasurements || []).map(c => ({ name: c.name, unit: c.unit || 'cm' })) }, next: 'Nothing was saved. Fix these (ask the user when a number or a unit is unclear) and call again.' }
      const shown = { date: out.date, ...(out.weight ? { weight: out.weight } : {}), ...(out.measurements.length ? { measurements: out.measurements } : {}), ...(out.created.length ? { new_fields: out.created } : {}), ...(out.note ? { note: out.note } : {}) }
      if (params.dry_run) return { logged: false, dry_run: true, would_log: shown }
      const put = await apiFetch(cfg, paths.data, { ...opts, method: 'PUT', body: { state: S, baseRev: rev, ...(typeof got.body.wid === 'string' ? { baseWid: got.body.wid } : typeof doc._wid === 'string' ? { baseWid: doc._wid } : {}) } })
      if (put.status !== 409) {
        invalidate()
        saves.push(now)
        console.error(`[opengym-mcp] log_body saved ${out.date} (${out.weight ? 'weight, ' : ''}${out.measurements.length} measurements), rev ${put.body?.rev ?? '?'}`)
        return { logged: true, ...shown, revision: put.body?.rev ?? null }
      }
      if (!put.body?.state || typeof put.body.state !== 'object' || typeof put.body.rev !== 'number') throw fail('EAPI', 'the openGym server answered 409 without the current profile; nothing was saved')
      got = { status: 200, body: { state: put.body.state, rev: put.body.rev, wid: put.body.wid } }
    }
    throw fail('ECONFLICT', `the profile kept changing on the server (${MAX_ATTEMPTS} attempts); nothing was saved, try again in a moment`)
  },
}

export const getBodyMeasurements = {
  name: 'get_body_measurements',
  description: 'The body measurements log: one check-in per day, chronological, with the built-in fields that have a value (girths in the profile\'s length unit, body fat in percent, blood pressure) and the profile\'s own fields (muscle mass, visceral fat…), plus the list of fields the profile has, with their units. Read it before log_body to reuse the names of existing fields, and for "how did my body fat change" questions. Body weight itself is get_bodyweight.',
  schema: {
    from: isoDate().optional().describe('Inclusive start date YYYY-MM-DD.'),
    to: isoDate().optional().describe('Inclusive end date YYYY-MM-DD. Defaults to today.'),
  },
  handler: ({ from, to }) => {
    const S = getState()
    if (!S) return { error: 'no synced state yet — sign in at least once from a device so the openGym api can save a state file for this profile' }
    const hi = to || localIso(new Date())
    const lu = lengthUnitOf(S)
    const customs = (Array.isArray(S.customMeasurements) ? S.customMeasurements : []).filter(c => c && c.id)
    const entries = (Array.isArray(S.measurements) ? S.measurements : [])
      .filter(e => e && e.d && (!from || e.d >= from) && e.d <= hi)
      .sort((a, b) => String(a.d).localeCompare(String(b.d)))
    return {
      length_unit: lu,
      fields: {
        built_in: BODY_FIELDS.map(f => ({ key: f.key, label: f.label, unit: f.unit === 'length' ? lu : f.unit })),
        yours: customs.map(c => ({ name: c.name, unit: c.unit || 'cm' })),
      },
      count: entries.length,
      entries: entries.map(e => {
        const values = {}
        for (const f of MEASUREMENT_FIELDS) {
          const v = measurementValue(e, f.key)
          if (v != null) values[f.key] = builtinUnit(f.key) ? v : Math.round((lu === 'in' ? v / 2.54 : v) * 10) / 10
        }
        const yours = (e.other || []).filter(o => o && o.value != null).map(o => {
          const def = customs.find(c => c.id === o.id)
          const unit = def?.unit || o.unit || 'cm'
          return { name: def?.name || o.name, value: customDisplayValue(o.value, def?.unit || o.unit), unit }
        })
        return { date: e.d, ...values, ...(yours.length ? { yours } : {}), ...(e.note ? { note: e.note } : {}) }
      }).filter(e => Object.keys(e).length > 1),
    }
  },
}

export const BODY_TOOLS = [logBodyTool, getBodyMeasurements]
