// @vitest-environment happy-dom
/* The Targets screen, used the way a person uses it: read the lead, switch targets, read the gap
 * to today's path, drag across the chart, read the checkpoints. The numbers are lib/goal-path.js's
 * and tested there; this is the screen around them. The person is made up.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ nav: vi.fn() }))
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal()), useNavigate: () => mocks.nav }))
vi.mock('../lib/api.js', async importOriginal => ({ ...(await importOriginal()), api: vi.fn(() => Promise.reject(new Error('offline'))), beacon: vi.fn() }))

import { DEF, useStore } from '../store/useStore.js'
import { setGoal } from '../lib/body-goals.js'
import Targets from './Targets.jsx'
import TargetsCard from '../components/BodyTargets.jsx'
import { goalPaths } from '../lib/goal-path.js'

const at = iso => new Date(iso + 'T12:00:00').getTime()
const NOW = at('2027-01-11')
const scan = (d, v) => ({ d, scan: { src: 'inbody', at: '07:15', v }, t: 1 })
const clone = v => JSON.parse(JSON.stringify(v))

// Weight to lose (on its path, under it), muscle to gain (behind, under its path), fat mass with
// no deadline, and body fat set after the last scan.
function person({ goals = true } = {}) {
  const S = Object.assign(clone(DEF), {
    unit: 'kg', weekStart: 1,
    bodyweight: [
      { d: '2026-07-15', w: 87.2 }, { d: '2026-10-01', w: 86.0 }, { d: '2026-10-04', w: 86.0 }, { d: '2026-10-31', w: 84.8 },
      { d: '2026-11-28', w: 84.5 }, { d: '2026-12-20', w: 83.0 }, { d: '2027-01-08', w: 81.7 },
    ],
    measurements: [scan('2026-09-01', { smm: 30.0, fat: 18.0, pbf: 21.0 }), scan('2026-12-01', { smm: 30.2, fat: 17.0, pbf: 20.1 })],
  })
  if (goals) {
    setGoal(S, { metric: 'weight', target: 80, by: '2027-03-10' }, { now: at('2026-10-04') })
    setGoal(S, { metric: 'smm', target: 33, by: '2027-04-01' }, { now: at('2026-10-04') })
    setGoal(S, { metric: 'fat', target: 12 }, { now: at('2026-10-04') })
    setGoal(S, { metric: 'pbf', target: 16, by: '2027-06-30' }, { now: at('2027-01-05') })
  }
  useStore.setState({ S, user: null })
}

const mounted = []
function render(from) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(<MemoryRouter initialEntries={[{ pathname: '/targets', state: from ? { from } : null }]}><Targets /></MemoryRouter>))
  return host
}
const text = (host, sel) => host.querySelector(sel)?.textContent || ''
const all = (host, sel) => [...host.querySelectorAll(sel)].map(e => e.textContent)
const press = el => act(() => { el.click() })
const tab = (host, name) => [...host.querySelectorAll('.tp-tab')].find(b => b.querySelector('.tp-tab-l').textContent === name)
const stillMotion = on => { window.matchMedia = q => ({ matches: on && /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  stillMotion(true)
  mocks.nav.mockClear()
})
afterEach(() => {
  act(() => { while (mounted.length) mounted.pop().unmount() })
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Targets', () => {
  it('back goes where it was opened from, the way Muscles does, and Home by default', () => {
    person()
    for (const [from, to, label] of [['/stats', '/stats', 'Stats'], ['/body-composition', '/body-composition', 'Body composition'], ['/home', '/home', 'Home'], [undefined, '/home', 'Home'], ['/settings', '/home', 'Home']]) {
      mocks.nav.mockClear()
      const host = render(from)
      const back = host.querySelector('[data-back]')
      expect(back.dataset.back).toBe(to)
      expect(back.getAttribute('aria-label')).toBe(label)
      press(back)
      expect(mocks.nav).toHaveBeenCalledWith(to)
      act(() => { while (mounted.length) mounted.pop().unmount() })
    }
  })
  it('the lead says which are on their path and which are not', () => {
    person()
    const host = render()
    expect(text(host, 'h1')).toBe('Targets')
    expect(text(host, '.tp-lead')).toBe('Body weight is on its path. Skeletal muscle mass is behind. Body fat has had no scan since the target was set.')
    expect(text(host, '.tp-lead span')).toBe('Skeletal muscle mass is behind. Body fat has had no scan since the target was set.')
  })
  it('the targets as tabs, four in two rows of two, each with its value and state', () => {
    person()
    const host = render()
    expect(host.querySelector('.tp-tabs').style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))')
    // the two long names are cut down where room is short
    expect(all(host, '.tp-tab-l')).toEqual(['Body weight', 'Body fat', 'Muscle', 'Fat mass'])
    expect(all(host, '.tp-tab-s')).toEqual(['On track', 'Needs a scan', 'Behind', 'No deadline'])
    expect([...host.querySelectorAll('.tp-tab-s')].map(s => s.className.replace('tp-tab-s ', ''))).toEqual(['bs-good', 'bs-flat', 'bs-bad', 'bs-flat'])
    expect(text(host, '.tp-tab.on .tp-tab-l')).toBe('Body weight')
  })
  it('a weight to lose under its path: ahead, in the better colour', () => {
    person()
    const host = render()
    expect(text(host, '.tp-head h2')).toBe('Body weight down to 80 kg')
    expect(text(host, '.tp-due')).toMatch(/^by .+ · 58 days left$/)
    expect(text(host, '.tp-v')).toBe('81.7kg')
    expect(text(host, '.tp-g')).toBe('−0.5 kg ahead of today’s path')
    expect(host.querySelector('.tp-g').className).toContain('bs-good')
    expect(text(host, '.tp-answer-s')).toMatch(/^Weigh-in of .+ · 1\.7 kg to go$/)
    expect(all(host, '.tp-sl')).toEqual(['Path today', 'Needed', 'Doing'])
    expect(all(host, '.tp-sv')).toEqual(['82.2 kg', '−0.21', '–'])
    expect(all(host, '.tp-ss')[0]).toBe('63% of the time gone')
    expect(text(host, '.tp-readout')).toBe('Path today: 82.2 kg. Drag across the chart for any date.')
  })
  it('choosing muscle switches the card: a goal to gain under its path is off it, in the worse colour', () => {
    person()
    const host = render()
    press(tab(host, 'Muscle'))
    expect(tab(host, 'Muscle').getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[data-path-card]').dataset.pathCard).toBe('smm')
    expect(text(host, '.tp-head h2')).toBe('Skeletal muscle mass up to 33 kg')
    expect(text(host, '.tp-g')).toBe('−1.5 kg off today’s path')
    expect(host.querySelector('.tp-g').className).toContain('bs-bad')
    // the scan is 41 days old: said, and carried forward on the chart as a dotted line
    expect(text(host, '.tp-answer-s')).toMatch(/^Scan of .+, 41 days ago · 2\.8 kg to go$/)
    expect(host.querySelector('.tp-proj')).not.toBeNull()
    expect(all(host, '.tp-legend span')).toEqual(['You', 'The path', 'Not measured since'])
  })
  it('a goal with no deadline: a level line to reach, no path, no checkpoints', () => {
    person()
    const host = render()
    press(tab(host, 'Fat mass'))
    expect(text(host, '.tp-head h2')).toBe('Body fat mass down to 12 kg')
    expect(text(host, '.tp-due')).toBe('no date set')
    expect(host.querySelector('.tp-level')).not.toBeNull()
    expect(host.querySelector('.tp-pline')).toBeNull()
    expect(host.querySelector('.tp-g')).toBeNull()
    expect(text(host, '.tp-readout')).toBe('No date on this target, so there is no path to follow, only the line to reach.')
    expect(all(host, '.tp-sl')[0]).toBe('Target')
    expect(host.querySelector('.tp-cp')).toBeNull()
  })
  it('the checkpoints: a hit, a miss, one not measured, and the next one marked', () => {
    person()
    const host = render()
    const cp = d => host.querySelector(`[data-checkpoint="${d}"]`)
    expect(host.querySelectorAll('.tp-cp')).toHaveLength(6)
    expect(text(cp('2026-10-31'), '.tp-cp-got')).toBe('you: 84.8 kg')
    expect(cp('2026-10-31').querySelector('.tp-cp-got').className).toContain('bs-good')
    expect(cp('2026-11-30').querySelector('.tp-cp-got').className).toContain('bs-bad')
    expect(text(cp('2026-12-31'), '.tp-cp-got')).toBe('not measured')
    expect(cp('2026-12-31').className).toContain('past')
    expect(cp('2027-01-31').className).toContain('now')
    expect(text(cp('2027-01-31'), 'small')).toBe('next checkpoint')
    expect(text(cp('2027-03-10'), 'small')).toBe('the target')
  })
  it('one notice for the old scans, then the hint', () => {
    person()
    const host = render()
    expect(text(host, '.tp-notice')).toMatch(/^From the scan of .+, 41 days ago: Body fat, Skeletal muscle mass and Body fat mass\. A new scan brings these up to date\.$/)
    expect(text(host, '.tp-hint')).toMatch(/tell Claude/)
  })
  it('dragging across the chart reads the path on that day, and lets go back to today', () => {
    person()
    const host = render()
    const svg = host.querySelector('.tp-chart')
    expect(svg.getAttribute('dir')).toBe('ltr')
    expect(svg.getAttribute('aria-label')).toMatch(/^Body weight, readings: .+: 87\.2 kg, .+\. Target 80 kg by .+\.$/)
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 326, height: 210, right: 326, bottom: 210, x: 0, y: 0 })
    const ev = (type, clientX) => act(() => { svg.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerType: 'mouse', pointerId: 1 })) })
    ev('pointerdown', 326)
    expect(text(host, '.tp-readout')).toMatch(/^On .+ the path is at 80\.0 kg\.$/)
    expect(host.querySelector('.tp-scrub')).not.toBeNull()
    ev('pointermove', 0)
    expect(text(host, '.tp-readout')).toMatch(/^Before the target was set \(.+\)\.$/)
    ev('pointerup', 0)
    expect(text(host, '.tp-readout')).toBe('Path today: 82.2 kg. Drag across the chart for any date.')
    expect(host.querySelector('.tp-scrub')).toBeNull()
  })
  it('a few readings each get a point and are each said', () => {
    person()
    const host = render()
    // seven weigh-ins in view: six points and the current one marked
    expect(host.querySelectorAll('.tp-pt')).toHaveLength(6)
    expect(host.querySelectorAll('.tp-me')).toHaveLength(1)
    expect(host.querySelector('.tp-chart').getAttribute('aria-label').match(/: \d+\.\d kg/g)).toHaveLength(7)
  })
  it('daily weigh-ins: the line alone with the current one marked, said by first, lowest, highest and latest', () => {
    const S = Object.assign(clone(DEF), { unit: 'kg', measurements: [],
      bodyweight: Array.from({ length: 20 }, (_, n) => ({ d: `2026-12-${String(n + 1).padStart(2, '0')}`, w: n === 6 ? 79.4 : n === 2 ? 83.1 : 82 - n * 0.1 })) })
    setGoal(S, { metric: 'weight', target: 78, by: '2027-04-01' }, { now: at('2026-12-01') })
    useStore.setState({ S, user: null })
    const host = render()
    expect(host.querySelectorAll('.tp-pt')).toHaveLength(0)
    expect(host.querySelectorAll('.tp-me')).toHaveLength(1)
    expect(host.querySelector('.tp-you')).not.toBeNull()
    expect(host.querySelector('.tp-chart').getAttribute('aria-label'))
      .toMatch(/^Body weight: first .+: 82\.0 kg, lowest .+: 79\.4 kg, highest .+: 83\.1 kg, latest .+: 80\.1 kg\. Target 78 kg by .+\.$/)
  })
  it('less motion: the finished chart at once; otherwise it waits to be on screen', () => {
    person()
    let host = render()
    expect(host.querySelector('.tp-card').classList.contains('in')).toBe(true)
    expect(host.querySelectorAll('.tp-draw')).toHaveLength(2)
    act(() => { while (mounted.length) mounted.pop().unmount() })
    stillMotion(false)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    host = render()
    expect(host.querySelector('.tp-card').classList.contains('in')).toBe(false)
  })
  it('one target is one cell: no weigh-in since it was set, then reached', () => {
    const S = Object.assign(clone(DEF), { unit: 'kg', measurements: [], bodyweight: [{ d: '2026-12-20', w: 86 }] })
    setGoal(S, { metric: 'weight', target: 84, by: '2027-04-01' }, { now: at('2026-12-28') })
    useStore.setState({ S, user: null })
    let host = render()
    expect(host.querySelector('.tp-tabs').style.gridTemplateColumns).toBe('repeat(1, minmax(0, 1fr))')
    expect(all(host, '.tp-tab-s')).toEqual(['Needs a weigh-in'])
    expect(text(host, '.tp-lead')).toBe('Body weight has had no weigh-in since the target was set.')
    act(() => { while (mounted.length) mounted.pop().unmount() })
    useStore.setState({ S: { ...S, bodyweight: [...S.bodyweight, { d: '2027-01-10', w: 83.8 }] } })
    host = render()
    expect(all(host, '.tp-tab-s')).toEqual(['Reached'])
    expect(host.querySelector('.tp-tab-s').className).toContain('bs-good')
    expect(text(host, '.tp-lead')).toBe('Body weight: target reached.')
  })
  it('no goals: the header and how to set one with Claude', () => {
    person({ goals: false })
    const host = render()
    expect(text(host, 'h1')).toBe('Targets')
    expect(host.querySelector('.tp-tabs')).toBeNull()
    expect(text(host, '.tp-empty')).toMatch(/^To set or change a target, tell Claude/)
  })
})

// Scans with weight and fat mass, training since the last one, and goals on a path: between the
// scans the screen shows an estimate. Made up.
describe('Targets with an estimate between scans', () => {
  const lift = n => ({ id: '0025', sets: Array.from({ length: n }, () => ({ w: 70, r: 8, done: true })) })
  const run = min => ({ id: '2197', target: { mode: 'cardio' }, sets: [{ min, speed: 9, done: true }] })
  const workout = (d, sets, min = 0) => ({ id: 'w' + d, d, start: at(d) - 3600e3, end: at(d), entries: [lift(sets), ...(min ? [run(min)] : [])] })
  function scanned({ unit = 'kg', weighToday = false, checked = false, today = false } = {}) {
    const k = unit === 'lb' ? 2.2046226218 : 1
    const S = Object.assign(clone(DEF), {
      unit, weekStart: 1,
      bodyweight: [{ d: '2026-10-04', w: 86 * k }, { d: '2026-12-01', w: 84.6 * k }, { d: '2026-12-20', w: 84 * k }, ...(weighToday ? [{ d: '2027-01-11', w: 83.5 * k }] : [])],
      workouts: [...['2026-12-03', '2026-12-08', '2026-12-15', '2026-12-29', '2027-01-05', '2027-01-09'].map(d => workout(d, 16, 20)),
        ...(checked ? ['2026-09-10', '2026-10-01', '2026-10-20', '2026-11-10'].map(d => workout(d, 16, 20)) : []), ...(today ? [workout('2027-01-11', 10)] : [])],
      measurements: [scan('2026-09-01', { w: 86.5, smm: 30.0, fat: 18.0, pbf: 20.8 }), scan('2026-12-01', { w: 84.6, smm: 30.2, fat: 17.0, pbf: 20.1 })],
    })
    setGoal(S, { metric: 'weight', target: 80 * k, by: '2027-03-10' }, { now: at('2026-10-04') })
    setGoal(S, { metric: 'pbf', target: 16, by: '2027-06-30' }, { now: at('2026-12-05') })
    setGoal(S, { metric: 'smm', target: 33, by: '2027-04-01' }, { now: at('2026-10-04') })
    useStore.setState({ S, user: null })
    return S
  }
  const num = s => Number(s.replace('−', '-').match(/[-+]?\d+(\.\d+)?/)[0])

  it('an estimated value says so: the tab, the big value, the line under it, the chart, the strip', () => {
    const S = scanned({ weighToday: true })
    const g = goalPaths(S, { now: NOW }).find(x => x.metric === 'pbf')
    const host = render()
    press(tab(host, 'Body fat'))
    expect(text(tab(host, 'Body fat'), 'small')).toBe('% est.')
    expect(text(host, '.tp-v')).toBe(g.estimate.value.toFixed(1) + '% est.')
    expect(text(host, '.tp-answer-s')).toMatch(new RegExp('^Estimated today, give or take ' + g.estimate.range.toFixed(1) + ' pts · last scan 20\\.1% on .+ to go$'))
    expect(host.querySelector('.tp-g').className).toContain(g.gap.side === 'off' ? 'bs-bad' : 'bs-good')
    // the estimate's dotted line, band and hollow marker; no flat carry-forward
    expect(host.querySelector('.tp-est')).not.toBeNull()
    expect(host.querySelector('.tp-band')).not.toBeNull()
    expect(host.querySelector('.tp-estpt')).not.toBeNull()
    expect(host.querySelectorAll('.tp-proj:not(.tp-est)')).toHaveLength(0)
    expect(all(host, '.tp-legend span')).toContain('Estimate between scans')
    expect(host.querySelector('.tp-chart').getAttribute('aria-label')).toMatch(/Estimated today, not measured: .+%, give or take .+ pts\.$/)
    expect(all(host, '.tp-ss')[2]).toBe('pts a week, estimated since the scan')
    expect(text(host, '.tp-notice')).toMatch(/Until the next scan the dotted line is an estimate, and the scan then corrects it\.$/)
  })
  it('side by side: weight weighed today is measured, no estimate and no working', () => {
    scanned({ weighToday: true })
    const host = render()
    expect(text(tab(host, 'Body weight'), 'small')).toBe('kg')
    expect(text(host, '.tp-v')).toBe('83.5kg')
    expect(text(host, '.tp-answer-s')).toMatch(/^Weigh-in of /)
    expect(host.querySelector('[data-how]')).toBeNull()
    expect(host.querySelector('.tp-estpt')).toBeNull()
  })
  it('how today\'s estimate was made: the steps add up as printed, coloured by the goal\'s way', () => {
    const S = scanned()
    const g = goalPaths(S, { now: NOW }).find(x => x.metric === 'pbf')
    const host = render()
    press(tab(host, 'Body fat'))
    const rows = [...host.querySelectorAll('[data-how] [data-step]')]
    expect(rows.map(r => r.dataset.step)).toEqual(g.estimate.working.map(w => w.step))
    expect(rows[0].textContent).toMatch(/^Last scan, .+20\.1%$/)
    expect(text(rows[1], '.tp-cp-d')).toBe('Training since: 6 sessions, 2h 0m of cardio')
    expect(text(rows[2], '.tp-cp-d')).toBe('Your usual drift between scans')
    expect(text(rows.at(-1), '.tp-cp-d')).toBe('Estimate today')
    expect(rows.at(-1).className).toContain('now')
    const v = rows.map(r => num(text(r, '.tp-cp-v')))
    expect(Math.round(v.slice(0, -1).reduce((a, b) => a + b, 0) * 10) / 10).toBe(v.at(-1))
    for (const r of rows.slice(1, -1)) {
      const c = num(text(r, '.tp-cp-v'))
      expect(r.querySelector('.tp-cp-v').className).toContain(!c ? 'bs-flat' : c < 0 ? 'bs-good' : 'bs-bad')
      expect(text(r, '.tp-cp-v')).toMatch(/ pts$/)
    }
  })
  it('muscle lists its working sets; the trust line before and after a scan was checked', () => {
    scanned()
    let host = render()
    press(tab(host, 'Muscle'))
    expect(text(host, '[data-step="training"] .tp-cp-d')).toBe('Training since: 6 sessions, 96 working sets')
    expect(text(host, '[data-trust]')).toBe('No scan has been checked against an estimate yet. The next one sets how far to trust it.')
    act(() => { while (mounted.length) mounted.pop().unmount() })
    scanned({ checked: true })
    host = render()
    press(tab(host, 'Muscle'))
    expect(text(host, '[data-trust]')).toMatch(/^Checked against 1 earlier scan: off by \d+\.\d kg on average\.$/)
  })
  it('says whether today\'s session is counted', () => {
    scanned()
    let host = render()
    press(tab(host, 'Body fat'))
    expect(text(host, '[data-today]')).toBe('Nothing from today is counted yet.')
    act(() => { while (mounted.length) mounted.pop().unmount() })
    scanned({ today: true })
    host = render()
    press(tab(host, 'Body fat'))
    expect(text(host, '[data-today]')).toBe('Today’s training is counted.')
  })
  it('a lb profile: the weight estimate and its working are in lb', () => {
    const S = scanned({ unit: 'lb' })
    const g = goalPaths(S, { now: NOW }).find(x => x.metric === 'weight')
    const host = render()
    expect(text(host, '.tp-v')).toBe(g.estimate.value.toFixed(1) + 'lb est.')
    expect(text(host, '[data-step="scan"] .tp-cp-v')).toBe((Math.round(84.6 / 0.45359237 * 10) / 10).toFixed(1) + ' lb')
    expect(all(host, '[data-how] [data-step] .tp-cp-v').slice(1, -1).every(v => / lb$/.test(v))).toBe(true)
  })
  it('a past checkpoint with nothing measured near it stays not measured', () => {
    scanned()
    const host = render()
    press(tab(host, 'Muscle'))
    expect(text(host, '[data-checkpoint="2026-12-31"] .tp-cp-got')).toBe('not measured')
  })
  it('the compact card: the estimated value carries est., and the state is the entry\'s', () => {
    const S = scanned({ weighToday: true })
    const paths = goalPaths(S, { now: NOW })
    const host = document.createElement('div'); document.body.appendChild(host)
    const root = createRoot(host); mounted.push(root)
    act(() => root.render(<MemoryRouter><TargetsCard S={S} /></MemoryRouter>))
    const row = m => host.querySelector(`[data-metric="${m}"]`)
    expect(text(row('pbf'), '.tg-est')).toBe(' est.')
    expect(row('weight').querySelector('.tg-est')).toBeNull()
    // set after the last scan, it would need one; the estimate on its path decides instead
    const pbf = paths.find(p => p.metric === 'pbf')
    expect(pbf.stateEstimated).toBe(true)
    expect(text(row('pbf'), '.tg-row-s')).toBe(pbf.state === 'behind' ? 'Behind' : 'On track')
  })
})
