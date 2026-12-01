import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { fetchProvidersStatus, hasGenerationKey } from '../../api/providers'
import { Notice } from '../../ui/Notice'
import { aboutMinutes, usd } from '../costs/format'
import { costsStrings } from '../costs/strings'
import { ContentLanguageHost, useContentLanguage } from '../language/ContentLanguage'
import {
  type Chapter,
  type QaImportOptions,
  type QaPreview,
  type QaRow,
  type Subject,
  getSubject,
  listChapters,
  previewQaImport,
  startQaImport,
} from './api'
import { isChaptered } from './chapters'
import { ChapterField } from './DocumentsPanel'
import { handOver, takeHandedOver } from './importHandoff'
import { libraryStrings } from './strings'

const s = libraryStrings.qaImport

/** The fresh preview in a 409 answer: the file or the bank changed since the check. */
function changedPreview(failure: unknown): QaPreview | null {
  if (!(failure instanceof ApiError) || failure.status !== 409) return null
  const detail = failure.detail as { preview?: QaPreview } | undefined
  return detail?.preview ?? null
}

function Lines({ text }: { text: string }) {
  const lines = text.split('\n')
  return (
    <p className="hint">
      {lines.map((line, index) => (
        <span key={index}>
          {index > 0 && <br />}
          <code>{line}</code>
        </span>
      ))}
    </p>
  )
}

function rowStatus(row: QaRow): string {
  if (row.status === 'problem') return row.problems.map((p) => s.problems[p] ?? p).join(', ')
  if (row.duplicate_in_bank) return s.duplicateInBank
  if (row.duplicate_of_row !== null) return s.duplicateOfRow(row.duplicate_of_row)
  return ''
}

