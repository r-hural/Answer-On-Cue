import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { roundEstimate } from '../costs/costs.mocks'
import { server } from '../../test/msw'
import { languagesWith } from '../library/languages.mocks'
import { SetupPage } from './SetupPage'
import { setupRoundWorld, type RoundWorld } from './rounds.mocks'

const PREFS = {
  transcription_model: 'gpt-transcribe',
  generation_provider: 'openai',
  generation_model: 'gen-1',
  assessment_provider: 'anthropic',
  assessment_model: 'asm-1',
  voice_provider: 'piper',
  voice_name: 'pl_PL-bass-high',
  voice_rate: 1,
  factual_weights: [30, 50],
  factual_band_bounds: [30, 60, 80],
}

const voice = (provider: string, id: string, label: string, installed: boolean) => ({
  provider,
  id,
  label,
  installed,
  gender: null,
})
const BROWSER = voice('browser', 'browser', 'Browser voice (built into the system)', true)
const POLISH = [
  voice('piper', 'pl_PL-bass-high', 'Bass (Piper, local, high quality)', true),
  voice('openai', 'marin', 'Marin (OpenAI Realtime)', true),
  BROWSER,
]
const ENGLISH = [voice('piper', 'en_GB-cori-high', 'Cori (Piper, local, high quality)', true), BROWSER]

const SUBJECTS = [
  { id: 1, name: 'Historia', description: null, document_count: 1, language: 'pl' },
  { id: 2, name: 'History', description: null, document_count: 1, language: 'en' },
]

const topic = (id: number) => ({
  id,
  title: 'Reformy',
  description: null,
  origin: 'extracted',
  status: 'active',
  objectives: [],
  passage_count: 3,
  question_count: 6,
  children: [],
})

const question = (id: number) => ({
  version_id: id,
  family_id: id,
  version: 1,
  text: `Question ${id}`,
  style: 'short',
  difficulty: 'recall',
  primary_topic_id: 11,
  status: 'active',
})

function mockApi(options: { polish?: unknown[]; prefs?: Record<string, unknown> } = {}) {
  const world: RoundWorld = setupRoundWorld()
  const estimates: URLSearchParams[] = []
  server.use(
    http.get('/api/subjects', () => HttpResponse.json(SUBJECTS)),
    http.get('/api/settings', () => HttpResponse.json(options.prefs ?? PREFS)),
    http.get('/api/languages', () => HttpResponse.json(languagesWith('en'))),
    http.get('/api/voice/voices', ({ request }) => {
      const code = new URL(request.url).searchParams.get('language')
      return HttpResponse.json(code === 'en' ? ENGLISH : (options.polish ?? POLISH))
    }),
    http.get('/api/topics', () => HttpResponse.json([topic(11)])),
    http.get('/api/subjects/:id/documents', () =>
      HttpResponse.json([{ id: 21, title: 'Ateny', latest_version: { passage_count: 5 }, version_count: 1 }]),
    ),
    http.get('/api/questions', () => HttpResponse.json(Array.from({ length: 12 }, (_, i) => question(i + 1)))),
    http.get('/api/costs/estimate/round', ({ request }) => {
      estimates.push(new URL(request.url).searchParams)
      return HttpResponse.json(roundEstimate)
    }),
  )
  return { world, estimates }
}

