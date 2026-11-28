/* One write of the profile through the openGym api, the way log_body and import_inbody_csv do it
   (body-tools.js, inbody-tools.js), for the tools that came after them (goal-tools.js,
   review-tools.js): read the document, change it with a frontend helper, PUT it back over the
   revision it was read at, and on a 409 do the same again over the copy the server answered with.

   Before any of that, a scoped token is told in words what it may not change, instead of having
   its save refused. Nothing here decides what is written: `change` does, with a pure helper from
   frontend/src/lib, and says whether there is anything to save. */
import crypto from 'node:crypto'
import { localUid, invalidate } from './state.js'
import { apiConfig, apiFetch, profilePaths, isScoped } from './api-client.js'
import { savesOf, WRITE_LIMIT } from './write-tools.js'

export const MAX_ATTEMPTS = 3
const fail = (code, message) => Object.assign(new Error(message), { code })

/** The words for a category a token lacks, as Settings → API tokens names them. */
export const CATEGORY_NAME = { workouts: 'Workouts', plans: 'Plans', bodyweight: 'Body weight', measurements: 'Body measurements', notes: 'Notes' }

/**
 * Writes the profile. `name` is the tool's, for the server log. `needs` lists the token categories
 * the change needs at "Change directly" (checked only for a scoped token). `change(S, doc)` gets a
 * copy of the document to change in place and returns { save, log } to save it (`save` is the
 * answer, given back with the revision) or { result } to answer without saving.
 */
export async function writeProfile(name, { needs = [], change, env = process.env, fetchImpl, now = Date.now() }) {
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
    const lacks = needs.filter(c => scopes[c] !== 'apply').map(c => CATEGORY_NAME[c] || c)
    if (lacks.length) throw fail('ESCOPE', `this connection may not change ${lacks.join(' or ')}: reconnect the assistant (or make a new token) with "Change directly" for ${lacks.join(' and ')}. Nothing was saved.`)
  }
  let got = await apiFetch(cfg, paths.data, opts)
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const doc = got.body?.state
    if (!doc || typeof doc !== 'object') throw fail('ENOSTATE', 'this profile has no synced data on the server yet: open openGym and sign in on a device once, then try again')
    const rev = got.body.rev ?? 0
    const S = structuredClone(doc)
    const out = change(S, doc)
    if (!out?.save) return out?.result
    const put = await apiFetch(cfg, paths.data, { ...opts, method: 'PUT', body: { state: S, baseRev: rev, ...(typeof got.body.wid === 'string' ? { baseWid: got.body.wid } : typeof doc._wid === 'string' ? { baseWid: doc._wid } : {}) } })
    if (put.status !== 409) {
      invalidate()
      saves.push(now)
      console.error(`[opengym-mcp] ${name} saved${out.log ? ' ' + out.log : ''}, rev ${put.body?.rev ?? '?'}`)
      return { ...out.save, revision: put.body?.rev ?? null }
    }
    if (!put.body?.state || typeof put.body.state !== 'object' || typeof put.body.rev !== 'number') throw fail('EAPI', 'the openGym server answered 409 without the current profile; nothing was saved')
    got = { status: 200, body: { state: put.body.state, rev: put.body.rev, wid: put.body.wid } }
  }
  throw fail('ECONFLICT', `the profile kept changing on the server (${MAX_ATTEMPTS} attempts); nothing was saved, try again in a moment`)
}
