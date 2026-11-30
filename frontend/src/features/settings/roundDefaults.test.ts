import { afterEach, describe, expect, it } from 'vitest'
import { defaultForm, STORAGE_KEY } from '../rounds/setup'
import type { Preferences } from './api'
import {
  BUILT_IN,
  forgetStoredRoundDefaults,
  PRACTICE_FORM_KEY,
  ROUND_FORM_KEYS,
  roundDefaults,
  toPatch,
} from './roundDefaults'

const FULL: Partial<Preferences> = {
  round_question_count: 4,
  round_prep_seconds: 12,
  round_answer_seconds: 45,
  round_read_aloud: false,
  round_answer_start: 'key',
  round_feedback_timing: 'exam',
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

afterEach(() => sessionStorage.clear())

describe('roundDefaults', () => {
  it('gives the built-in values without preferences', () => {
    expect(roundDefaults({})).toEqual(BUILT_IN)
    expect(roundDefaults(null)).toEqual(BUILT_IN)
    expect(roundDefaults(undefined)).toEqual(BUILT_IN)
  })

  it('maps each of the 17 preferences', () => {
    expect(roundDefaults(FULL)).toEqual({
      questionCount: 4,
      prepSeconds: 12,
      answerSeconds: 45,
      readAloud: false,
      answerStart: 'key',
      feedback: 'exam',
      roundType: 'adaptive',
      sourcePolicy: 'materials',
      style: 'open',
      difficulty: 'analysis',
      followUps: false,
      followUpPrepSeconds: 5,
      followUpAnswerSeconds: 30,
      extension: true,
      extensionCount: 2,
      immediateRepeat: false,
      retryRound: false,
    })
  })

  it('mixes a partial object with the built-in values', () => {
    expect(roundDefaults({ round_question_count: 7, round_answer_start: 'key' })).toEqual({
      ...BUILT_IN,
      questionCount: 7,
      answerStart: 'key',
    })
  })
})

describe('toPatch', () => {
  it('has exactly the 17 round fields with the default values', () => {
    expect(toPatch(BUILT_IN)).toEqual({
      round_question_count: 10,
      round_prep_seconds: 30,
      round_answer_seconds: 120,
      round_read_aloud: true,
      round_answer_start: 'speech',
      round_feedback_timing: 'practice',
      round_type: 'standard',
      round_source_policy: 'all',
      round_style: 'mixed',
      round_difficulty: 'mixed',
      round_follow_ups: true,
      round_follow_up_prep_seconds: 15,
      round_follow_up_answer_seconds: 60,
      round_extension: false,
      round_extension_count: 3,
      round_immediate_repeat: true,
      round_retry_round: true,
    })
    expect(toPatch(roundDefaults(FULL))).toEqual(FULL)
  })
})

describe('parity with the setup form', () => {
  it('each built-in value equals the new form', () => {
    const form = defaultForm() as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(BUILT_IN)) expect(form[key], key).toEqual(value)
  })

  it('names the 17 keys and the same storage key', () => {
    expect([...ROUND_FORM_KEYS].sort()).toEqual(Object.keys(BUILT_IN).sort())
    expect(ROUND_FORM_KEYS).toHaveLength(17)
    expect(PRACTICE_FORM_KEY).toBe(STORAGE_KEY)
  })
})

describe('forgetStoredRoundDefaults', () => {
  it('drops the 17 round keys and keeps subject, scope and voice', () => {
    const stored = {
      ...defaultForm(),
      subjectId: 2,
      scopeKind: 'topics',
      topicIds: [11],
      documentIds: [3],
      chapterId: 5,
      audio: 'piper',
      voice: 'v',
      rate: 1.1,
    }
    sessionStorage.setItem(PRACTICE_FORM_KEY, JSON.stringify(stored))
    forgetStoredRoundDefaults()
    const left = JSON.parse(sessionStorage.getItem(PRACTICE_FORM_KEY) as string) as Record<string, unknown>
    for (const key of ROUND_FORM_KEYS) expect(left, key).not.toHaveProperty(key)
    expect(left).toMatchObject({
      subjectId: 2,
      scopeKind: 'topics',
      topicIds: [11],
      documentIds: [3],
      chapterId: 5,
      audio: 'piper',
      voice: 'v',
      rate: 1.1,
    })
  })

  it('drops a stored "off" engine', () => {
    sessionStorage.setItem(PRACTICE_FORM_KEY, JSON.stringify({ subjectId: 1, audio: 'off', questionCount: 4 }))
    forgetStoredRoundDefaults()
    expect(JSON.parse(sessionStorage.getItem(PRACTICE_FORM_KEY) as string)).toEqual({ subjectId: 1 })
  })

  it('writes nothing when nothing is stored', () => {
    forgetStoredRoundDefaults()
    expect(sessionStorage.getItem(PRACTICE_FORM_KEY)).toBeNull()
  })

  it('leaves broken JSON as it is', () => {
    sessionStorage.setItem(PRACTICE_FORM_KEY, '{broken')
    expect(() => forgetStoredRoundDefaults()).not.toThrow()
    expect(sessionStorage.getItem(PRACTICE_FORM_KEY)).toBe('{broken')
  })
})
