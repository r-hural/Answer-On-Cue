import { describe, expect, it } from 'vitest'
import { listLanguages } from './api'

describe('library api: languages', () => {
  it('lists the languages alphabetically by English name, whatever the server order', async () => {
    // The default handler answers in the server order: Polish first.
    const rows = await listLanguages()
    expect(rows.map((row) => row.name_en)).toEqual([
      'English',
      'French',
      'German',
      'Italian',
      'Polish',
      'Spanish',
      'Ukrainian',
    ])
  })
})
