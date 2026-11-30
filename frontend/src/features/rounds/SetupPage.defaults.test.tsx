import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../test/msw'
import { forgetStoredRoundDefaults } from '../settings/roundDefaults'
import { SetupPage } from './SetupPage'
import { setupRoundWorld, type RoundWorld } from './rounds.mocks'

const PREFS = {
  transcription_model: 'gpt-transcribe',
  generation_provider: 'openai',
  generation_model: 'gen-1',
  assessment_provider: 'anthropic',
  assessment_model: 'asm-1',
  voice_provider: 'browser',
  voice_name: '',
  voice_rate: 1,
  factual_weights: [30, 50],
  factual_band_bounds: [30, 60, 80],
}

/** Every round default set away from its built-in value. */
const FULL = {
  ...PREFS,
  round_question_count: 4,
  round_style: 'open',
  round_difficulty: 'analysis',
  round_source_policy: 'materials',
  round_type: 'adaptive',
  round_feedback_timing: 'exam',
  round_follow_ups: false,
  round_follow_up_prep_seconds: 5,
  round_follow_up_answer_seconds: 30,
  round_extension: true,
  round_extension_count: 2,
  round_immediate_repeat: true,
  round_retry_round: false,
  round_prep_seconds: 12,
  round_answer_seconds: 45,
  round_read_aloud: false,
  round_answer_start: 'key',
}

const topic = (id: number, title: string, count: number) => ({
  id,
  title,
  description: null,
  origin: 'extracted',
  status: 'active',
  objectives: [],
  passage_count: 3,
  question_count: count,
  children: [],
})

const question = (id: number, style: string, difficulty: string, topicId: number) => ({
  version_id: id,
  family_id: id,
  version: 1,
  text: `Pytanie ${id}`,
  style,
  difficulty,
  primary_topic_id: topicId,
  status: 'active',
})

