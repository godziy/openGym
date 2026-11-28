// @vitest-environment happy-dom
/* The Targets card on the Body composition screen: where it sits, what it says with and without
 * goals, and that it opens the Targets screen. What each target works out to is
 * lib/goal-path.js's and the screen's own (Targets.test.jsx). The people are made up.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ nav: vi.fn() }))
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal()), useNavigate: () => mocks.nav }))
vi.mock('../lib/api.js', async importOriginal => ({ ...(await importOriginal()), api: vi.fn(() => Promise.reject(new Error('offline'))), beacon: vi.fn() }))

import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { parseInbodyCsv, importInbody } from '../lib/inbody.js'
import { setGoal } from '../lib/body-goals.js'
import BodyComposition from './BodyComposition.jsx'
import TargetsCard from '../components/BodyTargets.jsx'

const HEAD = 'Date,Measurement device.,Weight(kg),Skeletal Muscle Mass(kg),Soft Lean Mass(kg),Body Fat Mass(kg),BMI(kg/m²),Percent Body Fat(%),InBody Score,Right Arm Lean Mass(kg),Left Arm Lean Mass(kg),Trunk Lean Mass(kg),Right Leg Lean Mass(kg),Left leg Lean Mass(kg),Right Arm Fat Mass(kg),Left Arm Fat Mass(kg),Trunk Fat Mass(kg),Right Leg Fat Mass(kg),Left Leg Fat Mass(kg),Visceral Fat Level(Level),Total Body Water(L),Upper-Lower,Upper,Lower,Protein(kg),Mineral(kg),SMI(kg/m²)'
const OLD = '20260105183000,270,71.5,29.2,-,16.3,23.6,22.8,74.0,3.00,2.95,23.6,8.30,8.35,1.0,1.0,8.1,2.6,2.6,6.0,40.4,0,0,0,11.0,3.80,7.7'
const NEW = '20260310071500,270,70.0,30.0,-,14.0,23.1,20.0,78.0,3.10,3.00,24.0,8.50,8.40,0.8,0.9,7.0,2.3,2.4,5.0,41.0,1,0,0,11.2,3.80,7.9'
const NOW = new Date('2026-03-20T10:00:00').getTime()

const clone = v => JSON.parse(JSON.stringify(v))
const mounted = []
function render(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(<MemoryRouter>{el}</MemoryRouter>))
  return host
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
const text = (host, sel) => host.querySelector(sel)?.textContent || ''
const all = (host, sel) => [...host.querySelectorAll(sel)].map(e => e.textContent)
const before = (a, b) => !!(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

function seed({ rows = [], goals = [], bodyweight = [], at = NOW } = {}) {
  const S = Object.assign(clone(DEF), { unit: 'kg', measurements: [], bodyweight })
  if (rows.length) importInbody(S, parseInbodyCsv([HEAD, ...rows].join('\n'), { now: NOW }).scans, { now: NOW })
  for (const g of goals) expect(setGoal(S, g, { now: at }).goal).toBeTruthy()
  useStore.setState({ S, user: null })
  return S
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  localStorage.clear()
  window.matchMedia = q => ({ matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  useUI.setState({ sheets: [], toastMsg: null })
  mocks.nav.mockClear()
})
afterEach(() => {
  act(() => { while (mounted.length) mounted.pop().unmount() })
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Targets card on the Body composition screen', () => {
  it('sits under the scan summary and above By body part, and opens Targets', async () => {
    seed({ rows: [NEW, OLD], goals: [{ metric: 'pbf', target: 16, by: '2026-07-01' }], at: new Date('2026-03-12T10:00:00').getTime() })
    const host = render(<BodyComposition />)
    await settle()
    const card = host.querySelector('[data-targets-card]')
    expect(before(host.querySelector('.bc-hero'), card)).toBe(true)
    expect(before(card, host.querySelector('.bc-figcard'))).toBe(true)
    expect(host.querySelectorAll('[data-targets-card]')).toHaveLength(1)
    act(() => card.click())
    expect(mocks.nav).toHaveBeenCalledWith('/targets', { state: { from: '/body-composition' } })
  })
  it('without goals: the title and how to set one, and it still opens Targets', async () => {
    seed({ rows: [NEW, OLD] })
    const host = render(<BodyComposition />)
    await settle()
    const card = host.querySelector('[data-targets-card]')
    expect(text(host, '[data-targets-card] h2')).toBe('Targets')
    expect(text(host, '.tg-hint')).toMatch(/tell Claude/)
    expect(card.querySelector('.tg-row')).toBeNull()
    act(() => card.click())
    expect(mocks.nav).toHaveBeenCalledWith('/targets', { state: { from: '/body-composition' } })
  })
  it('a weight goal shows before the first scan, above No scans yet', async () => {
    seed({ bodyweight: [{ d: '2026-03-01', w: 82 }, { d: '2026-03-18', w: 81.2 }], goals: [{ metric: 'weight', target: 78, by: '2026-06-01' }] })
    const host = render(<BodyComposition />)
    await settle()
    const card = host.querySelector('[data-targets-card]')
    expect(before(card, [...host.querySelectorAll('.card h2')].find(h => h.textContent === 'No scans yet'))).toBe(true)
    expect(all(host, '.tg-row-n b')).toEqual(['Body weight'])
  })
  it('the long names are cut down in the card\'s rows', async () => {
    seed({ rows: [NEW, OLD], goals: [{ metric: 'smm', target: 32, by: '2026-07-01' }, { metric: 'fat', target: 12, by: '2026-07-01' }], at: new Date('2026-03-12T10:00:00').getTime() })
    const host = render(<BodyComposition />)
    await settle()
    expect(all(host, '.tg-row-n b')).toEqual(['Muscle', 'Fat mass'])
  })
  it('the estimate shows on the Targets card only: the scan cards keep what was measured', async () => {
    seed({ rows: [NEW, OLD], goals: [{ metric: 'pbf', target: 16, by: '2026-07-01' }], at: new Date('2026-03-12T10:00:00').getTime() })
    const host = render(<BodyComposition />)
    await settle()
    expect(host.querySelector('[data-targets-card] .tg-est')).not.toBeNull()
    expect(all(host, '.bs-fig-v')).toEqual(['70.0', '30.0', '20.0'])
    const card = host.querySelector('[data-targets-card]')
    card.remove()
    expect(host.textContent).not.toMatch(/\best\.|[Ee]stimat/)
  })
  it('no scans and no goals: no Targets card', async () => {
    seed()
    const host = render(<BodyComposition />)
    await settle()
    expect(host.querySelector('[data-targets-card]')).toBeNull()
  })
})

describe('the card itself', () => {
  // Set on 1 March from a weigh-in of 82 kg, aiming at 78 kg by 1 June; 81.2 kg on the 18th.
  const S = () => seed({ bodyweight: [{ d: '2026-03-01', w: 82 }, { d: '2026-03-18', w: 81.2 }], goals: [{ metric: 'weight', target: 78, by: '2026-06-01' }], at: new Date('2026-03-01T10:00:00').getTime() })
  it('one row per target: the value, the target, the state and a track whose fill is progress and tick is today\'s plan', () => {
    const host = render(<TargetsCard S={S()} />)
    expect(text(host, '.tg-row-n')).toBe('Body weight 81.2 kg → 78 kg')
    expect(text(host, '.tg-row-s')).toBe('On track')
    expect(host.querySelector('.tg-row-s').className).toContain('bs-good')
    // 0.8 of the 4 kg is 20%; 19 of the 92 days is 21%
    expect(host.querySelector('.tg-mini i').style.width).toBe('20%')
    expect(host.querySelector('.tg-mini u').style.left).toBe('21%')
    expect(host.querySelector('.tg-mini').getAttribute('dir')).toBe('ltr')
    expect(text(host, '.tg-top-s')).toBe('1 of 1 on their path')
  })
})
