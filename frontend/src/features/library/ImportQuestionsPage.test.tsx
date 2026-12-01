import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { server } from '../../test/msw'
import type { QaPreview } from './api'
import { ImportQuestionsPage } from './ImportQuestionsPage'
import { handOver } from './importHandoff'
import { chapter, doc, qaPreview } from './library.mocks'

interface Posted {
  path: string
  body: string
}

interface ImportWorld {
  posts: Posted[]
  /** Answers of the preview route, in order; the last one repeats. */
  previews: (QaPreview | { status: number; detail: unknown })[]
  /** Answer of the import route. */
  started: { status: number; body: unknown }
  hasKey: boolean
  chaptered: boolean
}

function importWorld(patch: Partial<ImportWorld> = {}): ImportWorld {
  const world: ImportWorld = {
    posts: [],
    previews: [qaPreview()],
    started: { status: 202, body: { job_id: 7, document: doc({ id: 9, chapter_id: 2, kind: 'qa' }), imported: 2, skipped: 3 } },
    hasKey: true,
    chaptered: false,
    ...patch,
  }
  const log = async (request: Request) => {
    world.posts.push({ path: new URL(request.url).pathname, body: await request.clone().text() })
  }
  server.use(
    http.get('/api/subjects/1', () =>
      HttpResponse.json({
        id: 1,
        name: 'Historia',
        description: null,
        document_count: 1,
        language: 'pl',
        chapter_count: world.chaptered ? 2 : 1,
      }),
    ),
    http.get('/api/subjects/1/chapters', () =>
      HttpResponse.json([chapter(), chapter({ id: 2, name: 'Rewolucja francuska', is_default: false, ordinal: 1 })]),
    ),
    http.get('/api/providers/status', () =>
      HttpResponse.json({
        keys: [{ provider: 'openai', configured: world.hasKey, masked: world.hasKey ? '••••abcd' : null, region: null }],
        roles: { generation: { provider: 'openai', model: 'm' } },
      }),
    ),
    http.post('/api/subjects/1/qa-import/preview', async ({ request }) => {
      await log(request)
      const answer = world.previews.length > 1 ? world.previews.shift()! : world.previews[0]
      if ('detail' in answer) return HttpResponse.json({ detail: answer.detail }, { status: answer.status })
      return HttpResponse.json(answer)
    }),
    http.post('/api/subjects/1/qa-import', async ({ request }) => {
      await log(request)
      return HttpResponse.json(world.started.body as object, { status: world.started.status })
    }),
  )
  return world
}

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname + location.search}</p>
}

function renderPage(path = '/library/1/import-questions') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/library/:subjectId/import-questions" element={<ImportQuestionsPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}

const csv = () => new File(['question;answer\nKto?;Lud.\n'], 'pytania.csv', { type: 'text/csv' })

