import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../test/msw'
import { chapteredWorld, doc, job, setupWorld, version } from './library.mocks'
import { NewVersionPage } from './NewVersionPage'
import { intervals } from './strings'
import { SubjectPage } from './SubjectPage'

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.search}</p>
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/library/:subjectId"
          element={
            <>
              <SubjectPage />
              <Where />
            </>
          }
        />
        <Route path="/library/:subjectId/documents/:documentId/new-version" element={<NewVersionPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

const original = intervals.jobs
beforeEach(() => {
  intervals.jobs = 20
})
afterEach(() => {
  intervals.jobs = original
})

describe('SubjectPage: after an import', () => {
  it('follows the import task from ?job= and keeps the chapter', async () => {
    chapteredWorld({
      jobs: [],
      jobPolls: [job({ id: 7, kind: 'questions.import', status: 'running', steps_done: 0, steps_total: 2 })],
    })
    renderAt('/library/1?chapter=2&job=7')
    expect(await screen.findByText('Importing questions: step 0 of 2')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('where').textContent).not.toContain('job='))
    expect(screen.getByTestId('where').textContent).toContain('chapter=2')
  })

  it('links to the import page from the chapter shown', async () => {
    chapteredWorld()
    renderAt('/library/1?chapter=2')
    expect(await screen.findByRole('link', { name: 'Import questions and answers' })).toHaveAttribute(
      'href',
      '/library/1/import-questions?chapter=2',
    )
  })

  it('opens a Q&A set without a Replace entry', async () => {
    const set = doc({ id: 2, title: 'Zestaw', kind: 'qa', latest_version: version({ id: 20 }) })
    setupWorld({ documents: [set] })
    server.use(
      http.get('/api/documents/2', () => HttpResponse.json({ ...set, versions: [set.latest_version] })),
    )
    renderAt('/library/1?document=2')
    expect(await screen.findByText('Version 1 of 1')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Replace with a new version' })).toBeNull()
  })
})

describe('NewVersionPage: a Q&A set', () => {
  it('explains that a set cannot be replaced and offers no file field', async () => {
    const set = doc({ id: 5, title: 'Zestaw', kind: 'qa', latest_version: version({ id: 50 }) })
    setupWorld({ documents: [set] })
    server.use(
      http.get('/api/documents/5', () => HttpResponse.json({ ...set, versions: [set.latest_version] })),
    )
    renderAt('/library/1/documents/5/new-version')
    expect(
      await screen.findByText(
        'An imported set of questions and answers cannot be replaced. Import the new file as a new set.',
      ),
    ).toBeInTheDocument()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(document.querySelector('.drop')).toBeNull()
  })
})
