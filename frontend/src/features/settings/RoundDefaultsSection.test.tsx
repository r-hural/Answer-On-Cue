import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/msw'
import type { Preferences } from './api'
import { RoundDefaultsSection } from './RoundDefaultsSection'
import { PRACTICE_FORM_KEY } from './roundDefaults'

const BASE: Preferences = {
  transcription_model: 'gpt-transcribe',
  generation_provider: 'openai',
  generation_model: 'gpt-6.1-sol',
  assessment_provider: 'openai',
  assessment_model: 'gpt-6.1-sol',
  voice_provider: 'piper',
  voice_name: 'pl_PL-gosia-medium',
  voice_rate: 1,
  factual_weights: [30, 50],
  factual_band_bounds: [30, 60, 80],
  round_question_count: 10,
  round_prep_seconds: 30,
  round_answer_seconds: 120,
}

const FULL: Preferences = {
  ...BASE,
  round_question_count: 4,
  round_prep_seconds: 12,
  round_answer_seconds: 45,
  round_read_aloud: false,
  round_answer_start: 'key',
  round_feedback_timing: 'practice',
  round_type: 'adaptive',
  round_source_policy: 'materials',
  round_style: 'open',
  round_difficulty: 'analysis',
  round_follow_ups: false,
  round_follow_up_prep_seconds: 5,
  round_follow_up_answer_seconds: 30,
  round_extension: true,
  round_extension_count: 2,
  round_immediate_repeat: false,
  round_retry_round: false,
}

const ROUND_KEYS = [
  'round_question_count',
  'round_prep_seconds',
  'round_answer_seconds',
  'round_read_aloud',
  'round_answer_start',
  'round_feedback_timing',
  'round_type',
  'round_source_policy',
  'round_style',
  'round_difficulty',
  'round_follow_ups',
  'round_follow_up_prep_seconds',
  'round_follow_up_answer_seconds',
  'round_extension',
  'round_extension_count',
  'round_immediate_repeat',
  'round_retry_round',
]

function backend(refuse?: string) {
  const bodies: Record<string, unknown>[] = []
  server.use(
    http.put('/api/settings', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      bodies.push(body)
      if (refuse) return HttpResponse.json({ detail: refuse }, { status: 422 })
      return HttpResponse.json({ ...BASE, ...body })
    }),
  )
  return bodies
}

function renderSection(preferences: Preferences = BASE) {
  const onSaved = vi.fn()
  render(<RoundDefaultsSection preferences={preferences} onSaved={onSaved} />)
  const region = screen.getByRole('region', { name: 'Round defaults' })
  return { onSaved, region, q: within(region) }
}

afterEach(() => sessionStorage.clear())

