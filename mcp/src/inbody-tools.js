/* Body composition: import_inbody_csv takes the CSV the InBody app exports (one row per scan) and
   files every scan in the profile, and get_body_composition reads the scans back with what
   changed between them. The rules are frontend/src/lib/inbody.js, the same file the app's own
   Import button uses; the save goes through the openGym api like every other write here
   (api-client.js), with a paired session or a scoped token that holds Body weight and Body
   measurements at "Change directly". */
import crypto from 'node:crypto'
import { z } from 'zod'
import { getState, localUid, invalidate } from './state.js'
import { apiConfig, apiFetch, profilePaths, isScoped } from './api-client.js'
import { savesOf, WRITE_LIMIT } from './write-tools.js'
import {
  INBODY_FIELDS, INBODY_LIMITS, parseInbodyCsv, importInbody, inbodyScans, inbodyDelta, inbodyFinding, inbodyBalance,
} from '../../frontend/src/lib/inbody.js'

const MAX_ATTEMPTS = 3
const fail = (code, message) => Object.assign(new Error(message), { code })

// A field's name in an answer: what it is, the part of the body it belongs to, and its unit.
const snake = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
const UNIT = { kg: '_kg', L: '_l', kcal: '_kcal', cm: '_cm', 'cm²': '_cm2', pts: '', '%': '', 'kg/m²': '', '°': '_deg' }
const outKey = f => f.key === 'w' ? 'weight_kg'
  : f.group === 'lean' && f.unit === 'kg' && f.key !== 'legl' ? snake(f.label) + '_lean_kg'
  : f.group === 'fat' ? snake(f.label) + '_fat_kg'
  : f.group === 'water' ? snake(f.label) + '_ecw_ratio'
  : f.group === 'codes' ? 'balance_code_' + snake(f.label)
  : snake(f.label) + (UNIT[f.unit] ?? '')
const OUT = INBODY_FIELDS.map(f => [f.key, outKey(f)])

const valuesOf = scan => Object.fromEntries(OUT.filter(([k]) => scan.v[k] != null).map(([k, name]) => [name, scan.v[k]]))
const changeOf = (scan, prev) => {
  if (!prev) return null
  const out = {}
  for (const [k, name] of OUT) { const d = inbodyDelta(k, scan, prev); if (d && d.diff !== 0) out[name] = d.diff }
  return out
}
function viewOf(scan, prev) {
  const finding = inbodyFinding(scan, prev)
  const sides = ['arms', 'legs'].map(l => [l, inbodyBalance(scan, l)]).filter(([, b]) => b)
  return {
    date: scan.d, ...(scan.at ? { time: scan.at } : {}),
    ...valuesOf(scan),
    ...(prev ? { since: prev.d, change: changeOf(scan, prev) } : {}),
    ...(finding ? { summary: `weight ${finding.level ? 'level' : finding.weight.diff > 0 ? 'up' : 'down'} (${finding.weight.diff} kg), muscle ${finding.muscle.diff} kg (${finding.muscle.tone === 'bad' ? 'worse' : finding.muscle.tone === 'good' ? 'better' : 'no change'}), fat ${finding.fat.diff} kg (${finding.fat.tone === 'bad' ? 'worse' : finding.fat.tone === 'good' ? 'better' : 'no change'})` } : {}),
    ...(sides.length ? { left_right: Object.fromEntries(sides.map(([l, b]) => [l, b.side === 'even' ? 'even' : `${b.side} +${b.diff} kg (${b.pct}%)`])) } : {}),
  }
}

