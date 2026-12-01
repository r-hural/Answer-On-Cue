import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { takeHandedOver } from './importHandoff'
import { chapteredWorld, doc, setupWorld, type World } from './library.mocks'
import { SubjectPage } from './SubjectPage'

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname + location.search}</p>
}

function renderPage(entry = '/library/1') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/library/:subjectId" element={<SubjectPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}

const uploads = (world: World) =>
  world.requests.filter((r) => r.method === 'POST' && /\/subjects\/1\/documents$/.test(r.path))

const QA_TEXT = 'Q: Kto rządził Atenami?\nA: Zgromadzenie.\n\nQ: Czym była Rada?\nA: Organem.\n'
const qaFile = () => new File([QA_TEXT], 'pytania.txt', { type: 'text/plain' })

async function drop(file: File) {
  fireEvent.drop(await screen.findByRole('button', { name: /Drop a PDF/ }), { dataTransfer: { files: [file] } })
}

describe('SubjectPage: a file that looks like questions and answers', () => {
  it('holds a text file back and offers the import', async () => {
    const world = setupWorld({ documents: [doc()] })
    renderPage()
    await drop(qaFile())
    expect(
      await screen.findByText('This looks like questions and answers. Import it as questions instead?'),
    ).toBeInTheDocument()
    expect(screen.getByText('pytania.txt')).toHaveClass('file-name')
    expect(screen.getByRole('button', { name: 'Import as questions' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload as a document' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(uploads(world)).toEqual([])
  })

  it('Import as questions hands the file to the import page of the chapter', async () => {
    chapteredWorld()
    renderPage('/library/1?chapter=2')
    const file = qaFile()
    await drop(file)
    await userEvent.click(await screen.findByRole('button', { name: 'Import as questions' }))
    expect(await screen.findByTestId('where')).toHaveTextContent('/library/1/import-questions?chapter=2')
    expect(takeHandedOver()).toBe(file)
  })

  it('Upload as a document uploads exactly as before', async () => {
    const world = setupWorld({ documents: [doc()] })
    renderPage()
    await drop(qaFile())
    await userEvent.click(await screen.findByRole('button', { name: 'Upload as a document' }))
    await waitFor(() => expect(uploads(world)).toHaveLength(1))
    const body = String(uploads(world)[0].body)
    expect(body).toContain('name="file"')
    expect(screen.queryByText(/This looks like questions and answers/)).toBeNull()
  })

  it('Cancel drops the file and leaves the drop zone usable', async () => {
    const world = setupWorld({ documents: [doc()] })
    renderPage()
    await drop(qaFile())
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(/This looks like questions and answers/)).toBeNull()
    expect(world.requests.filter((r) => r.method === 'POST')).toEqual([])
    expect(screen.getByRole('button', { name: /Drop a PDF/ })).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('a CSV file can only be imported or cancelled', async () => {
    const world = setupWorld({ documents: [doc()] })
    renderPage()
    await drop(new File(['question;answer\n'], 'set.csv', { type: 'text/csv' }))
    expect(await screen.findByRole('button', { name: 'Import as questions' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload as a document' })).toBeNull()
    expect(uploads(world)).toEqual([])
  })

  it('ordinary text and PDF files upload at once', async () => {
    const world = setupWorld({ documents: [doc()] })
    renderPage()
    await drop(new File(['Ateny były polis.'], 'notatki.txt', { type: 'text/plain' }))
    await waitFor(() => expect(uploads(world)).toHaveLength(1))
    await drop(new File(['%PDF'], 'ksiazka.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(uploads(world)).toHaveLength(2))
    expect(screen.queryByText(/This looks like questions and answers/)).toBeNull()
  })
})

describe('SubjectPage: an empty subject', () => {
  it('shows both starting points side by side', async () => {
    setupWorld()
    renderPage()
    expect(await screen.findByRole('heading', { level: 2, name: 'Add the first document' })).toBeInTheDocument()
    const upload = screen.getByRole('heading', { level: 3, name: 'Upload study materials' })
    const importing = screen.getByRole('heading', { level: 3, name: 'Import questions and answers' })
    const columns = upload.parentElement!.parentElement!
    expect(columns).toHaveClass('cols-2')
    expect(importing.parentElement!.parentElement).toBe(columns)
    expect(upload.parentElement!.querySelector('.drop')).not.toBeNull()
    const start = importing.parentElement!
    expect(start).toHaveTextContent('Have ready-made questions and answers? Import them as they are.')
    expect(start).toHaveTextContent('A CSV or TSV table, or plain text with Q: and A: lines.')
    expect(start.querySelector('a.btn')).toHaveAttribute('href', '/library/1/import-questions')
  })

  it('with a document the link sits under the drop zone', async () => {
    setupWorld({ documents: [doc()] })
    renderPage()
    expect(await screen.findByRole('link', { name: 'Import questions and answers' })).not.toHaveClass('btn')
    expect(document.querySelector('.cols-2 .drop')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Upload study materials' })).toBeNull()
  })
})