function renderPage(path = '/practice') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/practice" element={<SetupPage />} />
        <Route path="/practice/:roundId/microphone" element={<p>Microphone page</p>} />
        <Route path="/settings" element={<p>Settings page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

const aloud = () => screen.getByLabelText('Read questions aloud') as HTMLInputElement
const engine = () => screen.getByLabelText('Voice engine') as HTMLSelectElement

async function startAndPost(world: RoundWorld) {
  const start = await screen.findByRole('button', { name: 'Check microphone and start' })
  await waitFor(() => expect(start).toBeEnabled())
  await userEvent.click(start)
  expect(await screen.findByText('Microphone page')).toBeInTheDocument()
  const post = world.requests.find((r) => r.method === 'POST' && r.path === '/api/rounds')
  return (post?.body as { config: Record<string, unknown> }).config
}

async function estimateLine() {
  const term = await screen.findByText('Estimated AI cost')
  return (term.nextElementSibling as HTMLElement).querySelector('small.muted') as HTMLElement
}

beforeEach(() => {
  sessionStorage.clear()
})

describe('SetupPage: Read questions aloud', () => {
  it('is a checkbox; on shows the engine without "Off", off hides the voice controls', async () => {
    mockApi()
    renderPage()
    await screen.findByLabelText('Subject')
    expect(aloud()).toHaveAttribute('type', 'checkbox')
    expect(aloud()).toBeChecked()
    expect(screen.getByText('Off: the question is only shown on the screen.')).toBeInTheDocument()
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    expect(engine().tagName).toBe('SELECT')
    expect(within(engine()).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual([
      'piper',
      'azure_speech',
      'openai',
      'browser',
    ])
    expect(within(engine()).queryByRole('option', { name: 'Off (text only)' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Voice')).toHaveValue('pl_PL-bass-high')
    expect(screen.getByLabelText('Rate')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview voice' })).toBeInTheDocument()

    await userEvent.click(aloud())
    expect(screen.queryByLabelText('Voice engine')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Voice')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Rate')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preview voice' })).not.toBeInTheDocument()

    await userEvent.click(aloud())
    expect(engine()).toHaveValue('piper')
    expect(screen.getByLabelText('Voice')).toHaveValue('pl_PL-bass-high')
  })

  it('sends no voice when off, and the voice when on', async () => {
    const { world } = mockApi()
    renderPage()
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    await userEvent.click(aloud())
    expect((await startAndPost(world)).question_audio).toEqual({ mode: 'off' })
  })

  it('sends the Piper voice when on', async () => {
    const { world } = mockApi()
    renderPage()
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    expect((await startAndPost(world)).question_audio).toEqual({
      mode: 'premium',
      provider: 'piper',
      voice: 'pl_PL-bass-high',
      rate: 1,
    })
  })

  it('drops the voice part of the estimate line when off, without asking again', async () => {
    const { estimates } = mockApi()
    renderPage()
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    const line = await estimateLine()
    await waitFor(() => expect(line).toHaveTextContent('voice free (Piper)'))
    const asked = estimates.length
    const range = (line.parentElement as HTMLElement).textContent?.replace(line.textContent ?? '', '')
    await userEvent.click(aloud())
    const off = await estimateLine()
    expect(off).toHaveTextContent('questions not read aloud')
    expect(off).not.toHaveTextContent('voice free')
    expect(off).not.toHaveTextContent('voice about')
    expect((off.parentElement as HTMLElement).textContent?.replace(off.textContent ?? '', '')).toBe(range)
    expect(estimates).toHaveLength(asked)
  })

  it('keeps the engine per language and the checkbox for both subjects', async () => {
    mockApi()
    renderPage()
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    await userEvent.selectOptions(engine(), 'openai')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Subject' }), 'History')
    await waitFor(() => expect(screen.getByLabelText('Voice')).toHaveValue('en_GB-cori-high'))
    expect(aloud()).toBeChecked()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Subject' }), 'Historia')
    await waitFor(() => expect(engine()).toHaveValue('openai'))
    expect(aloud()).toBeChecked()
  })

  it('ignores a remembered "off" engine', async () => {
    mockApi()
    sessionStorage.setItem('aoc.practiceVoice', JSON.stringify({ pl: { audio: 'off', voice: '', rate: 1 } }))
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    expect(aloud()).toBeChecked()
  })

  it('shows the no-premium hint only while reading is on', async () => {
    mockApi({ polish: [BROWSER], prefs: { ...PREFS, voice_provider: 'browser', voice_name: '' } })
    renderPage()
    await waitFor(() => expect(engine()).toHaveValue('browser'))
    expect(screen.getByText(/No premium voice is ready for Polish/)).toBeInTheDocument()
    await userEvent.click(aloud())
    expect(screen.queryByText(/No premium voice is ready/)).not.toBeInTheDocument()
  })
})

describe('SetupPage: How the answer starts', () => {
  it('offers two choices, posts the key start and stores it', async () => {
    const { world } = mockApi()
    renderPage()
    await screen.findByLabelText('Subject')
    const group = screen.getByRole('radiogroup', { name: 'How the answer starts' })
    const radios = within(group).getAllByRole('radio')
    expect(radios).toHaveLength(2)
    expect(within(group).getByRole('radio', { name: /^Start speaking/ })).toBeChecked()
    await userEvent.click(within(group).getByRole('radio', { name: /^Press a key to start the answer/ }))
    expect(JSON.parse(sessionStorage.getItem('aoc.practiceForm') as string)).toMatchObject({ answerStart: 'key' })
    await waitFor(() => expect(engine()).toHaveValue('piper'))
    expect((await startAndPost(world)).answer_start).toBe('key')
  })
})
