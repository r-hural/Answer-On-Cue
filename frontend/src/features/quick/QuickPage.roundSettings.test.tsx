import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../test/msw'
import { job, topic } from '../library/library.mocks'
import { QuickPage } from './QuickPage'
import { NEED_PREMIUM_VOICE } from './quickState'
import { preferences, requestsTo, setupQuick, type QuickWorld } from './quick.mocks'

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/quick/5']}>
      <Routes>
        <Route path="/quick/:subjectId" element={<QuickPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}

function ready(patch: Partial<QuickWorld> = {}, language?: string) {
  return setupQuick({
    subject: { id: 5, name: 'Biologia', description: null, document_count: 1, ...(language ? { language } : {}) },
    topics: [
      topic({ id: 11, title: 'Budowa błony', question_count: 3 }),
      topic({ id: 12, title: 'Transport przez błonę', question_count: 3 }),
    ],
    activeQuestions: 6,
    jobs: [
      job({ id: 8, kind: 'questions.generate', status: 'done' }),
      job({ id: 7, kind: 'topics.extract', status: 'done', steps_done: 4 }),
    ],
    ...patch,
  })
}

const configs = (world: QuickWorld) =>
  requestsTo(world, 'POST', /^\/api\/rounds$/).map((r) => (r.body as { config: Record<string, unknown> }).config)

async function start(world: QuickWorld) {
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }))
  expect(await screen.findByTestId('where')).toHaveTextContent('/practice/77/microphone')
  return configs(world)
}

const fact = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling

beforeEach(() => {
  sessionStorage.clear()
})

describe('QuickPage: read aloud and the answer mode from the round defaults', () => {
  it('starts by speech and reads aloud without the new settings', async () => {
    const world = ready()
    renderPage()
    await screen.findByText('6 questions are ready')
    expect(fact('Answer starts')).toHaveTextContent('When you start speaking')
    expect(fact('Question audio')).toHaveTextContent('Read aloud (Piper, local voice)')
    const [config] = await start(world)
    expect(config.answer_start).toBe('speech')
    expect(config.question_audio).toEqual({ mode: 'premium' })
  })

  it('sends the key start', async () => {
    const world = ready({ preferences: { ...preferences, round_answer_start: 'key' } })
    renderPage()
    await screen.findByText('6 questions are ready')
    expect(fact('Answer starts')).toHaveTextContent('When you press Space or Answer now')
    const [config] = await start(world)
    expect(config.answer_start).toBe('key')
  })

  it('sends no voice with reading off, also for a language without a premium voice', async () => {
    const world = ready({ preferences: { ...preferences, round_read_aloud: false } }, 'en')
    let calls = 0
    server.use(
      http.post('/api/rounds', async ({ request }) => {
        calls += 1
        const body = (await request.json()) as { config: { question_audio: { mode: string } } }
        world.requests.push({ method: 'POST', path: '/api/rounds', body })
        if (body.config.question_audio.mode === 'premium')
          return HttpResponse.json({ detail: NEED_PREMIUM_VOICE }, { status: 422 })
        return HttpResponse.json({ id: 77 }, { status: 201 })
      }),
    )
    renderPage()
    await screen.findByText('6 questions are ready')
    expect(fact('Question audio')).toHaveTextContent('Off (questions are only shown)')
    const sent = await start(world)
    expect(sent.map((c) => c.question_audio)).toEqual([{ mode: 'off' }])
    expect(calls).toBe(1)
  })
})
