import { render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { extractionEstimate } from '../costs/costs.mocks'
import { server } from '../../test/msw'
import type { Document } from './api'
import { DocumentsPanel } from './DocumentsPanel'
import { doc, version } from './library.mocks'

const book = doc({
  id: 1,
  title: 'Ateny',
  latest_version: version({ id: 10, topics_extracted_at: '2026-10-20T10:00:00', questions_generated_at: null, topic_count: 2 }),
})
const set = doc({
  id: 2,
  title: 'Zestaw pytań',
  kind: 'qa',
  latest_version: version({ id: 20, filename: 'zestaw.csv', passage_count: 3, topics_extracted_at: null }),
})

function renderPanel(documents: Document[], importHref?: string) {
  const estimates: string[] = []
  server.use(
    http.get('/api/costs/estimate/extraction', ({ request }) => {
      estimates.push(new URL(request.url).search)
      return HttpResponse.json(extractionEstimate)
    }),
  )
  render(
    <MemoryRouter>
      <DocumentsPanel
        documents={documents}
        jobs={[]}
        selected={null}
        canRun
        uploading={false}
        uploadError={null}
        onFile={() => {}}
        onOpen={() => {}}
        onExtract={() => {}}
        chapterField={{ value: '', onChange: () => {}, names: [], defaultChapter: null }}
        onMove={() => {}}
        generateHref={() => '/generate'}
        replaceHref={(id) => `/library/1/documents/${id}/new-version`}
        importHref={importHref}
      />
    </MemoryRouter>,
  )
  return estimates
}

const rowOf = (title: string) => screen.getByText(title).closest('li') as HTMLElement

describe('DocumentsPanel: a Q&A set', () => {
  it('shows the set without the book actions', async () => {
    const unextracted = doc({ id: 3, title: 'Sparta', latest_version: version({ id: 30 }) })
    const estimates = renderPanel([book, set, unextracted])
    const row = rowOf('Zestaw pytań')
    expect(within(row).getByText('Q&A set')).toHaveClass('chip')
    expect(within(row).getByText('3 questions')).toBeInTheDocument()
    expect(within(row).queryByText(/passages/)).toBeNull()
    expect(within(row).getByRole('button', { name: 'Open Zestaw pytań' })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: /^Move/ })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: /Extract topics/ })).toBeNull()
    expect(within(row).queryByRole('link', { name: /Generate questions/ })).toBeNull()
    expect(within(row).queryByRole('link', { name: /^Replace/ })).toBeNull()

    const bookRow = rowOf('Ateny')
    expect(within(bookRow).getByRole('button', { name: 'Extract topics: Ateny' })).toBeInTheDocument()
    expect(within(bookRow).getByRole('link', { name: /Generate questions/ })).toBeInTheDocument()
    expect(within(bookRow).getByRole('link', { name: /^Replace/ })).toBeInTheDocument()

    await waitFor(() => expect(estimates).toEqual(['?document_version_id=30']))
  })

  it('links to the import page with its hint', () => {
    renderPanel([book], '/library/1/import-questions?chapter=2')
    expect(screen.getByRole('link', { name: 'Import questions and answers' })).toHaveAttribute(
      'href',
      '/library/1/import-questions?chapter=2',
    )
    expect(screen.getByText(/Have ready-made questions and answers\? Import them as they are\./)).toBeInTheDocument()
  })
})