function PreviewTable({ preview }: { preview: QaPreview }) {
  const cl = useContentLanguage()
  return (
    <div className="table-wrap mt-4">
      <table className="table wide">
        <thead>
          <tr>
            <th scope="col" className="r">
              {s.columns.row}
            </th>
            <th scope="col">{s.columns.question}</th>
            <th scope="col">{s.columns.answer}</th>
            <th scope="col">{s.columns.topic}</th>
            <th scope="col">{s.columns.status}</th>
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((row) => {
            const reason = rowStatus(row)
            return (
              <tr key={row.row}>
                <td className="r num">{row.row}</td>
                <td className="content" lang={cl.bcp47}>
                  {cl.typeset(row.question)}
                </td>
                <td className="content" lang={cl.bcp47}>
                  {cl.typeset(row.answer)}
                  {row.answer_chars > row.answer.length ? '…' : ''}
                </td>
                <td className="content" lang={cl.bcp47}>
                  {row.topic ?? ''}
                </td>
                <td>
                  <span className={row.status === 'ok' ? 'chip ok' : 'chip'}>{s.status[row.status]}</span>
                  {reason && <span className="small muted"> {reason}</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function EstimateText({ preview }: { preview: QaPreview }) {
  const value = preview.estimate
  const left = value.month.remaining_usd
  return (
    <p className="hint num mt-4">
      {costsStrings.importLine(value.questions, aboutMinutes(value.minutes), usd(value.usd))}
      {!value.fits && left !== null && (
        <span className="text-error">{costsStrings.onlyLeft(usd(left), usd(value.month.ceiling_usd))}</span>
      )}
    </p>
  )
}

export function ImportQuestionsPage() {
  return <ContentLanguageHost>{(setCode) => <ImportView onLanguage={setCode} />}</ContentLanguageHost>
}

function ImportView({ onLanguage }: { onLanguage: (code: string | null) => void }) {
  const cl = useContentLanguage()
  const subjectId = Number(useParams().subjectId)
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const fromChapter = Number(searchParams.get('chapter')) || null
  const [subject, setSubject] = useState<Subject | null>(null)
  useLayoutEffect(() => onLanguage(subject?.language ?? null), [onLanguage, subject])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [canRun, setCanRun] = useState<boolean | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [chapterName, setChapterName] = useState('')
  const [preview, setPreview] = useState<QaPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [importing, setImporting] = useState(false)

  const options = { title, chapterName }

  const check = useCallback(
    async (chosen: File, sent: QaImportOptions) => {
      setChecking(true)
      setError(null)
      setPreview(null)
      try {
        setPreview(await previewQaImport(subjectId, chosen, sent))
      } catch (failure) {
        setError((failure as Error).message)
      } finally {
        setChecking(false)
      }
    },
    [subjectId],
  )

  useEffect(() => {
    let cancelled = false
    // A file handed over by the upload hint is taken once and checked as soon as the page has
    // loaded; a load cut short hands it back for the next one.
    let handed = takeHandedOver()
    Promise.all([getSubject(subjectId), fetchProvidersStatus()])
      .then(async ([found, status]) => {
        const list = isChaptered(found) ? await listChapters(subjectId) : []
        if (cancelled) return
        setSubject(found)
        setChapters(list)
        setCanRun(hasGenerationKey(status))
        const name = list.find((item) => item.id === fromChapter)?.name ?? ''
        setChapterName(name)
        if (handed) {
          setFile(handed)
          void check(handed, { chapterName: name })
          handed = null
        }
      })
      .catch((failure: Error) => !cancelled && setLoadError(failure.message))
    return () => {
      cancelled = true
      if (handed) handOver(handed)
    }
  }, [subjectId, fromChapter, check])

  async function runImport() {
    if (!file || !preview) return
    setImporting(true)
    setError(null)
    try {
      const started = await startQaImport(subjectId, file, preview.fingerprint, options)
      const chapter = started.document.chapter_id
      navigate(`/library/${subjectId}?${chapter == null ? '' : `chapter=${chapter}&`}job=${started.job_id}`)
    } catch (failure) {
      const fresh = changedPreview(failure)
      if (fresh) setPreview(fresh)
      setError((failure as Error).message)
      setImporting(false)
    }
  }

  if (loadError)
    return (
      <Notice kind="error">
        <p>{loadError}</p>
      </Notice>
    )
  if (!subject || canRun === null) return <p className="muted">{libraryStrings.loading}</p>

  const subjectHref = `/library/${subjectId}`
  const backHref = fromChapter === null ? subjectHref : `${subjectHref}?chapter=${fromChapter}`
  const names = chapters.map((chapter) => chapter.name).filter((name): name is string => !!name)
  const chaptered = chapters.length >= 2

  return (
    <>
      <nav className="crumbs wrap-any" aria-label="Breadcrumb">
        <Link to="/library">{libraryStrings.subject.back}</Link> <span aria-hidden="true">›</span>{' '}
        <Link className="content" to={backHref}>
          {subject.name}
        </Link>{' '}
        <span aria-hidden="true">›</span> <span>{s.title}</span>
      </nav>
      <div className="page-head">
        <div className="min-w-0">
          <h1>{s.title}</h1>
          <p>{s.lead}</p>
        </div>
      </div>

      {!canRun && (
        <Notice kind="warn" className="mb-6">
          <p>
            {libraryStrings.noKey} <Link to="/settings">{libraryStrings.settingsLink}</Link>
          </p>
        </Notice>
      )}

      <div className="cols-2">
        <section aria-labelledby="qa-file-h">
          <h2 id="qa-file-h" className="mb-4">
            {s.fileTitle}
          </h2>
          <div className="field">
            <label className="label" htmlFor="qa-file">
              {s.file}
            </label>
            <input
              className="input"
              id="qa-file"
              type="file"
              accept=".csv,.tsv,.txt,.md"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null)
                setPreview(null)
                setError(null)
              }}
            />
            {file && <p className="hint file-name">{file.name}</p>}
          </div>
          <div className="field mt-4">
            <label className="label" htmlFor="qa-name">
              {s.name}
            </label>
            <input
              className="input content"
              id="qa-name"
              lang={cl.bcp47}
              maxLength={300}
              aria-describedby="qa-name-hint"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <p className="hint" id="qa-name-hint">
              {s.nameHint}
            </p>
          </div>
          <ChapterField
            value={chapterName}
            onChange={setChapterName}
            names={names}
            defaultChapter={chaptered ? chapters[0] : null}
          />
          <div className="actions mt-4">
            <button className="btn" type="button" disabled={!file || checking} onClick={() => file && void check(file, options)}>
              {checking ? s.checking : s.check}
            </button>
          </div>
        </section>

        <section aria-labelledby="qa-format-h">
          <h2 id="qa-format-h" className="mb-4">
            {s.formatTitle}
          </h2>
          <p>{s.formatTable}</p>
          <Lines text={s.exampleTable} />
          <p className="mt-4">{s.formatBlocks}</p>
          <Lines text={s.exampleBlocks} />
        </section>
      </div>

      {error && (
        <Notice kind="error" className="mt-6">
          <p>{error}</p>
        </Notice>
      )}

      {preview && (
        <section className="section" aria-labelledby="qa-check-h">
          <h2 id="qa-check-h" className="mb-4">
            {s.checkTitle}
          </h2>
          <p className="num">
            <span className="file-name">{preview.filename}</span> ·{' '}
            <span>{s.summary(preview.importable, preview.rows_total)}</span>
          </p>
          {preview.importable === 0 && (
            <Notice kind="warn" className="mt-4">
              <p>{s.nothing}</p>
            </Notice>
          )}
          <PreviewTable preview={preview} />
          {preview.topics.length > 0 && (
            <>
              <h3 className="mt-6">{s.topicsTitle}</h3>
              <ul className="rows compact mt-2">
                {preview.topics.map((topic) => (
                  <li key={topic.title}>
                    <span className="content" lang={cl.bcp47}>
                      {topic.title}
                    </span>
                    <span className="muted small num">
                      <span className="chip">{topic.new ? s.topicNew : s.topicExisting}</span>{' '}
                      {s.topicQuestions(topic.questions)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.ignored_columns.length > 0 && (
            <p className="hint mt-4">{s.ignoredColumns(preview.ignored_columns.join(', '))}</p>
          )}
          {preview.ignored_lines > 0 && <p className="hint mt-4">{s.ignoredLines(preview.ignored_lines)}</p>}
          {preview.importable > 0 && <EstimateText preview={preview} />}
          <div className="actions mt-6">
            {preview.importable > 0 && (
              <button
                className="btn primary"
                type="button"
                disabled={!canRun || importing}
                onClick={() => void runImport()}
              >
                {importing ? s.importing : s.importButton(preview.importable)}
              </button>
            )}
            <Link className="btn" to={backHref}>
              {s.cancel}
            </Link>
          </div>
        </section>
      )}
      {!preview && (
        <div className="actions mt-6">
          <Link className="btn" to={backHref}>
            {s.cancel}
          </Link>
        </div>
      )}
    </>
  )
}
