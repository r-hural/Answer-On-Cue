import { useState } from 'react'
import { type Preferences, savePreferences } from './api'
import { type Note, NoteNotice } from '../../ui/Notice'
import { forgetStoredRoundDefaults, type RoundDefaults, roundDefaults, toPatch } from './roundDefaults'
import { settingsStrings } from './strings'

const s = settingsStrings.roundDefaults

type NumberKey = 'questionCount' | 'prepSeconds' | 'answerSeconds' | 'followUpPrepSeconds' | 'followUpAnswerSeconds' | 'extensionCount'
/** The number fields in page order, with the server's ranges: a value outside is named before anything is sent. */
const NUMBER_FIELDS: { key: NumberKey; label: string; min: number; max: number }[] = [
  { key: 'questionCount', label: s.count, min: 1, max: 30 },
  { key: 'followUpPrepSeconds', label: s.followUpPrep, min: 0, max: 600 },
  { key: 'followUpAnswerSeconds', label: s.followUpAnswer, min: 5, max: 600 },
  { key: 'extensionCount', label: s.extensionCount, min: 1, max: 10 },
  { key: 'prepSeconds', label: s.prep, min: 0, max: 600 },
  { key: 'answerSeconds', label: s.answer, min: 5, max: 600 },
]
const NUMBER_KEYS = NUMBER_FIELDS.map((field) => field.key)
const fieldOf = (key: NumberKey) => NUMBER_FIELDS.find((field) => field.key === key) as (typeof NUMBER_FIELDS)[number]

