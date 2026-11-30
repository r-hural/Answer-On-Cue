import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionBody } from './api'
import { fakeRead, fakeSession, renderExam } from './examTestKit'
import { attempt, config, followUpState, setupRoundWorld, type RoundWorld } from './rounds.mocks'
import { roundStrings } from './strings'

const t = roundStrings.exam

beforeEach(() => {
  sessionStorage.clear()
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  vi.useRealTimers()
})

function user() {
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}

const actions = (world: RoundWorld) =>
  world.requests.filter((r) => r.path === '/api/rounds/5/actions').map((r) => r.body as ActionBody)
const named = (world: RoundWorld, action: string) => actions(world).filter((body) => body.action === action)

const KEY = config({ prep_seconds: 10, answer_seconds: 120, answer_start: 'key' })

function setup(options: Parameters<typeof setupRoundWorld>[0] = {}, mic = fakeSession()) {
  const world = setupRoundWorld({ ...options, state: { config: KEY, ...options.state } })
  const open = vi.fn(async () => mic.session)
  return { world, mic, open }
}

describe('ExamPage: press a key to start the answer', () => {
  it('does not listen during preparation', async () => {
    const { mic, open } = setup()
    renderExam({ open })
    expect(await screen.findByText('Ready when you are')).toBeInTheDocument()
    expect(screen.getByText(t.prep.helpKey)).toBeInTheDocument()
    expect(screen.queryByText('Listening')).not.toBeInTheDocument()
    expect(screen.queryByText('Not listening')).not.toBeInTheDocument()
    expect(screen.queryByText(/recording will not start when you speak/)).not.toBeInTheDocument()
    expect(document.querySelector('.level')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(mic.session.startListening).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('speech does not start the answer', async () => {
    const { world, mic, open } = setup()
    renderExam({ open })
    await screen.findByText('Ready when you are')
    await mic.speak(performance.now())
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(named(world, 'start_answer')).toHaveLength(0)
    expect(screen.getByText('Ready when you are')).toBeInTheDocument()
  })

  it('Space starts the recording, and Space again finishes', async () => {
    const { world, mic, open } = setup()
    renderExam({ open })
    await screen.findByText('Ready when you are')
    const u = user()
    await u.keyboard(' ')
    await waitFor(() => expect(named(world, 'start_answer')).toHaveLength(1))
    expect(named(world, 'start_answer')[0].start_reason).toBe('button')
    expect(mic.session.startRecording).toHaveBeenCalledTimes(1)
    await screen.findByText('Recording')
    await waitFor(() => expect(screen.getByRole('button', { name: /Finish answer/ })).toBeEnabled())
    await u.keyboard(' ')
    await waitFor(() => expect(world.events).toHaveLength(1))
    expect(world.events[0].body.start_reason).toBe('button')
    expect(world.events[0].body.listening_available).toBe(true)
  })

  it('"Answer now" starts the recording', async () => {
    const { world, mic, open } = setup()
    renderExam({ open })
    await screen.findByText('Ready when you are')
    await user().click(screen.getByRole('button', { name: /Answer now/ }))
    await waitFor(() => expect(named(world, 'start_answer')).toHaveLength(1))
    expect(named(world, 'start_answer')[0].start_reason).toBe('button')
    expect(mic.session.startRecording).toHaveBeenCalledTimes(1)
  })

  it('the end of the preparation time starts the recording', async () => {
    const { world, mic, open } = setup()
    renderExam({ open })
    await screen.findByText('Ready when you are')
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    await waitFor(() => expect(named(world, 'start_answer')).toHaveLength(1))
    expect(named(world, 'start_answer')[0].start_reason).toBe('timer')
    expect(mic.session.startRecording).toHaveBeenCalledTimes(1)
    expect(mic.session.startListening).not.toHaveBeenCalled()
  })

  it('preparation 0 starts the recording at once', async () => {
    const { world, mic, open } = setup({ state: { config: { ...KEY, prep_seconds: 0 } } })
    renderExam({ open })
    expect(await screen.findByText('Recording')).toBeInTheDocument()
    expect(named(world, 'start_answer')[0].start_reason).toBe('timer')
    expect(mic.session.startListening).not.toHaveBeenCalled()
  })

  it('Replay still reads the question again', async () => {
    const premium = { ...KEY, question_audio: { mode: 'premium' as const, provider: 'piper' as const, voice: 'v', rate: 1 } }
    const { world, open } = setup({ state: { config: premium } })
    const voice = fakeRead()
    renderExam({ open, read: voice.read, prefetch: () => {} })
    await screen.findByText('Reading aloud')
    expect(screen.getByText(t.question.helpReadingKey)).toBeInTheDocument()
    expect(screen.queryByText(/not listening yet/)).not.toBeInTheDocument()
    await act(async () => voice.readings[0].finish({ playbackMs: 1000, failed: false }))
    await screen.findByText('Ready when you are')
    await user().click(screen.getByRole('button', { name: /Replay question/ }))
    expect(voice.read).toHaveBeenCalledTimes(2)
    await act(async () => voice.readings[1].finish({ playbackMs: 1000, failed: false }))
    // a button clicked with the mouse does not keep the focus, so the key goes to the page
    expect(document.activeElement).toBe(document.body)
    await user().keyboard('r')
    expect(voice.read).toHaveBeenCalledTimes(3)
    expect(named(world, 'start_answer')).toHaveLength(0)
  })

  it('Space after a mouse click on Replay starts the answer and stops the reading', async () => {
    const premium = { ...KEY, question_audio: { mode: 'premium' as const, provider: 'piper' as const, voice: 'v', rate: 1 } }
    const { world, mic, open } = setup({ state: { config: premium } })
    const voice = fakeRead()
    renderExam({ open, read: voice.read, prefetch: () => {} })
    await screen.findByText('Reading aloud')
    await act(async () => voice.readings[0].finish({ playbackMs: 1000, failed: false }))
    await screen.findByText('Ready when you are')
    const u = user()
    await u.click(screen.getByRole('button', { name: /Replay question/ }))
    expect(voice.read).toHaveBeenCalledTimes(2)
    // the replay is still playing
    await u.keyboard(' ')
    await waitFor(() => expect(named(world, 'start_answer')).toHaveLength(1))
    expect(voice.read).toHaveBeenCalledTimes(2)
    expect(voice.readings[1].reading.stop).toHaveBeenCalledTimes(1)
    expect(mic.session.startRecording).toHaveBeenCalledTimes(1)
    await screen.findByText('Recording')
  })

  it('a button reached with the keyboard keeps the focus and its own Space', async () => {
    const premium = { ...KEY, question_audio: { mode: 'premium' as const, provider: 'piper' as const, voice: 'v', rate: 1 } }
    const { world, open } = setup({ state: { config: premium } })
    const voice = fakeRead()
    renderExam({ open, read: voice.read, prefetch: () => {} })
    await screen.findByText('Reading aloud')
    await act(async () => voice.readings[0].finish({ playbackMs: 1000, failed: false }))
    await screen.findByText('Ready when you are')
    const replay = screen.getByRole('button', { name: /Replay question/ })
    replay.focus()
    await user().keyboard(' ')
    expect(voice.read).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(replay)
    expect(named(world, 'start_answer')).toHaveLength(0)
  })

  it('a follow-up part shows the key text and starts only on a key or the timer', async () => {
    const followUp = { ...KEY, follow_ups: { enabled: true, prep_seconds: 15, answer_seconds: 60 } }
    const { world, mic, open } = setup({
      state: {
        config: followUp,
        part: 'followup',
        follow_up: followUpState('ready'),
        current_attempt: attempt({ id: 11, attempt_kind: 'followup', parent_attempt_id: 10 }),
      },
    })
    renderExam({ open })
    expect(await screen.findByText(t.followUp.helpPrepKey)).toBeInTheDocument()
    expect(screen.getByText('Ready when you are')).toBeInTheDocument()
    await mic.speak(performance.now())
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(named(world, 'start_answer')).toHaveLength(0)
    expect(mic.session.startListening).not.toHaveBeenCalled()
    await user().keyboard(' ')
    await waitFor(() => expect(named(world, 'start_answer')).toHaveLength(1))
    expect(named(world, 'start_answer')[0].start_reason).toBe('button')
  })

  it('an unavailable microphone keeps the key text and ends as a microphone failure', async () => {
    const mic = fakeSession({
      available: false,
      reason: 'No microphone found.',
      stop: vi.fn(async () => ({
        wav: new Blob([]),
        durationMs: 0,
        events: { listeningStartAt: null, speechDetectedAt: null, captureStartAt: 2, stoppedAt: 3, preRollMs: 0, autoStarted: false },
      })),
    })
    const { world, open } = setup({}, mic)
    renderExam({ open })
    expect(await screen.findByText(t.prep.helpKey)).toBeInTheDocument()
    expect(screen.queryByText(/recording will not start when you speak/)).not.toBeInTheDocument()
    const u = user()
    await u.click(screen.getByRole('button', { name: /Answer now/ }))
    await screen.findByText('Recording')
    await waitFor(() => expect(screen.getByRole('button', { name: /Finish answer/ })).toBeEnabled())
    await u.click(screen.getByRole('button', { name: /Finish answer/ }))
    await waitFor(() => expect(named(world, 'mic_failure')).toHaveLength(1))
    expect(named(world, 'stop')).toHaveLength(0)
  })

  it('speech mode is unchanged for a round without the field', async () => {
    const { mic, open } = setup({ state: { config: config({ prep_seconds: 10, answer_seconds: 120 }) } })
    renderExam({ open })
    expect(await screen.findByText('Listening')).toBeInTheDocument()
    await waitFor(() => expect(mic.session.startListening).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Ready when you are')).not.toBeInTheDocument()
  })
})