async function chooseAndCheck(file = csv()) {
  await userEvent.upload(await screen.findByLabelText(/^File \(CSV, TSV/), file)
  await userEvent.click(screen.getByRole('button', { name: 'Check the file' }))
}

const previews = (world: ImportWorld) => world.posts.filter((p) => p.path.endsWith('/qa-import/preview'))
const imports = (world: ImportWorld) => world.posts.filter((p) => p.path.endsWith('/qa-import'))

describe('ImportQuestionsPage: start', () => {
  it('shows the form, the format help and no Import button', async () => {
    importWorld()
    renderPage()
    expect(await screen.findByRole('heading', { level: 1, name: 'Import questions and answers' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'The questions and answers go into the question bank exactly as written. AI only works out the key points used for grading.',
      ),
    ).toBeInTheDocument()
    const input = screen.getByLabelText('File (CSV, TSV, TXT or MD; up to 2 MB and 500 questions)')
    expect(input).toHaveAttribute('type', 'file')
    expect(input).toHaveAttribute('accept', '.csv,.tsv,.txt,.md')
    expect(document.querySelector('.drop')).toBeNull()
    expect(screen.getByLabelText('Name of the set')).toBeInTheDocument()
    expect(screen.getByText('Empty: the file name.')).toBeInTheDocument()
    expect(screen.getByLabelText('Chapter (optional)')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'File format' })).toBeInTheDocument()
    expect(screen.getByText('question;answer;topic')).toHaveProperty('tagName', 'CODE')
    expect(screen.getByText('What is the capital of France?;Paris.;Geography')).toHaveProperty('tagName', 'CODE')
    expect(screen.getByText('Q: What is the capital of France?')).toHaveProperty('tagName', 'CODE')
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /^Import \d/ })).toBeNull()
  })

  it('prefills the chapter it came from and links back to it', async () => {
    importWorld({ chaptered: true })
    renderPage('/library/1/import-questions?chapter=2')
    expect(await screen.findByLabelText('Chapter (optional)')).toHaveValue('Rewolucja francuska')
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/library/1?chapter=2')
  })

  it('starts empty without a chapter parameter', async () => {
    importWorld({ chaptered: true })
    renderPage()
    expect(await screen.findByLabelText('Chapter (optional)')).toHaveValue('')
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/library/1')
  })

  it('checks a handed-over file by itself, once', async () => {
    const world = importWorld()
    handOver(new File(['Q: Kto?\nA: Lud.\n'], 'z_podpowiedzi.txt', { type: 'text/plain' }))
    const { unmount } = renderPage()
    expect(await screen.findByText('2 of 5 questions will be imported.')).toBeInTheDocument()
    expect(screen.getAllByText('z_podpowiedzi.txt').length).toBeGreaterThan(0)
    expect(previews(world)).toHaveLength(1)
    unmount()
    renderPage()
    await screen.findByRole('heading', { level: 1, name: 'Import questions and answers' })
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeDisabled()
    expect(previews(world)).toHaveLength(1)
  })
})

