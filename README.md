# AnswerOnCue: oral exam practice with AI feedback

AnswerOnCue is an oral exam practice app for Windows. You load your own study materials (PDF,
DOCX, TXT or Markdown) or import ready-made questions and answers, the app turns them into topics
and exam questions, asks them one at a time
(read aloud if you like), records your spoken answer within a time limit, and gives feedback on
what you got right, what you missed, your grammar and wording, and your fluency (pauses and filler
words). Summaries and trends show how you improve per subject and topic.
[Install it with one PowerShell line.](#install)

The interface is in English. The exam content (materials, questions, answers and feedback) can be
in English, French, German, Italian, Polish, Spanish or Ukrainian, chosen per subject. Polish is
enabled at first; turn on the others in Settings.

- Windows 10 or 11 only. No administrator rights needed.
- Runs on your computer and opens in your browser at `http://answer-on-cue.localhost:8770`
  (local only; nothing is added to the Windows hosts file).
- Uses AI services with your own API keys (see below). An internet connection is needed for them.

## Demo video

One oral exam practice round, from the question to the AI feedback.

[![AnswerOnCue demo: AI oral exam practice, one round from question to feedback (YouTube)](docs/screenshots/00-demo-video.jpg)](https://youtu.be/EUqhSDx9gOY)

**[▶ Watch the demo on YouTube](https://youtu.be/EUqhSDx9gOY)**

## Who it's for

- **Oral exam preparation** for students: practise answering out loud from your own lecture notes
  instead of rereading them.
- **Exam preparation in seven languages**: English, French, German, Italian, Polish, Spanish or
  Ukrainian, chosen per subject, so each subject is practised in the language of its exam.
- **Speaking practice** for students who learn a subject in their second language: you practise
  the subject and the language together, and your grammar mistakes are quoted and corrected.
- **Fewer filler words** for native speakers: "um" and "basically" are counted and long pauses
  are timed, so you can watch them drop from round to round.
- **Mock oral exam** for teachers, tutors and parents: load the material or import your own
  question list once; the student runs a
  timed round alone, and you go through the feedback together afterwards.
- **Local-first, open-source study app** for developers: GPL-3.0, your own API keys, no accounts,
  no telemetry, and you can run it from source.

## How it works

1. **Your notes become topics and questions.** Load PDF, DOCX, TXT or Markdown files; the app
   splits them into topics with key terms and writes exam questions for each. Already have a
   question list? Import it with its answers instead.
2. **Answer out loud against the clock.** The question is read aloud if you like, a preparation
   timer runs, and recording starts when you start speaking.
3. **Get feedback on what you said and how you said it.** Facts, grammar and wording, then speed
   and fluency.
4. **Track your progress.** Scores for knowledge and language next to speed and fluency, per
   round, subject and topic.

### Screenshots

| Your notes as topics | Answering against the clock |
|---|---|
| ![AnswerOnCue library: study notes turned into topics with key terms](docs/screenshots/03-subject.png) | ![AnswerOnCue oral exam practice: answering a question against a 2-minute timer](docs/screenshots/05-answering.png) |
| **Grammar and wording feedback** | **Speed and fluency feedback** |
| ![AnswerOnCue AI feedback on grammar and wording, with quoted corrections](docs/screenshots/07-feedback-language.png) | ![AnswerOnCue fluency feedback: pace, pauses and filler words](docs/screenshots/08-feedback-delivery.png) |
| **Feedback on facts** | **Round results** |
| ![AnswerOnCue AI feedback on facts: factual errors quoted from the answer](docs/screenshots/06-feedback-facts.png) | ![AnswerOnCue round results: correctness, completeness, language and fluency scores](docs/screenshots/09-results.png) |

<details>
<summary>More screenshots: round setup and settings</summary>

![AnswerOnCue round setup with the estimated AI cost](docs/screenshots/04-round-setup.png)

![AnswerOnCue settings: AI providers and API keys](docs/screenshots/01-settings-providers.png)

![AnswerOnCue settings: exam content languages](docs/screenshots/02-settings-languages.png)

</details>

## What it does

- **AI question generator**: turns your PDF, DOCX, TXT or Markdown notes into topics and exam
  questions; you can edit or retire any question.
- **Question and answer import**: bring a ready-made set from a CSV or TSV table or a text file
  with `Q:` and `A:` lines. The questions and answers are kept as written; the AI only derives the
  key points used to grade your answer. A preview and the estimated cost come first.
- **Exam simulator**: questions read aloud if you like, separate preparation and answer timers,
  and recording that starts when you speak.
- **AI feedback on content**: factual errors quoted from your answer, what you missed, and the
  correct extra details you gave.
- **Grammar and wording feedback**: each mistake quoted, with a better wording and a short reason.
- **Fluency measures**: preparation time used, start of speech, pace, long pauses and filler words.
- **Follow-up questions** after an answer.
- **Cost estimate before each round**: the round setup shows the estimated AI cost and this
  month's total before you start.
- **Progress tracking**: scores for correctness, completeness, facts and language; trends per
  subject and topic; a coverage map of what you have not practised yet.
- **AI study tool that keeps your data on your PC**: backup, export and restore; AI services
  through your own OpenAI or Anthropic keys, with an optional monthly spending ceiling.

## How it helps you study

- **Active recall**, out loud: you answer from memory, as you will in the exam.
- **Retrieval practice** against the clock: timed questions train you to find the answer under
  pressure, not only to recognise it.
- **Feynman technique**: explain a topic in your own words, then see which points from your notes
  you left out.
- **Know what you don't know**: topics are marked as improving, needing work or not practised yet,
  so you know what to do next.
- **Less time writing questions**: the app writes them from your notes, and you spend the time
  answering.
- **A Quizlet alternative for spoken exams**: flashcards check that you recognise an answer; an
  oral exam checks that you can explain it.

## What it doesn't do

- It does not score pronunciation or intonation: the feedback covers content, grammar, wording,
  timing and fillers.
- Windows 10 or 11 only.
- It needs your own API key for the AI services; their use is billed by the provider (the app
  shows an estimate before each round).

## Install

Open PowerShell and run:

```powershell
irm https://github.com/r-hural/Answer-On-Cue/releases/latest/download/install.ps1 | iex
```

The installer downloads [uv](https://github.com/astral-sh/uv) (a pinned version, checked
against its SHA-256), a private copy of Python 3.13 and the app package from this repository's
latest release (also checked against its SHA-256). It does not change your `PATH` or need
Python or Node on the computer. It creates an "AnswerOnCue" shortcut on the desktop and in the
Start menu and starts the app.

To stop the app, use "Close" in the header.

## API keys and what goes where

Add the keys on the Settings page (they are stored in `settings.env` in your data folder and
shown masked). You need at least one key for the AI features:

| Provider | Used for | What is sent |
|---|---|---|
| OpenAI | transcribing your spoken answers; generating questions and assessing answers (when OpenAI is chosen); reading questions aloud with an OpenAI voice (when chosen) | your answer recordings; excerpts of your materials, imported questions and answers, the questions, the transcripts; the question text |
| Anthropic | generating questions and assessing answers (when Anthropic is chosen) | excerpts of your materials, imported questions and answers, the questions, the transcripts |
| Azure Speech (optional) | reading questions aloud with an Azure voice | the question text |

Reading questions aloud can also use Piper, a voice that runs on your computer (the voice model
is downloaded once from Hugging Face), or your browser's own voice. The Program page checks
this repository's GitHub releases for updates.

Nothing else leaves your computer: no accounts, no telemetry.

## Your data

Everything is stored in `%LOCALAPPDATA%\AnswerOnCue\data`: the database, your uploaded
materials, recordings, voices, API keys (`settings.env`), database backups and logs. The data
survives updates. Settings has backup, export and restore, and can delete recordings.

- Program files: `%LOCALAPPDATA%\AnswerOnCue\app\<version>`.
- Update: the Program page, "Check again", then "Update". The database is copied before it
  changes; a failed update restores the copy and starts the previous version.

## Uninstall

Use the "Uninstall AnswerOnCue" shortcut in the Start menu, or run
`%LOCALAPPDATA%\AnswerOnCue\uninstall.ps1`. It asks whether to delete your data as well (type
`YES`).

## Run from source (developers)

Requirements: Windows, Python 3.13, Node LTS with npm.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dev.ps1 -Build
```

`setup.ps1` creates `backend/.venv`, installs the packages, downloads Chromium for Playwright,
creates `data/` and runs the migrations. `dev.ps1 -Build` builds the interface and starts the
server on `http://127.0.0.1:8000`. Settings use the `AOC_` prefix; for development you can copy
`backend/env-example.txt` to `backend/.env` (never commit it).

Checks: `scripts\check.ps1` runs ruff, pytest, ESLint, Vitest, the build and the Playwright
tests and ends with `CHECK PASSED` (`-SkipE2E` skips Playwright). `scripts\package.ps1` builds
the release package into `release-out\v<version>\`.

## Contributing

Contributions are welcome. Before your first pull request can be merged, you need to agree to the
Contributor License Agreement in CONTRIBUTING.md. It lets the project stay GPL-3.0 for everyone
while the author may also offer it under other terms, including commercial ones.

## Licence

AnswerOnCue is free software under the GNU General Public License v3.0 (see `LICENSE`).
Copyright (C) 2026 r-hural. The bundled fonts (Public Sans, Source Serif 4) are under the SIL
Open Font License (`frontend/src/styles/fonts/`).

Security issues: see `SECURITY.md`.
