# Changelog

## 0.2.1

- README: describes question and answer import.

## 0.2.0

- Ready-made questions and answers: a subject can import a set of questions with their answers
  from a CSV or TSV table (question, answer and an optional topic column) or from a text file
  with `Q:`, `A:` and `Topic:` lines (UTF-8, up to 2 MB and 500 questions). The questions and
  answers go into the question bank as written; the AI only derives the key points used to grade
  an answer. The import page shows a preview and the estimated cost first, and nothing is stored
  or paid for before you choose Import. Duplicates are skipped and reported.
- Imported sets appear on the subject page with an "Imported" label and take part in rounds,
  coverage, backup and deletion like other questions. An empty subject offers both starting
  points: uploading materials or importing questions and answers.
- When a file chosen for upload looks like questions and answers, the app offers to import it as
  questions instead.
- README and repository description: the content languages are listed alphabetically.

## 0.1.4

- Round defaults: a new Settings section sets the defaults for new rounds (number, style,
  difficulty and source of questions, round type, feedback timing, follow-ups, timers, answering
  again and retries). The round setup page starts from them, and quick practice uses the question
  count, the timers, reading aloud and the answer mode.
- Reading questions aloud can be turned off for a round: the question is then only shown on the
  screen.
- A new way to start the answer: "Press a key to start the answer". Recording starts when you
  press Space or "Answer now", or when the preparation time ends, and nothing is recorded while
  you prepare. Starting to speak remains the default.
- Languages are listed in one alphabetical order everywhere, and the Languages section in
  Settings is tidier.
- README: demo video, screenshots and feature overview; repository description and topics updated.

## 0.1.3

- The app now opens at `http://answer-on-cue.localhost:8770` instead of `http://127.0.0.1:8770`.
  It still runs only on your computer. The browser treats the new address as a new site, so it
  asks for the microphone once more, and old bookmarks should be updated.
- Questions read aloud by a Piper, Azure or OpenAI voice no longer wait for their voice to be
  made: the next question's voice is prepared while you answer, and the first one while the
  microphone is checked. A question still waiting for its voice shows "Preparing the question…"
  and appears together with the reading (after 10 seconds at most).
- Spinners show the waits: preparing the voice, the steps of assessing an answer, and pages
  that are loading.
- Piper voices no longer crash the app on computers with an older Microsoft Visual C++
  Redistributable. Piper needs version 14.40 or later; with an older one, reading a question or
  previewing a Piper voice shows a message with the download link, and another voice can be
  chosen in Settings. The installer warns about it too.

## 0.1.1

- The repository's secret scan no longer reports the made-up keys used in the tests.

## 0.1.0 (first public release)

- Study materials: upload PDF, DOCX, TXT or Markdown files into subjects, group books into
  chapters, replace a document with a new version, and see the topics found in each.
- Questions: generated from your materials (only your materials, or expanded with general
  knowledge), with expected answers and scoring rubrics; review, edit and approve them.
- Exam rounds: standard and adaptive rounds with separate preparation and answer
  timers, optional examiner follow-ups, immediate repetition, end-of-round retries, pause and
  resume. Questions can be read aloud (Piper, Azure Speech or the browser's voice).
- Spoken answers: recorded in the browser, transcribed, and assessed for content, language and
  fluency, with a model answer when an answer is weak.
- Content languages: Polish, English, German, French, Spanish, Italian and Ukrainian, chosen
  per subject; questions, assessment and feedback follow the subject's language.
- Progress: round summaries, history, coverage by topic and trends over time.
- Costs: an estimate before paid work, usage per provider, and spending limits.
- Settings: API keys (stored locally, shown masked), voice choice, microphone test, backup,
  export, restore and deleting recordings.
- Windows installer with one PowerShell command; in-app updates; uninstaller.
