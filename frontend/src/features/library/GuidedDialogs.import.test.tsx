import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../test/msw'
import type { Job } from './api'
import { offersDialog, practiceHref } from './GuidedDialogs'
import { job } from './library.mocks'
import { LiveJobsCard } from './LiveJobsCard'
import { intervals } from './strings'

const original = { ...intervals }
beforeEach(() => {
  intervals.jobs = 20
  intervals.endedTask = 150
  localStorage.clear()
})
afterEach(() => Object.assign(intervals, original))

const importing = job({
  id: 9,
  kind: 'questions.import',
  subject_id: 1,
  document_version_id: 40,
  document_title: 'Zestaw ateński',
  subject_name: 'Historia',
  chapter_id: 2,
  steps_total: 2,
  steps_done: 1,
})

function serve(live: () => Job[], byId: Record<number, Job>) {
  server.use(
    http.get('/api/jobs', () => HttpResponse.json(live())),
    http.get('/api/jobs/:id', ({ params }) => HttpResponse.json(byId[Number(params.id)])),
  )
}

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname + location.search}</p>
}

function renderCard() {
  return render(
    <MemoryRouter initialEntries={['/library']}>
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
      <LiveJobsCard />
    </MemoryRouter>,
  )
}

describe('Guided dialogs: an import', () => {
  it('is offered for a done or partial import, not a failed one', () => {
    expect(offersDialog({ ...importing, status: 'done' })).toBe(true)
    expect(offersDialog({ ...importing, status: 'partial' })).toBe(true)
    expect(offersDialog({ ...importing, status: 'failed' })).toBe(false)
  })

  it('offers to review the questions or start a round', async () => {
    let live = [importing]
    serve(() => live, { 9: { ...importing, status: 'done', steps_done: 2 } })
    renderCard()
    await screen.findByText('1 of 2')
    live = []
    const dialog = await screen.findByRole('dialog', { name: 'Questions imported' })
    expect(within(dialog).getByText('Zestaw ateński')).toBeInTheDocument()
    expect(within(dialog).getByText('Review them, or start a round.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Not now' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Start a round' })).toHaveClass('primary')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Review questions' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/library/1/questions')
  })

  it('Start a round goes to the practice setup of the subject and chapter', async () => {
    let live = [importing]
    const ended = { ...importing, status: 'partial' as const }
    serve(() => live, { 9: ended })
    renderCard()
    await screen.findByText('1 of 2')
    live = []
    await userEvent.click(await screen.findByRole('button', { name: 'Start a round' }))
    expect(screen.getByTestId('where')).toHaveTextContent(practiceHref(ended))
  })
})
