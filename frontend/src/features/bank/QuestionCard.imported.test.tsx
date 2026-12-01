import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/msw'
import type { Question } from './api'
import { QuestionCard } from './QuestionCard'

function question(patch: Partial<Question> = {}): Question {
  return {
    version_id: 7,
    family_id: 7,
    version: 1,
    text: 'Jaka jest stolica Francji?',
    style: 'short',
    difficulty: 'recall',
    primary_topic_id: 5,
    status: 'active',
    review_note: null,
    rubric: {
      essential_points: [{ id: 'p1', text: 'Paryż.', weight: 1, alternatives: [], passage_ids: [100] }],
      enrichment_points: [],
      misconceptions: [],
      major_error_rules: [],
      model_answer: 'Paryż.',
      expanded_explanation: null,
    },
    passages: [{ id: 100, locator: 'Q 1', heading: 'Jaka jest stolica Francji?', text: 'Paryż.' }],
    source_changes: [],
    origin: 'imported',
    imported: true,
    ...patch,
  }
}

function renderCard(q: Question) {
  return render(
    <QuestionCard
      question={q}
      review={undefined}
      onReview={() => undefined}
      onEdited={() => undefined}
      onRetire={async () => undefined}
    />,
  )
}

const chips = () => [...document.querySelectorAll('.chips .chip')].map((chip) => chip.textContent)

describe('QuestionCard: imported questions', () => {
  it('shows the Imported chip, also after an edit', () => {
    const { unmount } = renderCard(question())
    expect(chips()).toContain('Imported')
    unmount()
    renderCard(question({ version: 2, origin: 'user' }))
    expect(chips()).toContain('Imported')
    expect(screen.getByText('Version 2 (edited)')).toBeInTheDocument()
  })

  it('shows no chip for other questions', () => {
    const { unmount } = renderCard(question({ imported: false, origin: 'ai' }))
    expect(chips()).not.toContain('Imported')
    unmount()
    renderCard(question({ imported: undefined, origin: undefined }))
    expect(chips()).not.toContain('Imported')
  })

  it('edits a one-point question and saves one point', async () => {
    const bodies: unknown[] = []
    server.use(
      http.put('/api/questions/7', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json(question({ version: 2, version_id: 8, origin: 'user' }))
      }),
    )
    renderCard(question())
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Edit' }))
    const form = screen.getByRole('form', { name: 'Edit question' })
    expect(within(form).getAllByRole('textbox', { name: /^Point \d/ })).toHaveLength(1)
    const point = within(form).getByRole('textbox', { name: 'Point 1' })
    await user.clear(point)
    await user.type(point, 'Stolicą jest Paryż.')
    await user.click(within(form).getByRole('button', { name: 'Save as new version' }))
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    const sent = bodies[0] as { rubric: { essential_points: { text: string }[] } }
    expect(sent.rubric.essential_points.map((p) => p.text)).toEqual(['Stolicą jest Paryż.'])
  })
})