export const importInbodyCsv = {
  name: 'import_inbody_csv',
  description: [
    'File the scans of an InBody body-composition device in the user\'s openGym profile, from the CSV its app exports (a file named like InBody-20261128.csv: a header row, then one row per scan).',
    'When the user shares that file, pass its whole text as `csv`, exactly as it is: do not retype, reorder or round anything. Every row becomes a scan on the app\'s Body composition screen (score, muscle, fat, each arm and leg, water, and the rest), and the scan\'s weight goes into the weight log.',
    'A file can be sent again: a scan already there is left alone, so a file with the whole history only adds the new rows. The answer says what changed since the previous scan; tell the user that in a sentence.',
    'For numbers read off a photo of a result sheet, with no file, use log_body.',
  ].join(' '),
  schema: {
    csv: z.string().min(20).max(INBODY_LIMITS.maxBytes).describe('The whole text of the InBody CSV file, header row included.'),
    dry_run: z.boolean().optional().describe('Read the file and say what would be filed, without saving.'),
  },
  handler: async (params, { env = process.env, fetchImpl } = {}) => {
    const now = Date.now()
    const parsed = parseInbodyCsv(params.csv, { now })
    const notes = { ...(parsed.problems.length ? { problems: parsed.problems.slice(0, 20) } : {}), ...(parsed.unknown.length ? { unknown_columns: parsed.unknown } : {}) }
    if (!parsed.scans.length) return { imported: false, ...notes, hint: 'This needs the CSV the InBody app exports: a Date column and the InBody measurements, one row per scan.' }
    if (params.dry_run) return { imported: false, dry_run: true, would_file: parsed.scans.map(s => ({ date: s.d, ...(s.at ? { time: s.at } : {}), values: Object.keys(s.v).length })), ...notes }

    const cfg = apiConfig(env)
    const opts = fetchImpl ? { fetchImpl } : {}
    const paths = profilePaths(cfg)
    const saves = savesOf(crypto.createHash('sha256').update(cfg.token).digest('hex'), now)
    if (saves.length >= WRITE_LIMIT) throw fail('ERATE', `already ${WRITE_LIMIT} saves in the last hour, the most this takes in one go; nothing was saved`)
    const me = await apiFetch(cfg, paths.me, opts)
    const uid = me.body?.user?.id
    if (typeof uid !== 'string' || !uid) throw fail('EAPI', `the openGym server did not say which profile the token belongs to (GET ${paths.me}); nothing was saved`)
    const local = localUid()
    if (local && local !== uid) {
      console.error(`[opengym-mcp] the token is for profile ${uid}, this server reads ${local}`)
      throw fail('EPROFILE', 'the token belongs to another profile than the one this server reads: nothing was saved (the ids are on the server\'s stderr)')
    }
    const scopes = isScoped(cfg.token) ? me.body?.token?.scopes : null
    if (scopes) {
      const lacks = [scopes.measurements !== 'apply' && 'Body measurements', scopes.bodyweight !== 'apply' && 'Body weight'].filter(Boolean)
      if (lacks.length) throw fail('ESCOPE', `this connection may not change ${lacks.join(' or ')}: reconnect the assistant (or make a new token) with "Change directly" for ${lacks.join(' and ')}. Nothing was saved.`)
    }
    let got = await apiFetch(cfg, paths.data, opts)
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const doc = got.body?.state
      if (!doc || typeof doc !== 'object') throw fail('ENOSTATE', 'this profile has no synced data on the server yet: open openGym and sign in on a device once, then try again')
      const rev = got.body.rev ?? 0
      const S = structuredClone(doc)
      const res = importInbody(S, parsed.scans, { now })
      const scans = inbodyScans(S)
      const answer = {
        added: res.added, updated: res.updated, already_there: res.unchanged, dates: res.dates, scans_on_file: scans.length,
        ...(scans.length ? { latest: viewOf(scans[0], scans[1] || null) } : {}), ...notes,
      }
      if (!res.dates.length) return { imported: false, ...answer, note: 'Every scan in this file is already in the profile.' }
      const put = await apiFetch(cfg, paths.data, { ...opts, method: 'PUT', body: { state: S, baseRev: rev, ...(typeof got.body.wid === 'string' ? { baseWid: got.body.wid } : typeof doc._wid === 'string' ? { baseWid: doc._wid } : {}) } })
      if (put.status !== 409) {
        invalidate()
        saves.push(now)
        console.error(`[opengym-mcp] import_inbody_csv saved ${res.dates.length} scans (${res.dates[res.dates.length - 1]} to ${res.dates[0]}), rev ${put.body?.rev ?? '?'}`)
        return { imported: true, ...answer, revision: put.body?.rev ?? null }
      }
      if (!put.body?.state || typeof put.body.state !== 'object' || typeof put.body.rev !== 'number') throw fail('EAPI', 'the openGym server answered 409 without the current profile; nothing was saved')
      got = { status: 200, body: { state: put.body.state, rev: put.body.rev, wid: put.body.wid } }
    }
    throw fail('ECONFLICT', `the profile kept changing on the server (${MAX_ATTEMPTS} attempts); nothing was saved, try again in a moment`)
  },
}

export const getBodyComposition = {
  name: 'get_body_composition',
  description: 'The body-composition scans in the profile (an InBody device\'s, imported from its CSV), newest first: every value the device measured (weight, skeletal muscle mass, body fat mass and percent, score, BMI, basal metabolic rate, visceral fat level, body water, protein, mineral, lean and fat mass of each arm, the trunk and each leg), the change of each since the scan before, a one-line summary of how weight, muscle and fat moved, and left against right for arms and legs. Masses are in kg and water in litres, as the device writes them. Useful for "how is my body composition trending?" and for planning training or nutrition around a scan.',
  schema: {
    limit: z.number().int().min(1).max(60).optional().describe('How many scans, newest first. Defaults to 12.'),
  },
  handler: ({ limit = 12 } = {}) => {
    const S = getState()
    if (!S) return { error: 'no synced state yet — sign in at least once from a device so the openGym api can save a state file for this profile' }
    const scans = inbodyScans(S)
    if (!scans.length) return { count: 0, scans: [], note: 'No scans yet. import_inbody_csv files them from the CSV the InBody app exports; the app\'s Body composition screen has an Import button for the same file.' }
    return { count: scans.length, scans: scans.slice(0, limit).map((s, i) => viewOf(s, scans[i + 1] || null)) }
  },
}

export const INBODY_TOOLS = [importInbodyCsv, getBodyComposition]
