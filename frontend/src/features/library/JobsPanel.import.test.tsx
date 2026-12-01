import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Job } from './api'
import { JobsPanel } from './JobsPanel'
import { job } from './library.mocks'

const summary = {
  saved: 5,
  needs_review: 1,
  problem_rows: [4],
  duplicate_rows: [3, 7],
  fallback_rows: [2],
  missing_rows: [9],
  pending_rows: [],
}

const imported = (patch: Partial<Job> = {}) =>
  job({ id: 3, kind: 'questions.import', status: 'done', steps_total: 2, steps_done: 2, summary, ...patch })

const renderPanel = (jobs: Job[]) => render(<JobsPanel jobs={jobs} onResume={async () => {}} />)

describe('JobsPanel: an import', () => {
  it('shows what was imported and which rows were skipped', () => {
    renderPanel([imported()])
    expect(screen.getByText('Importing questions')).toBeInTheDocument()
    expect(screen.getByText('Imported 5 questions; 1 need review.')).toBeInTheDocument()
    expect(screen.getByText('Skipped rows: 3, 4, 7, 9.')).toBeInTheDocument()
  })

  it('shows the same lines when partly done', () => {
    renderPanel([imported({ status: 'partial' })])
    expect(screen.getByText('Imported 5 questions; 1 need review.')).toBeInTheDocument()
    expect(screen.getByText('Skipped rows: 3, 4, 7, 9.')).toBeInTheDocument()
  })

  it('leaves out the skipped line when nothing was skipped', () => {
    renderPanel([
      imported({ summary: { ...summary, problem_rows: [], duplicate_rows: [], missing_rows: [] } }),
    ])
    expect(screen.getByText('Imported 5 questions; 1 need review.')).toBeInTheDocument()
    expect(screen.queryByText(/Skipped rows/)).toBeNull()
  })

  it('a failed import says what Resume would still import', () => {
    renderPanel([
      imported({
        status: 'failed',
        resumable: true,
        error_message: 'The provider is busy.',
        summary: { ...summary, pending_rows: [10, 11, 12, 13, 14, 15, 16, 17] },
      }),
    ])
    expect(screen.getByText('The provider is busy.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
    expect(screen.getByText('Imported 5 questions; 1 need review.')).toBeInTheDocument()
    expect(screen.getByText('Skipped rows: 3, 4, 7, 9.')).toBeInTheDocument()
    expect(screen.getByText('8 questions are not imported yet. Resume to finish.')).toBeInTheDocument()
  })

  it('a running import and another kind show none of it', () => {
    renderPanel([
      imported({ status: 'running', steps_done: 1 }),
      job({ id: 4, kind: 'questions.generate', status: 'done', summary }),
    ])
    expect(screen.queryByText(/^Imported /)).toBeNull()
    expect(screen.queryByText(/Skipped rows/)).toBeNull()
    expect(screen.queryByText(/not imported yet/)).toBeNull()
  })
})
