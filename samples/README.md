# Development fixtures

Fake data for testing the app. **Never real training data** — see `athlete/README.md`.

| File | Schema | Use it to test |
|---|---|---|
| `program.sample.json` | `tp-program-1` | A Week-1-only programme already on a phone. Day-only filtering, progression banner past week 1. |
| `program.v2.sample.json` | `tp-program-2` | Every week authored. Day **and** week filtering, no banner. Loads step +2.5 kg per week so switching weeks is visibly different. 4 weeks × 2 days. Its `meta.athleteId` is deliberately `fixture-slug`, which is **not** what slugging `meta.athlete` would give — otherwise a test could not tell the `athleteId` field from the v1 name-slugging fallback. Its `meta.version` is deliberately **3**, for the same reason: a test expecting `1` would also pass against a hard-wired value. Being a revision, it also carries `meta.changeNote` and `meta.reviewedThrough`, so every app test loads a file with them. |
| `session.sample.json` | `tp-session-1` | A log with **no `sets[]` and no `tracking`** — a file exported before either existed. The coach path must still read it, treating missing `tracking` as all-true. |
| `session.v2.sample.json` | `tp-session-2` | Per-set logging. One entry (`Heel-elevated front squat - top set`) has `sets[]` with a 100 → 80 → 80 drop and a flat `load` of `80`; every other entry has `sets: []`. Carries `athleteId` and `tracking`, and the retired `session.amPainNextDay` / `tracking.painNextMorning` pair. |
| `session.v3.sample.json` | `tp-session-3` | The current export. Same session as the v2 file so the two diff cleanly, but with `session.amPainOnWaking` / `tracking.painOnWaking` in place of the next-morning pair, a `programVersion` and a `finishedAt`. It is finished with one exercise not done, so a reader cannot pass by inferring the finish from `done`; the v1 and v2 files have no `finishedAt`, which reads as *not known*. Its waking score (4) is deliberately **not** the v2 file's next-morning score (2) — they measure different mornings, and a reader that treats them as the same field shows up as a wrong number rather than a passing test. Updated for the set-at-a-time logger: every entry now carries a populated `sets[]` (the now-normal shape), one exercise (`Hang power clean`) has a half-point RPE (`"6.5"`) to exercise float parsing, and `Backward sled drag` is `done: false` with 4 of 6 sets logged — an exercise stopped early, not one that was skipped. |

All versions are kept on purpose: the app has to import either programme version without
breaking, because a v1 programme can be sitting in `localStorage` on a phone mid-block, and
the coaching side has to read every session version because logs from all three are already
on disk. Test both programme fixtures after any change to import, filtering, or export.

## Dependency-free tests

