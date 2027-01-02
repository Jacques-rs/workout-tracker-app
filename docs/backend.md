# Backend — boundary and standing guardrails

What the account layer promises, and the rules any change to it must keep. Table shapes,
constraints, indexes and policies live in `supabase/migrations/`; the JSON payload formats live in
`docs/data-contracts.md`; the client mechanism lives in `docs/architecture.md`.

## What it promises

An athlete lands on an account/profile home, signs in, keeps multiple programmes, and reviews
previous logs grouped with their programmes. A deliberate **View sample programme** action keeps
the no-account demo available without making it the default.

**The gym experience is offline-first.** Logging saves on the device immediately and never waits
for the network. Cloud sync adds identity, history, backup and access across installs; it is never
a prerequisite for completing a workout.

A linked coach sees each athlete's programmes and synced sessions in the app's **Clients** tab,
read-only, about ten seconds behind the athlete's phone while both are online — through the same
`coach_*` reads as `coach_sync.py`, and never stored on the coach's device.

Sync promises **reliable backup and ordinary multi-device access, not live concurrent editing.**
If the same workout is edited on two devices before either sees the other's changes, the app
preserves a recoverable conflict copy rather than silently merging individual sets.

## The current boundary

Invite-only private beta on Supabase, using administrator invitations; public and anonymous
sign-up are disabled. Sign-in is email and password with verification and recovery, or Google for an
invited email: Supabase links that Google identity to the existing user, and a Google account whose
email was never invited is refused as a sign-up. Programmes are private and user-owned, imported
through the existing JSON flow or published into the library by a linked coach, with one active at
a time.
One installation belongs to one account: a first successful sign-in binds it, and a different
account is rejected without deleting local data.

Five user-data tables, the first three each holding a contract payload as JSONB alongside a small set of
relational metadata columns:

| Table | Holds |
|---|---|
| `programs` | A `tp-program-*` payload plus owner, title, version, revision and soft-delete timestamps |
| `session_logs` | A `tp-session-*` snapshot plus owner, programme/conflict references, session metadata, revision and soft-delete timestamps |
| `user_settings` | One row per owner: which optional fields are tracked, what the pain field is called, and whether a programme runs in order, plus a per-field timestamp map. Preferences only — no workout payload, no health readings, nothing that reaches a log file |
| `programme_records` | One row per programme: start date, end date, an optional reason for stopping, and when the athlete changed it. See **Programme records** below |
| `missed_reasons` | One row per programme and week the athlete was asked about: the reason sessions were missed, empty when skipped, and when the athlete answered. See **Missed-session reasons** below |

One append-only record, `health_consents`: each health-data consent decision (`given`,
`declined` or `withdrawn`) with the consent version and when it was made. See **Health-data
consent** below.

One link table, `coach_athletes`: an administrator-created coach → athlete pair, revocable by
either side. A coach reaches a linked athlete's programmes and logs **only** through the
link-checked `coach_*` functions; those tables' policies stay owner-only, because the app
lists them through RLS alone and a coach policy would put an athlete's rows in the coach's own
library.

## Health-data consent

Pain per exercise, pain on waking, sleep, bodyweight, HRV / notes, and the reasons for stopping a
programme or missing sessions are health data, recorded on an account only with the athlete's
explicit consent. Readiness and training are not, and are always
logged. What it promises:

- **Asked once, in the app.** The first open after sign-in asks; Not now is a decision too. The
  athlete gives or withdraws consent at any time in Account → Health data. A signed-out install
  keeps everything on the phone and is never asked.
- **Without consent, logging is unchanged except that the health fields are hidden** and no reason is asked for. The check is
  local and never waits on the network; see `docs/architecture.md`.
- **Every decision is kept.** Rows are insert-only for the athlete — changing your mind is a new
  row — and the latest by `decided_at` is in force. The server sets `recorded_at` and clamps a
  future `decided_at` to it. Rows are in `export_own_account()` and go with the account.
- **Withdrawal stops further use, and does not erase.** Without consent in force,
  `coach_session_logs` blanks every health reading and marks it untracked in *every* log, earlier
  ones included, and `coach_programme_facts` withholds every reason; readiness, training and programme
  dates still reach the coach. Logs keep their stored readings, and
  erasure is Delete account.
- **New terms ask again.** `private.health_consent_version()` and `CONSENT_VERSION` in
  `index.html` are bumped together, in a migration, only when the health-data terms change; a
  decision under an older version is not in force. Edit `privacy.html`'s consent paragraph in the
  same change.

## Programme records

When an athlete started and ended each programme, so every phone agrees. What it promises:

