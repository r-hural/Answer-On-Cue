/** A first look, in the browser and without a request, at a file chosen for the normal upload:
 * does it look like questions and answers that should be imported instead? */

export const QA_LOOK_MAX_BYTES = 2 * 1024 * 1024

/** A part marker as the import reads it: optional "#" marks and "**" bold around Q, A or Topic. */
const MARKER = /^[ \t]*(?:#+[ \t]*)?(?:\*\*[ \t]*)?(q|a|topic)[ \t]*(?:\*\*[ \t]*)?:/i

/** At least two Q: lines, each followed by an A: line before the next Q: line. */
export function textLooksLikeQa(text: string): boolean {
  let questions = 0
  let open = false
  for (const line of text.split(/\r\n|\n|\r/)) {
    const marker = MARKER.exec(line)?.[1]?.toLowerCase()
    if (marker === 'q') {
      if (open) return false
      questions += 1
      open = true
    } else if (marker === 'a') {
      open = false
    }
  }
  return questions >= 2 && !open
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot).toLowerCase()
}

/** 'table' for any CSV or TSV file (not read), 'blocks' for a TXT or MD file of at most
 * QA_LOOK_MAX_BYTES whose text looks like questions and answers, else null. */
export async function looksLikeQa(file: File): Promise<'table' | 'blocks' | null> {
  const ext = extension(file.name)
  if (ext === '.csv' || ext === '.tsv') return 'table'
  if ((ext !== '.txt' && ext !== '.md') || file.size > QA_LOOK_MAX_BYTES) return null
  return textLooksLikeQa(await file.text()) ? 'blocks' : null
}