describe('RoundDefaultsSection', () => {
  it('shows the stored values in four groups', () => {
    const { q } = renderSection({ ...FULL, round_feedback_timing: 'exam', round_immediate_repeat: true })
    expect(q.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Questions',
      'Round',
      'Timers',
      'Reading and answering',
    ])
    expect(q.getByLabelText('Main questions')).toHaveValue(4)
    expect(q.getByLabelText('Style')).toHaveValue('open')
    expect(q.getByLabelText('Difficulty')).toHaveValue('analysis')
    expect(q.getByLabelText('Questions from')).toHaveValue('materials')
    expect(q.getByLabelText('Round type')).toHaveValue('adaptive')
    expect(q.getByLabelText('Feedback')).toHaveValue('exam')
    expect(q.getByLabelText('Follow-up questions')).not.toBeChecked()
    expect(q.getByLabelText('Follow-up: prepare (s)')).toHaveValue(5)
    expect(q.getByLabelText('Follow-up: answer (s)')).toHaveValue(30)
    expect(q.getByLabelText('Adaptive extension at the end')).toBeChecked()
    expect(q.getByLabelText('Extra questions')).toHaveValue(2)
    expect(q.getByLabelText('Answer again after feedback')).not.toBeChecked()
    expect(q.getByLabelText('Retry round at the end')).not.toBeChecked()
    expect(q.getByLabelText('Preparation (s)')).toHaveValue(12)
    expect(q.getByLabelText('Answer time (s)')).toHaveValue(45)
    expect(q.getByLabelText('Read questions aloud')).not.toBeChecked()
    expect(q.getByLabelText('How the answer starts')).toHaveValue('key')
  })

  it('shows the built-in values when the server has none of the new fields', () => {
    const { q } = renderSection(BASE)
    expect(q.getByLabelText('Read questions aloud')).toBeChecked()
    expect(q.getByLabelText('How the answer starts')).toHaveValue('speech')
    expect(within(q.getByLabelText('How the answer starts')).getByRole('option', { selected: true })).toHaveTextContent(
      'Start speaking',
    )
    expect(q.getByLabelText('Style')).toHaveValue('mixed')
    expect(q.getByLabelText('Questions from')).toHaveValue('all')
    expect(q.getByLabelText('Feedback')).toHaveValue('practice')
    expect(q.getByLabelText('Follow-up questions')).toBeChecked()
    expect(q.getByLabelText('Adaptive extension at the end')).not.toBeChecked()
    expect(q.getByLabelText('Answer again after feedback')).toBeChecked()
  })

  it('sends the 17 round fields with one Save', async () => {
    const bodies = backend()
    const { q, onSaved } = renderSection(BASE)
    await userEvent.selectOptions(q.getByLabelText('How the answer starts'), 'Press a key to start the answer')
    await userEvent.click(q.getByLabelText('Read questions aloud'))
    const answer = q.getByLabelText('Follow-up: answer (s)')
    await userEvent.clear(answer)
    await userEvent.type(answer, '45')
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    expect(await q.findByText('Defaults saved.')).toBeInTheDocument()
    expect(bodies).toHaveLength(1)
    expect(Object.keys(bodies[0]).sort()).toEqual([...ROUND_KEYS].sort())
    expect(bodies[0]).toMatchObject({
      round_answer_start: 'key',
      round_read_aloud: false,
      round_follow_up_answer_seconds: 45,
    })
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onSaved.mock.calls[0][0]).toMatchObject({ round_answer_start: 'key' })
  })

  it("resets the tab's round form on a successful Save only", async () => {
    const stored = {
      subjectId: 2,
      scopeKind: 'topics',
      topicIds: [11],
      audio: 'piper',
      voice: 'v',
      rate: 1.1,
      questionCount: 7,
      readAloud: true,
      answerStart: 'speech',
    }
    sessionStorage.setItem(PRACTICE_FORM_KEY, JSON.stringify(stored))
    backend()
    const { q } = renderSection(BASE)
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    await q.findByText('Defaults saved.')
    expect(JSON.parse(sessionStorage.getItem(PRACTICE_FORM_KEY) as string)).toEqual({
      subjectId: 2,
      scopeKind: 'topics',
      topicIds: [11],
      audio: 'piper',
      voice: 'v',
      rate: 1.1,
    })
  })

  it('keeps the stored form when the Save is refused', async () => {
    const text = JSON.stringify({ subjectId: 2, questionCount: 7, answerStart: 'speech' })
    sessionStorage.setItem(PRACTICE_FORM_KEY, text)
    backend('Input should be less than or equal to 30')
    const { q } = renderSection(BASE)
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    await q.findByRole('alert')
    expect(sessionStorage.getItem(PRACTICE_FORM_KEY)).toBe(text)
  })

  it('writes no stored form when there is none', async () => {
    backend()
    const { q } = renderSection(BASE)
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    await q.findByText('Defaults saved.')
    expect(sessionStorage.getItem(PRACTICE_FORM_KEY)).toBeNull()
  })

  it('shows Answer again off and disabled with exam feedback, and keeps its value', async () => {
    const bodies = backend()
    const { q } = renderSection(BASE)
    await userEvent.selectOptions(q.getByLabelText('Feedback'), 'Exam: after the round')
    const again = q.getByLabelText('Answer again after feedback')
    expect(again).not.toBeChecked()
    expect(again).toBeDisabled()
    expect(q.getByText('Answer again needs practice feedback.')).toBeInTheDocument()
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    await q.findByText('Defaults saved.')
    expect(bodies[0]).toMatchObject({ round_feedback_timing: 'exam', round_immediate_repeat: true })
    await userEvent.selectOptions(q.getByLabelText('Feedback'), 'Practice: after each answer')
    expect(q.getByLabelText('Answer again after feedback')).toBeChecked()
    expect(q.getByLabelText('Answer again after feedback')).toBeEnabled()
    expect(q.queryByText('Answer again needs practice feedback.')).not.toBeInTheDocument()
  })

  it('disables the dependent fields and still sends their values', async () => {
    const bodies = backend()
    const { q } = renderSection({ ...BASE, round_extension: true })
    await userEvent.click(q.getByLabelText('Follow-up questions'))
    expect(q.getByLabelText('Follow-up: prepare (s)')).toBeDisabled()
    expect(q.getByLabelText('Follow-up: answer (s)')).toBeDisabled()
    await userEvent.click(q.getByLabelText('Adaptive extension at the end'))
    expect(q.getByLabelText('Extra questions')).toBeDisabled()
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    await q.findByText('Defaults saved.')
    expect(bodies[0]).toMatchObject({
      round_follow_ups: false,
      round_follow_up_prep_seconds: 15,
      round_follow_up_answer_seconds: 60,
      round_extension: false,
      round_extension_count: 3,
    })
  })

  it('shows the server text when the Save is refused', async () => {
    backend('Input should be less than or equal to 30')
    const { q, onSaved } = renderSection(BASE)
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    expect(await q.findByRole('alert')).toHaveTextContent('less than or equal to 30')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('names an empty or out-of-range number field and sends nothing', async () => {
    const bodies = backend()
    const { q, onSaved } = renderSection(BASE)
    const prep = q.getByLabelText('Follow-up: prepare (s)')
    await userEvent.clear(prep)
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    expect(await q.findByRole('alert')).toHaveTextContent('Follow-up: prepare (s): enter a whole number from 0 to 600.')
    await userEvent.type(prep, '15')
    const answer = q.getByLabelText('Answer time (s)')
    await userEvent.clear(answer)
    await userEvent.type(answer, '3')
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    expect(await q.findByRole('alert')).toHaveTextContent('Answer time (s): enter a whole number from 5 to 600.')
    expect(bodies).toHaveLength(0)
    expect(onSaved).not.toHaveBeenCalled()
    await userEvent.clear(answer)
    await userEvent.type(answer, '60')
    await userEvent.click(q.getByRole('button', { name: 'Save' }))
    expect(await q.findByText('Defaults saved.')).toBeInTheDocument()
    expect(bodies[0]).toMatchObject({ round_follow_up_prep_seconds: 15, round_answer_seconds: 60 })
  })

  it('has one control each for "Preparation (s)" and "Answer time (s)"', () => {
    const { q } = renderSection(BASE)
    expect(q.getAllByLabelText(/preparation \(s\)/i)).toHaveLength(1)
    expect(q.getAllByLabelText(/answer time \(s\)/i)).toHaveLength(1)
  })

  it('shows the three hints', () => {
    const { q } = renderSection(BASE)
    expect(
      q.getByText('What to practise (whole subject, topics, documents or a chapter) is chosen for each round.'),
    ).toBeInTheDocument()
    expect(q.getByText('Used by the next round you set up. Rounds already started do not change.')).toBeInTheDocument()
    expect(
      q.getByText('Quick practice uses the question count, the timers, Read questions aloud and the answer mode.'),
    ).toBeInTheDocument()
  })
})
