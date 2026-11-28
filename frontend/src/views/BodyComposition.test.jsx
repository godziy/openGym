// @vitest-environment happy-dom
/* Body composition, used the way a person uses it: import the device's file, read the scan,
 * step to the one before, look at a body part, delete a scan. The numbers themselves are
 * lib/inbody.js's and tested there; this is the screen around them. The people are made up.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', async importOriginal => ({ ...(await importOriginal()), api: vi.fn(() => Promise.reject(new Error('offline'))), beacon: vi.fn() }))

import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { parseInbodyCsv, importInbody } from '../lib/inbody.js'
import BodyComposition from './BodyComposition.jsx'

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
const press = el => act(() => { el.click() })
const toast = () => useUI.getState().toastMsg
const scansIn = () => useStore.getState().S.measurements.filter(e => e.scan)

function seed(rows = []) {
  const S = Object.assign(clone(DEF), { unit: 'kg', measurements: [], bodyweight: [] })
  if (rows.length) importInbody(S, parseInbodyCsv([HEAD, ...rows].join('\n'), { now: NOW }).scans, { now: NOW })
  useStore.setState({ S, user: null })
}
async function choose(host, body) {
  const input = host.querySelector('[data-inbody-input]')
  Object.defineProperty(input, 'files', { configurable: true, value: [{ text: () => Promise.resolve(body) }] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  // Less motion: every figure is its finished value at once, which is what this file reads.
  window.matchMedia = q => ({ matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  useUI.setState({ sheets: [], toastMsg: null })
})
afterEach(() => {
  act(() => { while (mounted.length) mounted.pop().unmount() })
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('Body composition: no scans yet', () => {
  it('says how to get the file and imports it', async () => {
    seed()
    const host = render(<BodyComposition />)
    expect(host.textContent).toContain('No scans yet')
    await choose(host, [HEAD, NEW, OLD].join('\n'))
    expect(toast()).toBe('2 scans imported')
    expect(scansIn()).toHaveLength(2)
    expect(useStore.getState().S.bodyweight.map(b => b.w)).toEqual([71.5, 70])
    expect(text(host, '.bs-ring-v')).toBe('78')
  })
  it('turns away a file that is not an InBody export and saves nothing', async () => {
    seed()
    const host = render(<BodyComposition />)
    await choose(host, 'date,weight\n2026-03-10,70\n')
    expect(toast()).toMatch(/not an InBody file/)
    expect(scansIn()).toHaveLength(0)
  })
})

describe('Body composition: reading the scans', () => {
  it('leads with the latest scan against the one before', async () => {
    seed([NEW, OLD])
    const host = render(<BodyComposition />)
    await settle()
    expect(text(host, '.bs-ring-v')).toBe('78')
    expect(all(host, '.bs-fig')).toEqual(['Body weight70.0kg−1.5', 'Muscle30.0kg+0.8', 'Body fat20.0%−2.8'])
    expect(text(host, '.bs-finding')).toMatch(/weight is down 1\.5 kg, muscle is \+0\.8 kg and fat is −2\.3 kg\./)
    expect(host.querySelector('.bs-fig .bs-good')).not.toBeNull()
    expect(text(host, '.bc-switch-s')).toMatch(/^Compared with /)
    // the parts add up to the weight, so the bar is drawn
    expect(all(host, '.bc-leg-v')).toEqual(['41.0 L', '11.2 kg', '3.80 kg', '14.0 kg'])
  })
  it('steps to the older scan, which has nothing before it', async () => {
    seed([NEW, OLD])
    const host = render(<BodyComposition />)
    await settle()
    await press(host.querySelector('[aria-label="Older scan"]'))
    expect(text(host, '.bs-ring-v')).toBe('74')
    expect(text(host, '.bc-switch-s')).toBe('Your first scan')
    expect(text(host, '.bs-finding')).toMatch(/first scan on file/)
    expect(host.querySelector('[aria-label="Older scan"]').disabled).toBe(true)
    await press(host.querySelector('[aria-label="Newer scan"]'))
    expect(text(host, '.bs-ring-v')).toBe('78')
  })
  it('puts the five parts on the figure and shows the one chosen, lean or fat', async () => {
    seed([NEW, OLD])
    const host = render(<BodyComposition />)
    await settle()
    expect(host.querySelectorAll('.bc-sg')).toHaveLength(5)
    expect(host.querySelectorAll('.bc-sg path').length).toBeGreaterThan(20)
    expect(all(host, '.bc-call-n')).toEqual(['Right arm', 'Right leg', 'Left arm', 'Left leg', 'Trunk'])
    expect(text(host, '.bc-detail-h b')).toBe('Trunk')
    await press([...host.querySelectorAll('.bc-call')].find(b => b.textContent.startsWith('Right arm')))
    expect(text(host, '.bc-detail-h b')).toBe('Right arm')
    expect(all(host, '.bc-two-v')).toEqual(['3.10 kg', '0.8 kg'])
    await press([...host.querySelectorAll('.bc-mode button')].find(b => b.textContent === 'Fat'))
    expect(text(host, '.bc-call.arm .bc-call-v')).toBe('0.8kg')
    expect(all(host, '.bc-sym-t')).toEqual(['Right +0.10 kg (3.3%)', 'Right +0.10 kg (1.2%)'])
  })
  it('lists every value the file has, and the fields it leaves empty apart', async () => {
    seed([NEW, OLD])
    const host = render(<BodyComposition />)
    await settle()
    const names = all(host, '.bc-row-n')
    for (const n of ['Body weight', 'Skeletal muscle mass', 'Body fat mass', 'Percent body fat', 'Fat-free masscalculated', 'Total body water', 'Protein', 'Mineral', 'InBody score', 'BMI', 'Visceral fat level', 'Muscle to fat ratiocalculated']) expect(names).toContain(n)
    expect(names).not.toContain('Soft lean mass')
    expect(host.textContent).toContain('InBody range for men: 10 to 20%')
    await press(host.querySelector('.bc-nav'))
    expect(text(host, '.bc-miss')).toContain('Soft lean mass')
    // the trend of muscle against fat is offered first, and a single value can be picked
    expect(all(host, '.bc-chip')[0]).toBe('Muscle and fat')
    await press([...host.querySelectorAll('.bc-chip')].find(b => b.textContent === 'Score'))
    expect(all(host, '.bc-strip-v')).toEqual(['74', '78', '+4'])
  })
  it('a profile with the female figure reads the women\'s range', async () => {
    seed([NEW, OLD])
    useStore.setState({ S: { ...useStore.getState().S, body: 'female' } })
    const host = render(<BodyComposition />)
    await settle()
    expect(host.textContent).toContain('InBody range for women: 18 to 28%')
  })
  it('deletes a scan after asking, and keeps its weigh-in', async () => {
    seed([NEW, OLD])
    const host = render(<BodyComposition />)
    await settle()
    await press(host.querySelector('.bc-hrow-del'))
    const sheet = useUI.getState().sheets.at(-1)
    expect(sheet).toBeTruthy()
    const dialog = render(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
    await press([...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === 'Delete'))
    expect(scansIn().map(e => e.d)).toEqual(['2026-01-05'])
    expect(useStore.getState().S.bodyweight).toHaveLength(2)
    expect(toast()).toBe('Scan deleted')
  })
})
