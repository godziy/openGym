// @vitest-environment happy-dom
/* The weekly review on Home: folded and open, its three figures, an earlier week in its sheet,
 * nothing at all without a review, and the assistant's text always shown as text. The figures
 * are lib/week-review.js's (weekFigures) and tested there; this is the card around them. The
 * lifter and the reviews are made up.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ nav: vi.fn() }))
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal()), useNavigate: () => mocks.nav }))
vi.mock('../lib/api.js', async importOriginal => ({ ...(await importOriginal()), api: vi.fn(() => Promise.reject(new Error('offline'))), beacon: vi.fn() }))

import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { saveReview } from '../lib/week-review.js'
import { setGoal } from '../lib/body-goals.js'
import WeekReviewCard from './WeekReview.jsx'

// Saturday morning: this week is Monday 23 to Sunday 29 November.
const NOW = new Date('2026-11-28T09:00:00').getTime()
const at = (d, h = 7) => new Date(d + `T0${h}:00:00`).getTime()
const sets = n => Array.from({ length: n }, () => ({ w: 60, r: 8, done: true }))
const session = (id, d, n) => ({ id, d, start: at(d), end: at(d, 8), name: 'Full body', entries: [{ id: '0025', sets: [{ w: 40, r: 10, done: true, warmup: true }, ...sets(n)] }] })

const clone = v => JSON.parse(JSON.stringify(v))
const mounted = []
function render(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(el))
  return host
}
const text = (host, sel) => host.querySelector(sel)?.textContent || ''
const all = (host, sel) => [...host.querySelectorAll(sel)].map(e => e.textContent)
const press = el => act(() => { el.click() })

const REVIEW = {
  headline: 'Three sessions and the weight moving the right way.',
  changed: ['Every session had its full number of sets.', 'Two more working sets than the week before.'],
  next: ['Keep the three days.', 'Add a fourth short session if the week allows.'],
  goals: ['Body weight to 78 kg: on track.'],
}
function profile({ goal = true, reviews = [['this', REVIEW]] } = {}) {
  const S = Object.assign(clone(DEF), {
    unit: 'kg', weekStart: 1, measurements: [],
    // last week two sessions of five working sets, this week three of four
    workouts: [session('a', '2026-11-17', 5), session('b', '2026-11-19', 5), session('c', '2026-11-23', 4), session('d', '2026-11-25', 4), session('e', '2026-11-27', 4)],
    bodyweight: [{ d: '2026-11-16', w: 81.2 }, { d: '2026-11-20', w: 80.8 }, { d: '2026-11-24', w: 80.2 }, { d: '2026-11-27', w: 79.8 }],
  })
  if (goal) expect(setGoal(S, { metric: 'weight', target: 78, by: '2027-02-01' }, { now: at('2026-11-16', 8) }).goal).toBeTruthy()
  reviews.forEach(([week, r], n) => expect(saveReview(S, week, r, { now: NOW - n * 1000 }).review).toBeTruthy())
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

describe('Weekly review on Home', () => {
  it('nothing at all without a review', () => {
    const host = render(<WeekReviewCard S={profile({ reviews: [] })} />)
    expect(host.innerHTML).toBe('')
  })
  it('folded: the week, the headline, the three figures and what changed, and who wrote it', () => {
    const host = render(<WeekReviewCard S={profile()} />)
    expect(text(host, '.wr-by')).toMatch(/^Weekly review · /)
    expect(text(host, '.wr-h')).toBe(REVIEW.headline)
    expect(all(host, '.wr-kl')).toEqual(['Sessions', 'Working sets', 'Avg weight'])
    expect(all(host, '.wr-kv')).toEqual(['3', '12', '80 kg'])
    expect(all(host, '.wr-kd')).toEqual(['2 last week', '+2', '−1 kg'])
    expect(all(host, '.wr-list li')).toEqual(REVIEW.changed)
    expect(host.textContent).not.toContain('Next week')
    expect(text(host, '.wr-foot span')).toMatch(/^Written by Claude · /)
    expect(text(host, '.wr-toggle')).toBe('Show all')
  })
  it('colours only a change that is better or worse: the weight toward its goal is better, the sets stay grey', () => {
    const host = render(<WeekReviewCard S={profile()} />)
    const [sessions, sets, weight] = host.querySelectorAll('.wr-kd')
    expect(sessions.className).toContain('bs-flat')
    expect(sets.className).toContain('bs-flat')
    expect(weight.className).toContain('bs-good')
  })
  it('with no weight goal, the weight change is grey too', () => {
    const host = render(<WeekReviewCard S={profile({ goal: false })} />)
    expect(host.querySelectorAll('.wr-kd')[2].className).toContain('bs-flat')
  })
  it('Show all opens next week and the goal lines, Show less folds them again', async () => {
    const host = render(<WeekReviewCard S={profile()} />)
    await press(host.querySelector('.wr-toggle'))
    expect(host.querySelector('.wr-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(text(host, '.wr-toggle')).toBe('Show less')
    expect(all(host, '.wr-list.next li')).toEqual(REVIEW.next)
    expect(all(host, '.wr-goal')).toEqual(REVIEW.goals)
    await press(host.querySelector('.wr-toggle'))
    expect(host.querySelector('.wr-list.next')).toBeNull()
  })
  it('a goal line opens Targets, from the card and from an earlier week\'s sheet', async () => {
    const S = profile({ reviews: [['this', REVIEW], ['2026-11-16', { ...REVIEW, headline: 'The week before.' }]] })
    const host = render(<WeekReviewCard S={S} />)
    await press(host.querySelector('.wr-toggle'))
    await press(host.querySelector('.wr-goal'))
    expect(mocks.nav).toHaveBeenCalledWith('/targets', { state: { from: '/home' } })
    mocks.nav.mockClear()
    await press(host.querySelector('.wr-prev'))
    const sheet = useUI.getState().sheets.at(-1)
    const close = vi.fn()
    const opened = render(sheet.render(close))
    await press(opened.querySelector('.wr-goal'))
    expect(close).toHaveBeenCalled()
    expect(mocks.nav).toHaveBeenCalledWith('/targets', { state: { from: '/home' } })
  })
  it('the earlier weeks under it, three at most, each opening in a sheet', async () => {
    const weeks = ['2026-11-16', '2026-11-09', '2026-11-02', '2026-10-26']
    const S = profile({ reviews: [['this', REVIEW], ...weeks.map((w, n) => [w, { headline: `Week ${n + 1} back`, changed: ['A line.'], next: [`Plan ${n + 1}.`] }])] })
    const host = render(<WeekReviewCard S={S} />)
    expect(all(host, '.wr-prev-h')).toEqual(['Week 1 back', 'Week 2 back', 'Week 3 back'])
    await press(host.querySelectorAll('.wr-prev')[0])
    const sheet = useUI.getState().sheets.at(-1)
    expect(sheet).toBeTruthy()
    const opened = render(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
    expect(text(opened, 'h3')).toBe('Weekly review')
    expect(text(opened, '.wr-h')).toBe('Week 1 back')
    // the sheet shows the whole review, next week included
    expect(all(opened, '.wr-list.next li')).toEqual(['Plan 1.'])
    expect(all(opened, '.wr-kv')[0]).toBe('2')
  })
  it('the assistant\'s text is text: markup in it is shown, never made', () => {
    const S = profile({ reviews: [['this', { headline: 'Legs <b>twice</b> <img src=x onerror=alert(1)>', changed: ['<i>Two</i> records'], next: ['<script>x</script>'] }]] })
    const host = render(<WeekReviewCard S={S} />)
    expect(text(host, '.wr-h')).toBe('Legs <b>twice</b> <img src=x onerror=alert(1)>')
    expect(host.querySelector('.wr-h b, .wr-h img, .wr-list i:not([aria-hidden])')).toBeNull()
    expect(all(host, '.wr-list li')).toEqual(['<i>Two</i> records'])
  })
  it('switched off on Home: nothing', () => {
    const S = profile()
    const host = render(<WeekReviewCard S={{ ...S, homeWeekReview: false }} />)
    expect(host.innerHTML).toBe('')
  })
})