describe('ImportQuestionsPage: check and import', () => {
  it('sends the file and shows every row', async () => {
    const world = importWorld()
    renderPage()
    await chooseAndCheck()
    expect(await screen.findByText('2 of 5 questions will be imported.')).toBeInTheDocument()
    expect(previews(world)).toHaveLength(1)
    const body = previews(world)[0].body
    expect(body).toContain('name="file"')
    expect(body).not.toContain('name="title"')
    expect(body).not.toContain('name="chapter_name"')

    const table = screen.getByRole('table')
    expect(table).toHaveClass('table', 'wide')
    expect(table.parentElement).toHaveClass('table-wrap')
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Row',
      'Question',
      'Answer',
      'Topic',
      'Status',
    ])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(5)
    expect(rows[0]).toHaveTextContent('Will be imported')
    expect(rows[2]).toHaveTextContent('Skipped')
    expect(rows[2]).toHaveTextContent('same question as row 1')
    expect(rows[3]).toHaveTextContent('question shorter than 10 characters')
    expect(rows[4]).toHaveTextContent('already in the question bank')
    const topics = screen.getByRole('heading', { name: 'Topics' }).nextElementSibling as HTMLElement
    expect(within(topics).getByText('new')).toBeInTheDocument()
    expect(within(topics).getByText('existing')).toBeInTheDocument()
    expect(screen.getByText('Ignored columns: notes.')).toBeInTheDocument()
    expect(screen.getByText(/^AI key points for 2 questions: /)).toBeInTheDocument()
  })

  it('sends the name and the chapter only when filled', async () => {
    const world = importWorld()
    renderPage()
    await userEvent.type(await screen.findByLabelText('Name of the set'), 'Mój zestaw')
    await userEvent.type(screen.getByLabelText('Chapter (optional)'), 'Część 2')
    await chooseAndCheck()
    await screen.findByText('2 of 5 questions will be imported.')
    const body = previews(world)[0].body
    expect(body).toContain('name="title"')
    expect(body).toContain('Mój zestaw')
    expect(body).toContain('name="chapter_name"')
    expect(body).toContain('Część 2')
  })

  it('imports with the fingerprint and opens the subject with the task', async () => {
    const world = importWorld()
    renderPage()
    await chooseAndCheck()
    await userEvent.click(await screen.findByRole('button', { name: 'Import 2 questions' }))
    expect(await screen.findByTestId('where')).toHaveTextContent('/library/1?chapter=2&job=7')
    expect(imports(world)).toHaveLength(1)
    expect(imports(world)[0].body).toContain('name="fingerprint"')
    expect(imports(world)[0].body).toContain('abc123')
    expect(imports(world)[0].body).toContain('name="file"')
  })

  it('shows the new summary when the file or the bank changed', async () => {
    const fresh = qaPreview({ importable: 1, fingerprint: 'fresh99', rows_total: 5 })
    const world = importWorld({
      started: {
        status: 409,
        body: {
          detail: {
            message: 'The file or the question bank changed since the check. Look at the new summary.',
            preview: fresh,
          },
        },
      },
    })
    renderPage()
    await chooseAndCheck()
    await userEvent.click(await screen.findByRole('button', { name: 'Import 2 questions' }))
    expect(
      await screen.findByText('The file or the question bank changed since the check. Look at the new summary.'),
    ).toBeInTheDocument()
    expect(screen.getByText('1 of 5 questions will be imported.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Import 1 question' }))
    await waitFor(() => expect(imports(world)).toHaveLength(2))
    expect(imports(world)[1].body).toContain('fresh99')
  })

  it('says when there is nothing to import', async () => {
    importWorld({ previews: [qaPreview({ importable: 0 })] })
    renderPage()
    await chooseAndCheck()
    expect(
      await screen.findByText('Nothing to import: every row has a problem or is already in the question bank.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Import \d/ })).toBeNull()
  })

  it('shows a file error and stays usable', async () => {
    importWorld({
      previews: [
        { status: 422, detail: 'The first row must name the columns: question, answer and, optionally, topic.' },
      ],
    })
    renderPage()
    await chooseAndCheck()
    expect(
      await screen.findByText('The first row must name the columns: question, answer and, optionally, topic.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeEnabled()
  })

  it('warns when the estimate does not fit and lets the server decide', async () => {
    const preview = qaPreview()
    preview.estimate = {
      ...preview.estimate,
      fits: false,
      month: { ...preview.estimate.month, ceiling_usd: 5, remaining_usd: 0.5 },
    }
    importWorld({
      previews: [preview],
      started: { status: 409, body: { detail: { message: 'This needs about $0.02 of AI usage.', estimate: {} } } },
    })
    renderPage()
    await chooseAndCheck()
    expect(await screen.findByText(/Only \$0\.50 is left of your \$5\.00 monthly ceiling\./)).toHaveClass('text-error')
    const button = screen.getByRole('button', { name: 'Import 2 questions' })
    expect(button).toBeEnabled()
    await userEvent.click(button)
    expect(await screen.findByText('This needs about $0.02 of AI usage.')).toBeInTheDocument()
  })

  it('needs a key to import, not to check', async () => {
    const world = importWorld({ hasKey: false })
    renderPage()
    expect(await screen.findByText(/First add an API key in Settings\./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
    await chooseAndCheck()
    await screen.findByText('2 of 5 questions will be imported.')
    expect(previews(world)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Import 2 questions' })).toBeDisabled()
  })

  it('shows questions and answers in the subject language', async () => {
    importWorld()
    renderPage()
    await chooseAndCheck()
    const table = await screen.findByRole('table')
    const cells = within(table).getAllByRole('row')[1].querySelectorAll('td')
    expect(cells[1]).toHaveAttribute('lang', 'pl-PL')
    expect(cells[2]).toHaveAttribute('lang', 'pl-PL')
  })
})
