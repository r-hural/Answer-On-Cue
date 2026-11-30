import type { Preferences } from './api'

/** The defaults of every round setting (Settings → Round defaults); the keys are SetupForm keys too. */
export interface RoundDefaults {
  questionCount: number
  style: 'short' | 'open' | 'mixed'
  difficulty: 'recall' | 'apply' | 'analysis' | 'mixed'
  sourcePolicy: 'materials' | 'all'
  roundType: 'standard' | 'adaptive'
  feedback: 'practice' | 'exam'
  followUps: boolean
  followUpPrepSeconds: number
  followUpAnswerSeconds: number
  extension: boolean
  extensionCount: number
  immediateRepeat: boolean
  retryRound: boolean
  prepSeconds: number
  answerSeconds: number
  readAloud: boolean
  answerStart: 'speech' | 'key'
}

/** The built-in values: the same as a new setup form. */
export const BUILT_IN: RoundDefaults = {
  questionCount: 10,
  style: 'mixed',
  difficulty: 'mixed',
  sourcePolicy: 'all',
  roundType: 'standard',
  feedback: 'practice',
  followUps: true,
  followUpPrepSeconds: 15,
  followUpAnswerSeconds: 60,
  extension: false,
  extensionCount: 3,
  immediateRepeat: true,
  retryRound: true,
  prepSeconds: 30,
  answerSeconds: 120,
  readAloud: true,
  answerStart: 'speech',
}

/** Each form key and the preference that holds its default. */
const PREFERENCE_OF = {
  questionCount: 'round_question_count',
  style: 'round_style',
  difficulty: 'round_difficulty',
  sourcePolicy: 'round_source_policy',
  roundType: 'round_type',
  feedback: 'round_feedback_timing',
  followUps: 'round_follow_ups',
  followUpPrepSeconds: 'round_follow_up_prep_seconds',
  followUpAnswerSeconds: 'round_follow_up_answer_seconds',
  extension: 'round_extension',
  extensionCount: 'round_extension_count',
  immediateRepeat: 'round_immediate_repeat',
  retryRound: 'round_retry_round',
  prepSeconds: 'round_prep_seconds',
  answerSeconds: 'round_answer_seconds',
  readAloud: 'round_read_aloud',
  answerStart: 'round_answer_start',
} as const satisfies Record<keyof RoundDefaults, keyof Preferences>

/** The 17 round-default keys (of RoundDefaults and of the setup form). */
export const ROUND_FORM_KEYS: readonly string[] = Object.keys(BUILT_IN)

/** The setup page's stored form in this tab (the same text as rounds/setup.ts STORAGE_KEY). */
export const PRACTICE_FORM_KEY = 'aoc.practiceForm'

/** Each field from the preferences, else the built-in value (an older server sends none of the new ones). */
export function roundDefaults(preferences: Partial<Preferences> | null | undefined): RoundDefaults {
  const result: Record<string, unknown> = { ...BUILT_IN }
  for (const key of Object.keys(PREFERENCE_OF) as (keyof RoundDefaults)[]) {
    const value = preferences?.[PREFERENCE_OF[key]]
    if (value !== undefined && value !== null) result[key] = value
  }
  return result as unknown as RoundDefaults
}

/** The 17 round_* preferences of these values. */
export function toPatch(values: RoundDefaults): Partial<Preferences> {
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(PREFERENCE_OF) as (keyof RoundDefaults)[]) patch[PREFERENCE_OF[key]] = values[key]
  return patch as Partial<Preferences>
}

/** After a Save of the defaults: the tab's stored round form forgets its round fields (it keeps subject, scope and voice). */
export function forgetStoredRoundDefaults(): void {
  try {
    const text = sessionStorage.getItem(PRACTICE_FORM_KEY)
    if (!text) return
    const stored = JSON.parse(text) as unknown
    if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return
    const form = stored as Record<string, unknown>
    for (const key of ROUND_FORM_KEYS) delete form[key]
    // a form from before the read-aloud setting kept "off" in the engine
    if (form.audio === 'off') delete form.audio
    sessionStorage.setItem(PRACTICE_FORM_KEY, JSON.stringify(form))
  } catch {
    // broken JSON or no storage: nothing to forget
  }
}