- **The phone decides and the account keeps.** A record is written on the phone first and sent
  afterwards. The later change wins, by `changed_at`, which the server clamps to its own clock so a
  fast phone clock cannot win for ever.
- **It never looks like an update.** The dates have their own table because every write to `programs`
  moves the `revision` that phones and coaches compare.
- **A linked coach reads it** through `coach_programme_facts`, below. `stop_reason` may name an injury
  ("Ill or hurt"), so it is health data and the dates are not.
- **A reason needs health-data consent in force.** Without it none is asked for, stored or shown, and
  stopping works the same.
- It is in `export_own_account()`, and goes with its programme or the account.

**The migration can follow the app.** Without the table the app keeps the records on the phone, shows
no error, and sends them once the table is there.

## Missed-session reasons

Why an athlete missed sessions, one answer per programme and week. What it promises:

- **Asked once.** A skipped week is a row with an empty reason, so no phone asks about it again. The
  athlete cannot delete a row, only empty its reason.
- **The phone decides and the account keeps**, as for programme records, week by week: the later
  change wins, a skip included, and the server clamps `changed_at`. With no signal, signed out, or
  for a programme the account does not have yet, the answer waits on the phone.
- **A reason is health data**, because it can name an illness or injury. Without
  health-data consent in force nothing is asked, stored or shown, not even a skip. The store does not
  check this, so whatever calls it must.
- **Only the athlete and a linked coach can read it**, the coach through `coach_programme_facts`, below.
- It is in `export_own_account()`, and goes with its programme or the account. An account deleted on a
  phone takes the phone's answers too, and one arriving late is not written back.

Its migration, too, can follow the app.

## What a coach reads about a programme

`coach_programme_facts(athlete)` gives a linked coach what the phone counts from: each programme's
start and end date, why it was stopped, why sessions were missed, and whether it runs in order. What
it promises:

- **Dates always, reasons only with health-data consent in force.** Without it both reasons are
  withheld, earlier ones included, and `healthConsent: false` says so, so a coach never reads the
  silence as "no reason". It does not say that a reason exists.
- **It gives what was recorded and counts nothing.** What was missed, not reached or repeated is worked
  out by `programme_facts.py`, by the phone's rules.
- **From the settings it takes the run-in-order choice only.**
- **A coach who trains too may ask for their own account**, which no link can cover. That is the one
  call it answers without a link.

`coach_sync.py` works against a database without it: it says so, and writes "not known".

## Session reminder

One of two opt-in notifications; the other is below. An opt-in notification for a workout left unfinished. What it promises:

- **Off until the athlete turns it on**, on each phone, in Account → Session reminder. A phone
  reminds only about workouts logged on it.
- **Sent once per session**, two hours after the last logged set, and never between 21:00 and 07:00
  the athlete's time. `claim_session_reminders()` sets `sent_at` before anything is sent, so two
  runs at once cannot both send; a failed send is not retried, because a missed reminder beats a
  second one. The mark stays with the session, and the athlete cannot clear it.
- **Checked at the moment of sending.** Not sent if the session is finished, removed, a conflict
  copy, or from a log that cannot say whether it was finished (`private.due_session_reminders()`).
- **Nothing about the workout leaves the account.** The notification carries a kind, encrypted to
  the phone; the words are in `sw.js`.

| Table | Holds | Deleted |
|---|---|---|
| `push_subscriptions` | One row per phone with either notification on: the push service's address, the phone's keys, and whether it wants programme updates | When both are switched off, on sign-out, when the push service says the address is dead, 60 days after the app last opened on that phone, and with the account |
| `session_reminders` | One row per session: the two times and `sent_at`. No time zone: the phone works the times out | Unsent, a day after its time or when the phone's reminder is switched off. Sent, with the session's row |

**How it runs.** The `session-reminders` Cron job calls `private.run_session_reminders()` every five
minutes, which calls the `session-reminders` Edge Function through `pg_net` only when something is
due. The function checks a token of its own, which does nothing but start this check, claims what is
due and sends it. It posts only to known push services, because the address is the athlete's own
input, and logs counts only.

**Accepted limits.** It needs the sets to have been saved to the account. A workout finished with no
signal may still be reminded about until the app is next opened, which the wording allows for. One
due in the last minutes before 21:00 can miss the final check and is then not sent. Signing out with
no signal leaves the address on the account until the next sign-in, a failed send, or the 60 days.
Switching the reminder off with no signal while programme updates stay on keeps the address, so one
already waiting can still come if the app is not opened again online first.

## Programme updates

An opt-in notification for a programme the athlete's coach published or revised. What it promises:

