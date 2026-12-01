import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/msw'
import { startGeneration, type Topic } from './api'
import { topic } from './library.mocks'
import { BankPanel } from './TopicsBankPanel'

function renderPanel(topics: Topic[]) {
  const bodies: { topic_ids?: number[]; source_policy?: string }[] = []
  server.use(
    http.post('/api/questions/generate', async ({ request }) => {
      bodies.push((await request.json()) as { topic_ids?: number[] })
      return HttpResponse.json({ job_id: 1 }, { status: 202 })
    }),
  )
  render(
    <MemoryRouter>
      <BankPanel
        subjectId={3}
        topics={topics}
        hasTopics
        questionCount={0}
        canRun
        busy={false}
        onGenerate={(options) => void startGeneration(3, options)}
      />
    </MemoryRouter>,
  )
  return bodies
}

// The book topic has a question of every policy except "outside"; the Q&A topic has none.
const book = topic({ id: 5, title: 'Ustrój', question_counts: { materials: 1, expanded: 1 } })
const qa = topic({ id: 6, title: 'Zestaw', qa_only: true, question_count: 0, question_counts: {} })
const other = topic({ id: 7, title: 'Wojny', question_count: 0, question_counts: {} })

describe('BankPanel: topics from imported questions', () => {
  it.each(['materials', 'expanded', 'outside'])('never names a Q&A topic under %s', async (policy) => {
    const bodies = renderPanel([book, qa, other])
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Sources'), policy)
    expect(screen.getByRole('option', { name: /All topics \(2\)/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Generate questions' }))
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0].topic_ids ?? []).not.toContain(qa.id)
  })

  it('leaves a Q&A topic out of the count of topics without questions', () => {
    renderPanel([book, qa, other])
    expect(screen.getByRole('checkbox', { name: /Only topics without questions \(1\)/ })).toBeInTheDocument()
  })

  it('sends no topic ids when every topic holds only Q&A material', async () => {
    const bodies = renderPanel([qa, topic({ id: 8, title: 'Drugi zestaw', qa_only: true, question_counts: {} })])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Generate questions' }))
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).not.toHaveProperty('topic_ids')
  })
})