| File | Direction it checks |
|---|---|
| `apptest.js` (node) | Account-first entry, isolated sample storage, and the app reading a **good** programme correctly: week filtering, per-set round-trip and export shape. Every control on the main screens has a spoken name that covers its visible words. Today, Calendar, the date view, the notification and a refresh agree with the Programme tab, for v1, v2 and in-order programmes. |
| `contrasttest.js` (node) | Text reaches 4.5:1 on every surface it sits on, in every palette, mode and accent, and on `privacy.html`. It fails on a theme colour or a tinted rule it does not know. |
| `spoken.js` | Not a test: what a screen reader calls a control, shared by `apptest.js`, `profiletest.js` and `programmeuitest.js`. |
| `authtest.js` / `profiletest.js` (node) | Authentication ownership/access states and the profile UI's loading, signed-out, authenticated, offline and conflict behavior, with the line that says a programme is not saved. |
| `programmeuitest.js` (node) | The Now, Next and Past screen by itself: every state's words, the grid and its columns, dates and gaps, what is drawn only when the app allows it, and every control's spoken name. What the app gives it to draw, what its taps do, and that the grid, a day's page, Today and the sheets agree on what was missed, is in `apptest.js`. |
| `programmecountstest.js` (node) | What counts in a programme, from `programme-counts.cases.json`: done, missed, not reached and extras, for running, finished and stopped programmes, dated and in order. Another reader of the same logs is held to the same file. |
| `programstoretest.js` (node) | Private programme list/import/activate/remove behavior, including local-first offline import retry, adding one without using it, using a kept programme offline, session identity matching and soft deletion. |
| `programmerecordstest.js` (node) | Programme records: the one-time sort case by case, then thousands of random mixes checked for one place each, one in Now and no shared dates; the merge; two phones, offline changes, and an account without the table. What can be taken back. The upgrade from real phone storage, and starting, stopping, finishing and undoing on two phones over one account, are in `apptest.js`. |
| `missedreasonstest.js` (node) | Why sessions were missed: an answer or a skip is on the phone at once and asked about on no other, the later change wins per week, and it survives no signal, signing out, a programme or table the account does not have yet, and a fast clock. A deleted account's answers do not come back. The question on Today and the reason on the session are in `apptest.js`; the table is in `supabase/tests/database/missed_reasons.test.sql`. |
| `coachstoretest.js` (node) | The coach's client view: only a linked account is a coach, one full read then a live poll of recent dates only, the poll stops when unwatched or signed out, offline keeps the last read, the newest of a session and its conflict copy wins, and nothing reaches device storage. The screen itself (read-only, consent-blanked readings hidden) is in `apptest.js`. |
| `sessionstoretest.js` (node) | Device-first queue persistence, programme ordering, revision updates (a finish and a reopen included), natural-key collision handling, recoverable conflicts, backfill, offline history, and removing a session: offline, across a reload, and against a second phone with an unchanged or edited copy. |
| `settingsstoretest.js` (node) | Account-scoped settings: the per-field last-write-wins merge, the offline queue, and no network at all as a guest. |
| `consentstoretest.js` (node) | Health-data consent: a decision holds offline at once, the latest by decision time is in force, an unsent decision is pushed once and safely retried, and hand-edited storage never reads as consent. The app-side prompt and gating are in `apptest.js`; the table and coach-side stripping in `supabase/tests/database/health_consent.test.sql`. |
| `pushstoretest.js` (node) | The two notifications on the phone: when a reminder may be sent (two hours on, the evening and morning limits, a clock change), that permission is asked only by the switch, which phones can have it, that a time goes up only for a session the account holds, and that switching off, signing out and deleting the account remove the phone's address, offline included; and that programme updates have their own switch, are not offered by a server without them, and share the address without either switch disturbing the other. The screens, and what tapping a programme notification does, are in `apptest.js`. |
| `pushsendertest.mjs` (node) | The notifications' server side, run from the Edge Function's own files: encryption against the RFC 8291 worked example, the signed header, the caller's token, push services only, dead addresses removed, no retry, and no address in a log. Which sessions are due, and that one is claimed once, is `supabase/tests/database/session_reminder.test.sql`; who is told about a programme, and that a coach's save never depends on it, is `programme_updates.test.sql` beside it. |
| `accountdatatest.js` (node) | The account portability snapshot: what it includes, and that credentials, the owner marker and demo keys are excluded. |
| `swtest.js` (node) | App-shell caching, the cross-origin authentication/Data API boundary, and that every push shows one notification, whose tap opens the app, at the Programme screen for a programme update. |
| `validatortest.py` (python3) | The builder refuses to emit a **bad** one: every fixture passes `validate_program.py`, and every known single-mutation breakage is rejected. The case count is printed by the test, not recorded here. |
| `coachsynctest.py` (python3) | `coach_sync.py`'s revision guard refuses every way a revision would rewrite a trained day or move logged sets to another id, and its `slug`/`programKey`/filename mirrors agree with the app. A pull writes `finishedAt` as the account holds it, and the review skill names all three of its states. `supabase/tests/coach/coach_sync_flow.test.py` runs the same script against the local stack. |

`validatortest.py` mutates `program.v2.sample.json` one field at a time — a duplicate id, a
`day` not in `meta.days`, a `load` emitted as a number, a week with no rows. The negative cases
are the point: a validator that passes everything is worse than no validator, because it buys
false confidence. Add a case there whenever you add a rule to `validate_program.py`.

Edit these files directly — they are hand-maintained, not generated. **Keep the v1 files exactly
as they are: their value is being old.**