- **Its own switch, off until the athlete turns it on**, on each phone, in Account → Programme
  updates. It and the session reminder share the phone's address and nothing else.
- **Only the athlete whose programme it is.** A trigger on `programs` notes a change written by
  somebody signed in who is not the owner, which only the `coach_*` functions allow, and only when
  one of the athlete's phones asked. An athlete's own import tells nobody.
- **It never costs the coach their save.** The trigger only adds a row, so it has nothing to wait
  for, and it swallows every failure. Sending happens later, in its own job.
- **A run of changes is one notification**, sent once nothing has changed for ten minutes, which the
  five-minute job makes ten to fifteen. Not sent for a programme since removed, or a day late.
  `claim_programme_updates()` deletes the notices before anything is sent, so it is never sent twice
  and a failed send is not retried: the app shows the update either way.
- **It can come at any hour**, because the account holds no time zone. Between 21:00 and 07:00 by
  the phone's own clock, `sw.js` asks for no sound; iOS before 16.6 ignores that.
- **It says only that something changed**, and nothing on the phone changes: taking the update stays
  the athlete's tap.

Waiting changes sit in `private.programme_notices`, out of every account's reach, for a day at most.
The `programme-updates` Cron job calls the same Edge Function as the reminder's, with a body saying
which to claim, so a fault in one leaves the other alone.

**The migration is what switches it on.** The app asks the account for `programme_updates` and shows
the switch only when the column is there, so the sender has to be deployed before the migration is
applied. An app or a server on its own shows nothing and breaks nothing.

Add a table only when a demonstrated requirement cannot be expressed cleanly here, and do not
prematurely normalize every exercise and set. Analytics can use Postgres JSON queries or derived
views first.

The operational procedure for a canary and for incidents is `docs/private-beta-runbook.md`.
Features outside this boundary are listed under **Deferred on purpose** in `docs/roadmap.md`.

## Guardrails

- **Hosted Auth-email sends require explicit approval.** See `CLAUDE.md` § Verifying changes —
  it owns this rule. Check the live project's rate-limit/SMTP configuration rather than assuming
  a documented default.
- **A coach reads health data only through the consent check.** Any new `coach_*` function that
  returns a session payload passes it through `private.strip_health()` unless
  `private.health_consent_given()` holds, and one that returns a reason withholds it the same way,
  with a two-user test.
- **A phone's notification address is a way in to that phone.** It is never returned to a coach,
  exported, logged, or put in a URL.
- **Coach writes stop at the library.** A `coach_*` function may add a programme row or revise
  one from the revision the coach read; it never deletes, activates, or writes `session_logs`.
  Widening coach access means a new function with its own link check and two-user test, never
  a policy on the owner tables.
- **The security advisor's "signed-in users can execute SECURITY DEFINER" warnings on the
  `coach_*` functions and `delete_own_account` are by design.** Each checks the link or a fresh
  password itself; a new one on any other function is a real finding.
- **Google is the only OAuth provider, and the client keeps `flowType: "implicit"`.** PKCE would
  reject the administrator's invite links, which carry no code verifier. The Google OAuth client
  and its secret live in Google Cloud and the hosted dashboard, never in the repo; its one redirect
  URI is the project's `/auth/v1/callback`. Google is an extra way in, not a replacement: accepting
  an invite still sets a password, because account deletion re-authenticates with one and it is
  the fallback whenever Google is unavailable. `supabase/config.toml` leaves Google off locally, so the
  local stack and CI need no Google credentials.
- **Device persistence stays in the immediate autosave path.** Remote sync is asynchronous and
  retryable, and the data flow is one-directional: UI → local store → sync queue → remote store.
  Rendering and input handlers must never make a direct network write.
- **Row-level security on every user-data table**, tested with two users so that cross-user reads
  and writes fail. Keep the Data API's automatic exposure of new tables disabled and grant each
  role its table privileges explicitly in migrations.
- **Migrations are the only way to change the schema.** Commit migrations, sanitized seed data and
  security tests together; never rely on an unrecorded dashboard change.
- **Only a browser-safe publishable key ships in the PWA.** Never a database credential, a
  service-role key or any other secret — the repository is public.
- **Stable UUIDs for programmes and logs.** A display name is never identity.
- **Contract compatibility.** Any change to `tp-program-*` or `tp-session-*` updates
  `docs/data-contracts.md` and its fixtures and tests in the same commit.
- **Real health and training data stays out of git, logs, fixtures and error payloads.**
- **Keep auth, remote storage and sync in small modules** under `js/`, not in the inline script,
  and never combine a frontend rewrite with a backend change.
- **The app stays framework-free** unless a demonstrated limitation justifies changing that.
