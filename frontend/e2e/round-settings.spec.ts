import { expect, test, type Page, type Request } from '@playwright/test'

// speech_mid.wav loops: 2.0 s silence, speech 2.0–5.51 s, 2.0 s silence (7.51 s per loop).
// Every /api/attempts/... call is answered here; the round itself runs on the real backend.
// PUT /api/settings never reaches the shared e2e server: it is answered in the browser.

async function stubAttempts(page: Page): Promise<void> {
  await page.route('**/api/attempts/**', async (route) => {
    const request = route.request()
    const match = /\/api\/attempts\/(\d+)\/(events|audio|result)$/.exec(new URL(request.url()).pathname)
    if (!match) return route.fulfill({ status: 404, json: { detail: 'Not Found' } })
    const id = Number(match[1])
    if (match[2] === 'events') return route.fulfill({ json: { attempt_id: id, stored: true } })
    if (match[2] === 'audio')
      return route.fulfill({ status: 201, json: { attempt_id: id, recording_id: id, duration_ms: 3000 } })
    return route.fulfill({
      json: {
        attempt_id: id,
        outcome: 'answered',
        status: 'processing',
        stage: 'transcribing',
        recording: { id, duration_ms: 3000 },
        failure: null,
        withheld: false,
        transcript: null,
        metrics: null,
        assessment: null,
      },
    })
  })
}

/** Sets up a one-question exam round of the seeded subject, opens the exam screen and returns the posted config. */
async function startRound(page: Page, { prep, key }: { prep: number; key: boolean }): Promise<Record<string, unknown>> {
  await page.goto('/practice')
  await expect(page.getByLabel('Subject', { exact: true })).toBeVisible()
  await page.getByLabel('Subject', { exact: true }).selectOption({ label: 'E2E exam' })
  await page.getByRole('radio', { name: /^Exam/ }).check()
  await page.getByLabel('Main questions').fill('1')
  await page.getByLabel('Preparation (s)').fill(String(prep))
  await page.getByLabel('Answer time (s)').fill('10')
  await page.getByLabel('Read questions aloud').uncheck()
  await page.getByRole('checkbox', { name: /^Follow-up questions/ }).uncheck()
  if (key) await page.getByRole('radio', { name: /^Press a key to start the answer/ }).check()
  await expect(page.getByText('All settings work together.')).toBeVisible()
  const posted = page.waitForRequest((r: Request) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/rounds')
  await page.getByRole('button', { name: 'Check microphone and start' }).click()
  const config = ((await posted).postDataJSON() as { config: Record<string, unknown> }).config

  await expect(page).toHaveURL(/\/practice\/\d+\/microphone$/)
  await page.getByRole('button', { name: 'Allow microphone' }).click()
  await expect(page.getByText('The microphone works.')).toBeVisible()
  await page.getByRole('button', { name: 'Start the round' }).click()
  await expect(page).toHaveURL(/\/rounds\/\d+$/)
  return config
}

const recording = (page: Page) => page.locator('.live', { hasText: /^Recording$/ })
const roundId = (page: Page) => Number(/\/rounds\/(\d+)$/.exec(new URL(page.url()).pathname)?.[1])

async function finishAndRead(page: Page): Promise<{ config: Record<string, unknown>; startReason: unknown }> {
  const id = roundId(page)
  await expect(page.getByRole('button', { name: /Finish answer/ })).toBeEnabled()
  await page.getByRole('button', { name: /Finish answer/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Round finished' })).toBeVisible()
  const state = (await (await page.request.get(`/api/rounds/${id}`)).json()) as {
    config: Record<string, unknown>
    items: { latest_attempt: { start_reason: unknown } | null }[]
  }
  return { config: state.config, startReason: state.items[0].latest_attempt?.start_reason }
}

test('key start: speech does not start the recording, Space does', async ({ page }) => {
  test.setTimeout(90_000)
  await stubAttempts(page)
  const config = await startRound(page, { prep: 30, key: true })
  expect(config.answer_start).toBe('key')
  expect((config.question_audio as { mode: string }).mode).toBe('off')
  await expect(page.getByText('Ready when you are')).toBeVisible()
  // one whole loop of the fake microphone, which speaks from 2.0 s to 5.5 s
  await page.waitForTimeout(8000)
  await expect(recording(page)).toHaveCount(0)
  await expect(page.getByText('Ready when you are')).toBeVisible()
  await expect(page.getByText('Listening', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Space')
  await expect(recording(page)).toBeVisible()
  const read = await finishAndRead(page)
  expect(read.config.answer_start).toBe('key')
  expect(read.startReason).toBe('button')
})

test('key start: the end of the preparation time starts the recording', async ({ page }) => {
  test.setTimeout(90_000)
  await stubAttempts(page)
  await startRound(page, { prep: 3, key: true })
  await expect(recording(page)).toBeVisible({ timeout: 8000 })
  const read = await finishAndRead(page)
  expect(read.startReason).toBe('timer')
})

test('speech start is unchanged', async ({ page }) => {
  test.setTimeout(90_000)
  await stubAttempts(page)
  const config = await startRound(page, { prep: 30, key: false })
  expect(config.answer_start).toBe('speech')
  await expect(page.getByText('Listening', { exact: true })).toBeVisible()
  await expect(recording(page)).toBeVisible({ timeout: 12_000 })
  const read = await finishAndRead(page)
  expect(read.startReason).toBe('auto')
})

test('Settings round defaults reach the setup page, and nothing global changes', async ({ page }) => {
  test.setTimeout(90_000)
  const local: Record<string, unknown> = {}
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/settings', async (route) => {
    const request = route.request()
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as Record<string, unknown>
      sent.push(body)
      Object.assign(local, body)
    }
    // the real answer merged with this test's own values; a PUT never reaches the server
    const real = (await (await page.request.get('/api/settings')).json()) as Record<string, unknown>
    return route.fulfill({ json: { ...real, ...local } })
  })

  await page.goto('/practice')
  await expect(page.getByRole('radio', { name: /^Start speaking/ })).toBeChecked()
  // the tab's form is stored (with "Start speaking"), so the Save below has something to clear
  await page.waitForFunction(() => (sessionStorage.getItem('aoc.practiceForm') ?? '').includes('"answerStart":"speech"'))

  await page.goto('/settings#targets')
  const section = page.locator('#targets')
  await expect(section.getByRole('heading', { name: 'Round defaults' })).toBeVisible()
  await section.getByLabel('How the answer starts').selectOption({ label: 'Press a key to start the answer' })
  await section.getByLabel('Read questions aloud').uncheck()
  await section.getByLabel('Feedback', { exact: true }).selectOption({ label: 'Exam: after the round' })
  await section.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(section.getByText('Defaults saved.')).toBeVisible()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    round_answer_start: 'key',
    round_read_aloud: false,
    round_feedback_timing: 'exam',
  })

  await page.goto('/practice')
  await expect(page.getByRole('radio', { name: /^Press a key to start the answer/ })).toBeChecked()
  await expect(page.getByLabel('Read questions aloud')).not.toBeChecked()
  await expect(page.getByLabel('Voice engine')).toHaveCount(0)
  await expect(page.getByRole('radio', { name: /^Exam/ })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: /^Answer again/ })).not.toBeChecked()
  await expect(page.getByText('Needs Practice feedback')).toHaveCount(0)

  const real = (await (await page.request.get('/api/settings')).json()) as Record<string, unknown>
  expect(real.round_answer_start).toBe('speech')
  expect(real.round_read_aloud).toBe(true)
})
