# Private-beta runbook

This runbook intentionally uses no athlete payloads in availability monitoring.

## Before a canary

1. Jacques upgrades the hosted project to Supabase Pro and confirms daily managed backups with seven-day retention in the Supabase dashboard.
2. Confirm the hosted migration history lists every file in `supabase/migrations/` — SQL run in the dashboard editor is not recorded there — and the hourly **Public availability check** workflow is green.
3. Run `./scripts/verify.sh`, release by merging a `dev` → `main` PR (Pages serves `main`), then perform a non-email browser smoke if a controllable deployed browser is available.
4. Every hosted invitation or recovery email is approval-gated — see `CLAUDE.md` § Verifying changes. Send at most two per hour.

## Canary and release smoke

Use invented data only. Confirm invitation setup, programme import, session sync/history, offline retry, export, recovery, and deletion. Inspect the export for tokens, owner markers and demo data. After deletion, confirm cloud rows and the current device’s personal keys are gone while demo keys remain.

## Turning on the session reminder

Each step changes the hosted project or the live app, so each needs Jacques's go-ahead. It fits the
free plan. Until the last step the app shows no reminder row, so the code can be live before this.

1. `node scripts/make_push_keys.mjs`. It writes `.env.push`, which git ignores, and prints the public key.
2. Apply the migration `20270101000000_session_reminder.sql` with `supabase db push`. It adds two tables, the `pg_net` extension and two Cron jobs: `session-reminders`, which does nothing until step 5, and `trim-cron-history`, which deletes Cron run records older than seven days.
3. `supabase secrets set --env-file .env.push` stores `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `PUSH_SENDER_TOKEN`.
4. `supabase functions deploy session-reminders --use-api`. Its `verify_jwt = false` comes from `supabase/config.toml`; a request without the token must answer 401.
5. In Dashboard → Integrations → Vault, add `push_sender_url` (`https://<project-ref>.supabase.co/functions/v1/session-reminders`) and `push_sender_token` (`PUSH_SENDER_TOKEN` from `.env.push`).
6. Keep `.env.push` in a password manager, then delete the file. New keys would cut off every phone that has the reminder on.
7. Tell clients the privacy notice now covers notifications, before the switch appears.
8. Put the public key in `pushPublicKey` under `HOSTED` in `js/auth-config.js`, bump `CACHE`, and release.
9. On one real iPhone and one Android phone, with invented data: turn it on, log a set, leave the session open, and check that one notification arrives after two hours and none after a finished one. Cron runs are in `cron.job_run_details`, calls in `net._http_response`, and counts in the function's log.

To stop it: `select cron.unschedule('session-reminders');`. Logging and saving are unaffected.

## Turning on programme updates

Needs the session reminder above to be set up: it uses the same keys, function and vault secrets, so
there are no new ones. Each step needs Jacques's go-ahead, and the order matters: applying the
migration is what makes the switch appear.

1. Release the app. Until step 4 the switch is not shown. Check the effective date in `privacy.html` first, because it goes live here.
2. `supabase functions deploy session-reminders --use-api`. The live reminder's own call is unchanged; a request without the token must still answer 401.
3. Tell clients the privacy notice now covers programme updates.
4. Apply `20270102000000_programme_updates.sql` with `supabase db push`, after `supabase db push --dry-run` lists that file and no other. It adds a column, a private table, a trigger on `programs`, a replacement `export_own_account()` and the `programme-updates` Cron job.
5. On one real iPhone and one Android phone, with an invented athlete linked to an invented coach: close and reopen the app, turn on Account → Programme updates, then publish and revise within a minute. Check that one notification arrives ten to fifteen minutes after the revision, that the coach's phone gets none, and that the tap opens Programme with the app closed, open, mid-workout with a set typed, and signed out.

To stop it: `alter table public.programs disable trigger programs_note_change;`. One already waiting
still goes out; the job then has nothing to send. Publishing and the session reminder are unaffected,
and the switch stays visible. `enable trigger` starts it again.

## Daily review and incidents

- Review Supabase Logs and Cron job runs for failures and operational errors; never paste personal payloads into tickets.
- On an outage, tell testers to continue device-first logging, pause invitations, preserve local data, and retry after recovery. Check the availability workflow before declaring recovery.
- On suspected compromise, pause invitations and deployment, rotate affected Supabase credentials in the dashboard, revoke sessions as appropriate, inspect access logs, assess affected accounts, and notify affected testers with administrator guidance.
- To roll back the static client, revert the release merge on `main`. Do not roll back a destructive migration; use a reviewed forward migration and restore only through the managed-backup process if necessary.

Public onboarding is out of scope until a dedicated contact route and formal privacy review are complete.