function mockApi(prefs: Record<string, unknown> = PREFS, gate?: Promise<void>): RoundWorld {
  const world = setupRoundWorld()
  // every style and difficulty, so any default finds enough questions
  const list = Array.from({ length: 24 }, (_, i) =>
    question(i + 1, ['short', 'open'][i % 2], ['recall', 'apply', 'analysis'][i % 3], i < 12 ? 11 : 12),
  )
  server.use(
    http.get('/api/subjects', () =>
      HttpResponse.json([
        { id: 1, name: 'Demokracja w Atenach', description: null, document_count: 1 },
        { id: 2, name: 'Biologia', description: null, document_count: 1 },
      ]),
    ),
    http.get('/api/settings', async () => {
      if (gate) await gate
      return HttpResponse.json(prefs)
    }),
    http.get('/api/voice/voices', () => HttpResponse.json([])),
    http.get('/api/topics', () => HttpResponse.json([topic(11, 'Reformy', 12), topic(12, 'Ostracyzm', 12)])),
    http.get('/api/subjects/:id/documents', () =>
      HttpResponse.json([{ id: 21, title: 'Ateny', latest_version: { passage_count: 5 }, version_count: 1 }]),
    ),
    http.get('/api/questions', () => HttpResponse.json(list)),
  )
  return world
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

const radio = (name: RegExp) => screen.getByRole('radio', { name })
const box = (name: RegExp) => screen.getByRole('checkbox', { name })
const aloud = () => screen.getByLabelText('Read questions aloud')
const keyStart = () => radio(/^Press a key to start the answer/)
const speechStart = () => radio(/^Start speaking/)

beforeEach(() => {
  sessionStorage.clear()
})

describe('SetupPage: the Settings round defaults', () => {
  it('fill an empty tab', async () => {
    mockApi(FULL)
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(4))
    expect(screen.getByLabelText('Style')).toHaveValue('open')
    expect(screen.getByLabelText('Difficulty')).toHaveValue('analysis')
    expect(radio(/^My materials/)).toBeChecked()
    expect(radio(/^Adaptive/)).toBeChecked()
    expect(radio(/^Exam/)).toBeChecked()
    expect(box(/^Follow-up questions/)).not.toBeChecked()
    expect(screen.getByLabelText('Follow-up preparation in seconds')).toHaveValue(5)
    expect(screen.getByLabelText('Follow-up answer time in seconds')).toHaveValue(30)
    expect(box(/^Adaptive extension/)).toBeChecked()
    expect(screen.getByLabelText('Extra questions')).toHaveValue(2)
    expect(box(/^Retry round/)).not.toBeChecked()
    expect(screen.getByLabelText('Preparation (s)')).toHaveValue(12)
    expect(screen.getByLabelText('Answer time (s)')).toHaveValue(45)
    expect(aloud()).not.toBeChecked()
    expect(keyStart()).toBeChecked()
  })

  it('with exam feedback never show the Answer again conflict', async () => {
    const world = mockApi(FULL)
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(radio(/^Exam/)).toBeChecked())
    expect(box(/^Answer again/)).not.toBeChecked()
    expect(screen.queryByText('Needs Practice feedback')).not.toBeInTheDocument()
    expect(screen.queryByText('“Answer again” needs feedback after each question.')).not.toBeInTheDocument()
    const start = await screen.findByRole('button', { name: 'Check microphone and start' })
    await waitFor(() => expect(start).toBeEnabled())
    await userEvent.click(start)
    expect(await screen.findByText('Microphone page')).toBeInTheDocument()
    const post = world.requests.find((r) => r.method === 'POST' && r.path === '/api/rounds')
    expect((post?.body as { config: unknown }).config).toMatchObject({
      feedback_timing: 'exam',
      immediate_repeat: false,
      answer_start: 'key',
      question_audio: { mode: 'off' },
    })
  })

  it('an untouched Answer again returns to its Settings default with Practice feedback', async () => {
    mockApi({ ...FULL, round_feedback_timing: 'practice', round_immediate_repeat: false })
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(4))
    expect(box(/^Answer again/)).not.toBeChecked()
    await userEvent.click(radio(/^Exam/))
    await userEvent.click(radio(/^Practice/))
    expect(box(/^Answer again/)).not.toBeChecked()
  })

  it('an untouched Answer again comes back on when its Settings default is on', async () => {
    mockApi(FULL)
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(radio(/^Exam/)).toBeChecked())
    expect(box(/^Answer again/)).not.toBeChecked()
    await userEvent.click(radio(/^Practice/))
    expect(box(/^Answer again/)).toBeChecked()
  })

  it('give the built-in values when the settings have none of them', async () => {
    mockApi(PREFS)
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Voice engine')).toHaveValue('browser'))
    expect(screen.getByLabelText('Main questions')).toHaveValue(10)
    expect(screen.getByLabelText('Style')).toHaveValue('mixed')
    expect(screen.getByLabelText('Difficulty')).toHaveValue('mixed')
    expect(radio(/^All questions/)).toBeChecked()
    expect(radio(/^Standard/)).toBeChecked()
    expect(radio(/^Practice/)).toBeChecked()
    expect(box(/^Follow-up questions/)).toBeChecked()
    expect(box(/^Adaptive extension/)).not.toBeChecked()
    expect(box(/^Answer again/)).toBeChecked()
    expect(box(/^Retry round/)).toBeChecked()
    expect(screen.getByLabelText('Preparation (s)')).toHaveValue(30)
    expect(screen.getByLabelText('Answer time (s)')).toHaveValue(120)
    expect(aloud()).toBeChecked()
    expect(speechStart()).toBeChecked()
  })

  it('lose to the stored form, field by field', async () => {
    mockApi(FULL)
    sessionStorage.setItem('aoc.practiceForm', JSON.stringify({ questionCount: 7, answerStart: 'speech', readAloud: true }))
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Style')).toHaveValue('open'))
    expect(radio(/^Exam/)).toBeChecked()
    expect(screen.getByLabelText('Main questions')).toHaveValue(7)
    expect(speechStart()).toBeChecked()
    expect(aloud()).toBeChecked()
  })

  it('read an old stored "off" engine as reading off, and an old engine as no choice', async () => {
    mockApi({ ...PREFS, round_read_aloud: true })
    sessionStorage.setItem('aoc.practiceForm', JSON.stringify({ audio: 'off', questionCount: 7 }))
    const first = renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(7))
    expect(aloud()).not.toBeChecked()
    first.unmount()

    sessionStorage.clear()
    mockApi({ ...PREFS, round_read_aloud: false })
    sessionStorage.setItem('aoc.practiceForm', JSON.stringify({ audio: 'piper' }))
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(aloud()).not.toBeChecked())
  })

  it('never overwrite what the learner changed before they arrive', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    mockApi(
      {
        ...FULL,
        round_answer_start: 'speech',
        round_read_aloud: true,
        round_style: 'open',
        round_feedback_timing: 'practice',
      },
      gate,
    )
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('radio', { name: /^Press a key to start the answer/ }))
    await user.click(aloud())
    await user.selectOptions(screen.getByLabelText('Style'), 'short')
    await user.click(radio(/^Exam/))
    release()
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(4))
    expect(keyStart()).toBeChecked()
    expect(aloud()).not.toBeChecked()
    expect(screen.getByLabelText('Style')).toHaveValue('short')
    expect(radio(/^Exam/)).toBeChecked()
  })

  it('lose to a link', async () => {
    mockApi({ ...PREFS, round_source_policy: 'materials', round_question_count: 4 })
    const first = renderPage('/practice?sources=all')
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(4))
    expect(radio(/^All questions/)).toBeChecked()
    first.unmount()

    sessionStorage.clear()
    mockApi({ ...PREFS, round_type: 'standard', round_question_count: 4 })
    renderPage('/practice?type=adaptive')
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(4))
    expect(radio(/^Adaptive/)).toBeChecked()
  })

  it('do not change the form of a second visit in the tab', async () => {
    mockApi(PREFS)
    const first = renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Voice engine')).toHaveValue('browser'))
    first.unmount()

    mockApi(FULL)
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Voice engine')).toHaveValue('browser'))
    expect(screen.getByLabelText('Main questions')).toHaveValue(10)
    expect(speechStart()).toBeChecked()
    expect(aloud()).toBeChecked()
    expect(radio(/^Practice/)).toBeChecked()
  })

  it('apply again after a Save of the defaults, keeping subject and scope', async () => {
    mockApi(PREFS)
    const user = userEvent.setup()
    const first = renderPage()
    await user.selectOptions(await screen.findByLabelText('Subject'), '2')
    await user.click(screen.getByRole('radio', { name: 'Selected topics' }))
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem('aoc.practiceForm') as string)).toMatchObject({
        subjectId: 2,
        scopeKind: 'topics',
      }),
    )
    first.unmount()

    forgetStoredRoundDefaults()
    mockApi(FULL)
    renderPage()
    await screen.findByLabelText('Subject')
    await waitFor(() => expect(screen.getByLabelText('Main questions')).toHaveValue(4))
    expect(screen.getByLabelText('Subject')).toHaveValue('2')
    expect(screen.getByRole('radio', { name: 'Selected topics' })).toBeChecked()
    expect(screen.getByLabelText('Style')).toHaveValue('open')
    expect(radio(/^Exam/)).toBeChecked()
    expect(keyStart()).toBeChecked()
    expect(aloud()).not.toBeChecked()
    expect(screen.getByLabelText('Preparation (s)')).toHaveValue(12)
  })
})
