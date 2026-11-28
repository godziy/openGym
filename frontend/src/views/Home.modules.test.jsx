// @vitest-environment happy-dom
// Settings → Modules on Home: a module switched off takes its cards with it, and brings them
// back when it is on again. Visibility only; what the cards do is their own tests'.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore } from '../store/useStore.js'
import { presetModules } from '../lib/modules.js'
import Home from './Home.jsx'

const mocks = vi.hoisted(() => ({ nav: vi.fn() }))
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.nav }))
vi.mock('../sheets.jsx', () => ({
  starterPlanSheet: vi.fn(), bwSheet: vi.fn(), goalSheet: vi.fn(), dayOverrideSheet: vi.fn(),
  calendarSheet: vi.fn(), startFlow: vi.fn(), bwDeltaColor: () => '', weighInsSheet: vi.fn(),
}))

let host, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const today = new Date().toISOString().slice(0, 10)
const mountWith = (modules, extra = {}) => {
  useStore.setState(s => ({
    S: { ...s.S, routines: [{ id: 'r1', name: 'Push', ex: [] }], workouts: [{ id: 'w1', d: today, start: Date.now() - 4e6, end: Date.now() - 3e6, entries: [] }],
      bodyweight: [{ d: today, w: 80, t: Date.now() }], dayPlan: {}, week: {}, active: null, modules, homeMuscleSets: false, ...extra },
    user: null,
  }))
  act(() => root.render(<Home />))
}
const heads = () => [...host.querySelectorAll('.card-head-title')].map(el => el.textContent)

describe('Home follows the modules', () => {
  it('Everything: the weight card, the check-in and the streak are there', () => {
    mountWith(undefined)
    expect(heads()).toContain('Body weight')
    expect(heads()).toContain('Check in')
    expect(heads().some(h => /week streak/.test(h))).toBe(true)
  })

  it('Just training: none of them, and the week strip and today row stay', () => {
    mountWith(presetModules('training'))
    expect(heads()).not.toContain('Body weight')
    expect(heads()).not.toContain('Check in')
    expect(heads().some(h => /week streak/.test(h))).toBe(false)
    expect(host.querySelector('[data-tour="today"]')).toBeTruthy()
    expect(host.querySelector('.week')).toBeTruthy()
  })

  it('one module at a time, and back on brings it back', () => {
    mountWith({ body: false })
    expect(heads()).not.toContain('Body weight')
    expect(heads()).toContain('Check in')
    mountWith({ body: true, checkin: false })
    expect(heads()).toContain('Body weight')
    expect(heads()).not.toContain('Check in')
  })

  it('the weekly review: only with a review, right under today, and its own switch hides it', () => {
    const week = '2026-11-23'
    const weekReviews = { [week]: { at: Date.now(), by: 'claude', headline: 'A steady week.', changed: ['Three sessions.'], next: ['Same again.'], _ts: 1 } }
    mountWith(undefined)
    expect(host.querySelector('[data-week-review]')).toBeNull()
    mountWith(undefined, { weekReviews })
    const review = host.querySelector('[data-week-review]')
    expect(review).toBeTruthy()
    // under today, with the Targets card (always there with the body module on) in between
    expect(review.previousElementSibling.matches('[data-targets-card]')).toBe(true)
    expect(review.previousElementSibling.previousElementSibling.querySelector('[data-tour="today"]')).toBeTruthy()
    const challenges = host.querySelector('[data-challenges]')
    if (challenges) expect(review.compareDocumentPosition(challenges) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // the review is the assistant's, not a module's: a small preset keeps it
    mountWith(presetModules('training'), { weekReviews })
    expect(host.querySelector('[data-week-review]')).toBeTruthy()
    mountWith(undefined, { weekReviews, homeWeekReview: false })
    expect(host.querySelector('[data-week-review]')).toBeNull()
  })

  it('the Targets card: right under today and above the review, with or without a target; its switch and Body hide it', () => {
    const weekReviews = { '2026-11-23': { at: Date.now(), by: 'claude', headline: 'A steady week.', changed: ['Three sessions.'], next: ['Same again.'], _ts: 1 } }
    // no target: the compact card with how to set one, and it still opens Targets
    mountWith(undefined, { weekReviews, targetW: null, bodyGoals: {}, homeWeekReview: true })
    const hint = host.querySelector('[data-targets-card]')
    expect(hint.querySelector('.tg-hint').textContent).toMatch(/tell Claude/)
    expect(hint.querySelector('.tg-row')).toBeNull()
    mocks.nav.mockClear()
    act(() => hint.click())
    expect(mocks.nav).toHaveBeenCalledWith('/targets', { state: { from: '/home' } })
    mountWith(undefined, { weekReviews, targetW: 76, homeWeekReview: true })
    const targets = host.querySelector('[data-targets-card]')
    expect(targets.querySelector('.tg-row-n b').textContent).toBe('Body weight')
    expect(targets.previousElementSibling.querySelector('[data-tour="today"]')).toBeTruthy()
    expect(targets.nextElementSibling.matches('[data-week-review]')).toBe(true)
    mocks.nav.mockClear()
    act(() => targets.click())
    expect(mocks.nav).toHaveBeenCalledWith('/targets', { state: { from: '/home' } })
    mountWith(undefined, { targetW: 76, homeTargets: false })
    expect(host.querySelector('[data-targets-card]')).toBeNull()
    mountWith({ body: false }, { targetW: 76 })
    expect(host.querySelector('[data-targets-card]')).toBeNull()
  })

  it('the old check-in switch still hides its card until Modules decides', () => {
    mountWith(undefined, { checkIn: false })
    expect(heads()).not.toContain('Check in')
    mountWith({ checkin: true }, { checkIn: false })
    expect(heads()).toContain('Check in')
  })
})