/** The defaults of every round setting but the subject and scope; one Save sends all 17. */
export function RoundDefaultsSection({
  preferences,
  onSaved,
}: {
  preferences: Preferences
  onSaved: (preferences: Preferences) => void
}) {
  const [values, setValues] = useState<RoundDefaults>(() => roundDefaults(preferences))
  // the number fields as typed; checked against their ranges on Save, then sent as numbers
  const [numbers, setNumbers] = useState<Record<NumberKey, string>>(() => {
    const initial = roundDefaults(preferences)
    return Object.fromEntries(NUMBER_KEYS.map((key) => [key, String(initial[key])])) as Record<NumberKey, string>
  })
  const [message, setMessage] = useState<Note | null>(null)

  const set = (patch: Partial<RoundDefaults>) => setValues((current) => ({ ...current, ...patch }))
  const number = (key: NumberKey, id: string, disabled = false, hint?: string) => {
    const { label, min, max } = fieldOf(key)
    return (
      <div className="field">
        <label className="label" htmlFor={id}>
          {label}
        </label>
        <input
          className="input"
          id={id}
          type="number"
          min={min}
          max={max}
          value={numbers[key]}
          disabled={disabled}
          onChange={(event) => setNumbers((current) => ({ ...current, [key]: event.target.value }))}
        />
        {hint && <span className="hint">{hint}</span>}
      </div>
    )
  }
  const exam = values.feedback === 'exam'

  async function save() {
    const sent: RoundDefaults = { ...values }
    for (const { key, label, min, max } of NUMBER_FIELDS) {
      const text = numbers[key].trim()
      const value = Number(text)
      // an empty or out-of-range field is named here: the server's refusal does not say which one
      if (text === '' || !Number.isInteger(value) || value < min || value > max) {
        setMessage({ text: s.outOfRange(label, min, max), error: true })
        return
      }
      sent[key] = value
    }
    try {
      const saved = await savePreferences(toPatch(sent))
      // the next New round in this tab takes the new defaults (its subject, scope and voice stay)
      forgetStoredRoundDefaults()
      onSaved(saved)
      setMessage({ text: s.saved, error: false })
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true })
    }
  }

  return (
    <section className="set" id="targets" aria-labelledby="targets-title">
      <h2 id="targets-title">{s.title}</h2>

      <h3 className="mt-4">{s.groups.questions}</h3>
      <div className="fields">
        {number('questionCount', 't-n')}
        <div className="field">
          <label className="label" htmlFor="rd-style">
            {s.style}
          </label>
          <select className="select" id="rd-style" value={values.style} onChange={(e) => set({ style: e.target.value as RoundDefaults['style'] })}>
            {(['mixed', 'short', 'open'] as const).map((value) => (
              <option key={value} value={value}>
                {s.styles[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="rd-diff">
            {s.difficulty}
          </label>
          <select
            className="select"
            id="rd-diff"
            value={values.difficulty}
            onChange={(e) => set({ difficulty: e.target.value as RoundDefaults['difficulty'] })}
          >
            {(['mixed', 'recall', 'apply', 'analysis'] as const).map((value) => (
              <option key={value} value={value}>
                {s.difficulties[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="rd-src">
            {s.source}
          </label>
          <select
            className="select"
            id="rd-src"
            value={values.sourcePolicy}
            onChange={(e) => set({ sourcePolicy: e.target.value as RoundDefaults['sourcePolicy'] })}
          >
            {(['materials', 'all'] as const).map((value) => (
              <option key={value} value={value}>
                {s.sources[value]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <h3>{s.groups.round}</h3>
      <div className="fields">
        <div className="field">
          <label className="label" htmlFor="rd-type">
            {s.type}
          </label>
          <select className="select" id="rd-type" value={values.roundType} onChange={(e) => set({ roundType: e.target.value as RoundDefaults['roundType'] })}>
            {(['standard', 'adaptive'] as const).map((value) => (
              <option key={value} value={value}>
                {s.types[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="rd-fb">
            {s.feedback}
          </label>
          <select className="select" id="rd-fb" value={values.feedback} onChange={(e) => set({ feedback: e.target.value as RoundDefaults['feedback'] })}>
            {(['practice', 'exam'] as const).map((value) => (
              <option key={value} value={value}>
                {s.feedbacks[value]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="options subgroup">
        <label className="check">
          <input type="checkbox" id="rd-fu" checked={values.followUps} onChange={(e) => set({ followUps: e.target.checked })} /> {s.followUps}
        </label>
      </div>
      <div className="fields">
        {number('followUpPrepSeconds', 'rd-fup', !values.followUps)}
        {number('followUpAnswerSeconds', 'rd-fua', !values.followUps)}
      </div>
      <div className="options subgroup">
        <label className="check">
          <input type="checkbox" id="rd-ext" checked={values.extension} onChange={(e) => set({ extension: e.target.checked })} /> {s.extension}
        </label>
      </div>
      <div className="fields inline">{number('extensionCount', 'rd-extn', !values.extension)}</div>
      <div className="options subgroup">
        <label className="check">
          <input
            type="checkbox"
            id="rd-again"
            // exam feedback: shown off and disabled; the stored value comes back with practice feedback
            checked={values.immediateRepeat && !exam}
            disabled={exam}
            aria-describedby={exam ? 'rd-again-hint' : undefined}
            onChange={(e) => set({ immediateRepeat: e.target.checked })}
          />{' '}
          {s.again}
        </label>
        {exam && (
          <span className="hint" id="rd-again-hint">
            {s.againNeedsPractice}
          </span>
        )}
        <label className="check">
          <input type="checkbox" id="rd-retry" checked={values.retryRound} onChange={(e) => set({ retryRound: e.target.checked })} /> {s.retry}
        </label>
      </div>

      <h3>{s.groups.timers}</h3>
      <div className="fields">
        {number('prepSeconds', 't-p', false, s.prepHint)}
        {number('answerSeconds', 't-s')}
      </div>

      <h3>{s.groups.reading}</h3>
      <div className="options">
        <label className="check">
          <input
            type="checkbox"
            id="rd-aloud"
            checked={values.readAloud}
            aria-describedby="rd-aloud-hint"
            onChange={(e) => set({ readAloud: e.target.checked })}
          />{' '}
          {s.readAloud}
        </label>
      </div>
      <span className="hint" id="rd-aloud-hint">
        {s.readAloudHint}
      </span>
      <div className="field">
        <label className="label" htmlFor="rd-start">
          {s.answerStart}
        </label>
        <select
          className="select"
          id="rd-start"
          value={values.answerStart}
          onChange={(e) => set({ answerStart: e.target.value as RoundDefaults['answerStart'] })}
        >
          {(['speech', 'key'] as const).map((value) => (
            <option key={value} value={value}>
              {s.answerStarts[value]}
            </option>
          ))}
        </select>
      </div>

      <p className="hint">{s.scopeHint}</p>
      <p className="hint">{s.applyHint}</p>
      <p className="hint">{s.quickHint}</p>
      <div className="actions">
        <button type="button" className="btn" onClick={save}>
          {s.save}
        </button>
      </div>
      <NoteNotice note={message} />
    </section>
  )
}
