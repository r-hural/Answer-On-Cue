import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// The server runs e2e_app.py: the key points of imported questions come from a fake generator
// (two points each, after a short wait), answers go through the real pipeline with the fake
// transcriber and assessor. Each test creates its own subject.

const GUARD = { 'X-AnswerOnCue': '1' }
const FIXTURE = path.resolve(import.meta.dirname, 'fixtures', 'fixed-qa.csv')
const ROWS = readFileSync(FIXTURE, 'utf-8')
  .trim()
  .split('\n')
  .slice(1)
  .map((line) => line.split(';'))
const [Q1, A1] = ROWS[0]
const [Q2, A2] = ROWS[1]
const ANSWERS = new Map([
  [Q1, A1],
  [Q2, A2],
])

async function createSubject(page: Page): Promise<{ id: number; name: string }> {
  const name = `E2E zestaw ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const created = await page.request.post('/api/subjects', {
    headers: GUARD,
    data: { name, description: null, language: 'pl' },
  })
  expect(created.ok()).toBe(true)
  return { id: ((await created.json()) as { id: number }).id, name }
}

/** The real status, with the generation role's provider marked as having a key. */
async function withGenerationKey(page: Page): Promise<void> {
  await page.route('**/api/providers/status', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as {
      keys: { provider: string; configured: boolean }[]
      roles: { generation?: { provider: string } }
    }
    const provider = body.roles.generation?.provider
    if (provider) {
      const known = body.keys.some((key) => key.provider === provider)
      body.keys = known
        ? body.keys.map((key) => (key.provider === provider ? { ...key, configured: true } : key))
        : [...body.keys, { provider, configured: true }]
    }
    await route.fulfill({ response, json: body })
  })
}

test('imports a file of questions and answers into the bank', async ({ page }) => {
  test.setTimeout(90_000)
  const subject = await createSubject(page)
  await withGenerationKey(page)
  await page.goto(`/library/${subject.id}`)
  await page.getByRole('link', { name: 'Import questions and answers' }).click()
  await expect(page).toHaveURL(new RegExp(`/library/${subject.id}/import-questions`))

  await page.getByLabel(/^File \(CSV, TSV/).setInputFiles(FIXTURE)
  // A name of its own: other specs import sets too, and their dialogs may show on this page.
  const setName = `Zestaw ${subject.id}`
  await page.getByLabel('Name of the set').fill(setName)
  await page.getByRole('button', { name: 'Check the file' }).click()
  await expect(page.getByText('2 of 4 questions will be imported.')).toBeVisible()
  const rows = page.locator('table tbody tr')
  await expect(rows.nth(2)).toContainText('same question as row 1')
  await expect(rows.nth(3)).toContainText('question shorter than 10 characters')
  const topic = page.locator('ul.rows li', { hasText: 'Ateny' })
  await expect(topic).toContainText('new')

  await page.getByRole('button', { name: 'Import 2 questions' }).click()
  await expect(page).toHaveURL(new RegExp(`/library/${subject.id}(\\?|$)`))
  await expect(page.getByText('Importing questions: step 0 of 1')).toBeVisible()
  const dialog = page.getByRole('dialog', { name: 'Questions imported' })
  await expect(async () => {
    await expect(dialog).toBeVisible()
    if (!(await dialog.innerText()).includes(setName)) {
      await dialog.getByRole('button', { name: 'Not now' }).click() // another subject's import
      throw new Error('another dialog')
    }
  }).toPass({ timeout: 20_000 })
  await dialog.getByRole('button', { name: 'Review questions' }).click()

  await expect(page).toHaveURL(new RegExp(`/library/${subject.id}/questions`))
  await expect(page.getByRole('article')).toHaveCount(2)
  for (const [question, answer] of ANSWERS) {
    const card = page.getByRole('article', { name: question })
    await expect(card.locator('.chips .chip', { hasText: 'Imported' })).toBeVisible()
    await expect(card).toContainText(answer)
  }

  await page.goto(`/library/${subject.id}`)
  const task = page.locator('#tasks li', { hasText: 'Importing questions' })
  await expect(task).toContainText('done')
  await expect(task).toContainText('Imported 2 questions; 0 need review.')
  await expect(task).toContainText('Skipped rows: 3, 4.')
  const set = page.locator('#documents li', { hasText: setName })
  await expect(set).toContainText('Q&A set')
  await expect(set.getByRole('button', { name: /Extract topics/ })).toHaveCount(0)
})

/** Imports the fixture through the API and waits until its job is done. */
async function importThroughApi(page: Page, subjectId: number): Promise<void> {
  const file = { name: 'fixed-qa.csv', mimeType: 'text/csv', buffer: readFileSync(FIXTURE) }
  const checked = await page.request.post(`/api/subjects/${subjectId}/qa-import/preview`, {
    headers: GUARD,
    multipart: { file },
  })
  expect(checked.ok()).toBe(true)
  const { fingerprint } = (await checked.json()) as { fingerprint: string }
  const started = await page.request.post(`/api/subjects/${subjectId}/qa-import`, {
    headers: GUARD,
    multipart: { file, fingerprint },
  })
  expect(started.status()).toBe(202)
  const { job_id: jobId } = (await started.json()) as { job_id: number }
  await expect
    .poll(async () => ((await (await page.request.get(`/api/jobs/${jobId}`)).json()) as { status: string }).status, {
      timeout: 20_000,
    })
    .toBe('done')
}

/** Sets up a practice round of the subject's own questions and opens the exam screen. */
async function startRound(page: Page, subjectLabel: string, count: number): Promise<void> {
  await page.goto('/practice')
  await expect(page.getByLabel('Subject', { exact: true })).toBeVisible()
  await page.getByLabel('Subject', { exact: true }).selectOption({ label: subjectLabel })
  await page.getByRole('radio', { name: /^Practice/ }).check()
  await page.getByLabel('Main questions').fill(String(count))
  await page.getByLabel('Preparation (s)').fill('10')
  await page.getByLabel('Answer time (s)').fill('10')
  await page.getByRole('radiogroup', { name: 'Questions' }).getByRole('radio', { name: /^My materials/ }).check()
  // A select with "Off" today, a checkbox after the round settings change: both are switched off.
  const readAloud = page.getByLabel('Read questions aloud')
  if ((await readAloud.evaluate((node) => node.tagName)) === 'SELECT') await readAloud.selectOption('off')
  else await readAloud.uncheck()
  await page.getByRole('checkbox', { name: /^Follow-up questions/ }).uncheck()
  await expect(page.getByRole('checkbox', { name: /^Follow-up questions/ })).not.toBeChecked()
  await page.getByRole('button', { name: 'Check microphone and start' }).click()

  await expect(page).toHaveURL(/\/practice\/\d+\/microphone$/)
  await page.getByRole('button', { name: 'Allow microphone' }).click()
  await expect(page.getByText('The microphone works.')).toBeVisible()
  await page.getByRole('button', { name: 'Start the round' }).click()
  await expect(page).toHaveURL(/\/rounds\/\d+$/)
}

test('practises an imported question and shows its answer as the model answer', async ({ page }) => {
  test.setTimeout(150_000)
  const subject = await createSubject(page)
  await importThroughApi(page, subject.id)
  await startRound(page, subject.name, 1)

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Question 1 of 1')
  const asked = (await page.locator('.content-q').innerText()).replace(/ /g, ' ').trim()
  const answer = ANSWERS.get(asked)
  expect(answer, `asked: ${asked}`).toBeDefined()
  await expect(page.locator('.live', { hasText: 'Recording' })).toBeVisible({ timeout: 12_000 })
  await expect(page.getByRole('button', { name: /Finish answer/ })).toBeEnabled()
  await page.keyboard.press('Space')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Question 1 of 1: feedback', { timeout: 40_000 })
  await expect(page.locator('.scores .band')).toBeVisible()
  const closed = page.locator('details:not([open]) > summary', { hasText: 'Model answer' })
  if ((await closed.count()) > 0) await closed.first().click()
  await expect(page.locator('main')).toContainText(answer!)
})
