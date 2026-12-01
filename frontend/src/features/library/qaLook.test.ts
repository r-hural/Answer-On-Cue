import { describe, expect, it } from 'vitest'
import { QA_LOOK_MAX_BYTES, looksLikeQa, textLooksLikeQa } from './qaLook'

const TWO = 'Q: Kto rządził Atenami?\nA: Zgromadzenie.\n\nQ: Czym była Rada?\nA: Organem.\n'

describe('textLooksLikeQa', () => {
  it('needs at least two answered questions', () => {
    expect(textLooksLikeQa(TWO)).toBe(true)
    expect(textLooksLikeQa('q: Pierwsze?\na: Tak.\nq: Drugie?\na: Nie.')).toBe(true)
    expect(textLooksLikeQa('**Q:** Pierwsze?\n**A:** Tak.\r\n**Q:** Drugie?\r\n**A:** Nie.')).toBe(true)
    expect(textLooksLikeQa('Q: Jedyne?\nA: Tak.\n')).toBe(false)
    expect(textLooksLikeQa('Q: Pierwsze?\nQ: Drugie?\nA: Tak.\n')).toBe(false)
    expect(textLooksLikeQa('Q: Pierwsze?\nA: Tak.\nQ: Drugie bez odpowiedzi?\n')).toBe(false)
  })

  it('is false for prose', () => {
    expect(textLooksLikeQa('Ateny były polis.\nSparta też.\n')).toBe(false)
    expect(textLooksLikeQa('Notatki z wykładu.\nQ: to skrót od question.\nDalszy tekst.\n')).toBe(false)
  })
})

describe('looksLikeQa', () => {
  it('takes every CSV and TSV file as a table without reading it', async () => {
    const unreadable = new File(['x'], 'a.csv')
    Object.defineProperty(unreadable, 'text', {
      value: () => Promise.reject(new Error('must not be read')),
    })
    expect(await looksLikeQa(unreadable)).toBe('table')
    expect(await looksLikeQa(new File(['x'], 'a.TSV'))).toBe('table')
  })

  it('reads TXT and MD files up to the limit', async () => {
    expect(await looksLikeQa(new File([TWO], 'pytania.txt'))).toBe('blocks')
    expect(await looksLikeQa(new File([TWO], 'pytania.md'))).toBe('blocks')
    expect(await looksLikeQa(new File(['Ateny były polis.'], 'notatki.txt'))).toBeNull()
    expect(await looksLikeQa(new File(['%PDF'], 'ksiazka.pdf'))).toBeNull()
    const large = new File([TWO, 'x'.repeat(QA_LOOK_MAX_BYTES)], 'duze.txt')
    expect(await looksLikeQa(large)).toBeNull()
  })
})
