begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

-- The reminder for an unfinished session: each athlete reaches only their own phone and
-- send times, a coach reaches neither, and one session is claimed once however often the
-- sender runs. See "Session reminder" in docs/backend.md.
select ok(
  (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class
   where oid in ('public.push_subscriptions'::regclass, 'public.session_reminders'::regclass)),
  'both tables have forced RLS');
select ok(not has_table_privilege('anon', t, p), format('anonymous users cannot %s %s', p, t))
from unnest(array['public.push_subscriptions', 'public.session_reminders']) t,
     unnest(array['select', 'insert', 'update', 'delete']) p;
select ok(not has_column_privilege('authenticated', 'public.session_reminders', 'sent_at', p),
  format('an athlete cannot %s whether a reminder was sent', p))
from unnest(array['insert', 'update']) p;
select ok(not has_function_privilege(r, 'public.claim_session_reminders()', 'execute'),
  format('%s cannot claim reminders', r))
from unnest(array['anon', 'authenticated']) r;
select ok(has_function_privilege('service_role', 'public.claim_session_reminders()', 'execute'),
  'the sender can');
select ok(not has_function_privilege('anon', f, 'execute'), format('anonymous users cannot call %s', f))
from unnest(array['public.save_push_subscription(text,text,text)',
  'public.schedule_session_reminder(uuid,uuid,timestamptz,timestamptz)']) f;
select is((select count(*) from cron.job where jobname = 'session-reminders'), 1::bigint,
  'the check is scheduled once');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000501', 'reminder-athlete@example.invalid'),
  ('00000000-0000-0000-0000-000000000502', 'reminder-other@example.invalid'),
  ('00000000-0000-0000-0000-000000000503', 'reminder-coach@example.invalid');
insert into public.coach_athletes (coach_id, athlete_id) values
  ('00000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-000000000501');

-- One session per state the sender has to tell apart.
insert into public.session_logs
  (id, owner_id, session_date, day, week, schema_version, program_version, payload, deleted_at)
select id::uuid, '00000000-0000-0000-0000-000000000501', d::date, 'Day 1', 1, 'tp-session-3', 1,
       '{"schema":"tp-session-3"}'::jsonb || extra::jsonb, gone::timestamptz
from (values
  ('00000000-0000-0000-0000-000000000511', '2027-01-04', '{"finishedAt":""}', null),
  ('00000000-0000-0000-0000-000000000512', '2027-01-05', '{"finishedAt":"2027-01-05T18:00:00Z"}', null),
  ('00000000-0000-0000-0000-000000000513', '2027-01-06', '{"finishedAt":""}', '2027-01-06T18:00:00Z'),
  ('00000000-0000-0000-0000-000000000514', '2027-01-07', '{}', null),
  ('00000000-0000-0000-0000-000000000515', '2027-01-08', '{"finishedAt":""}', null),
  ('00000000-0000-0000-0000-000000000516', '2027-01-09', '{"finishedAt":""}', null),
  ('00000000-0000-0000-0000-000000000518', '2027-01-11', '{"finishedAt":""}', null)
) as s (id, d, extra, gone);
insert into public.session_logs
  (id, owner_id, conflict_of, session_date, day, week, schema_version, program_version, payload) values
  ('00000000-0000-0000-0000-000000000517', '00000000-0000-0000-0000-000000000501',
   '00000000-0000-0000-0000-000000000511', '2027-01-04', 'Day 1', 1, 'tp-session-3', 1,
   '{"schema":"tp-session-3","finishedAt":""}');

create temporary table phone (name text primary key, id uuid);
grant select, insert on phone to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', true);

insert into phone select 'mine', public.save_push_subscription('https://web.push.apple.com/a', 'key', 'secret');
select is(public.save_push_subscription('https://web.push.apple.com/a', 'key2', 'secret2'),
  (select id from phone where name = 'mine'), 'saving the same phone again keeps its row');
select is((select p256dh || auth from public.push_subscriptions), 'key2secret2', 'with its newest keys');
select throws_ok(
  $$select public.save_push_subscription('http://example.invalid/a', 'key', 'secret')$$,
  '23514', null, 'an address has to be https');
select throws_ok(
  $$insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth) values
      ('00000000-0000-0000-0000-000000000502', 'https://web.push.apple.com/b', 'k', 's')$$,
  '42501', null, 'an athlete cannot add a phone to another account');

select lives_ok(format(
  $$select public.schedule_session_reminder(%L, %L, now() - interval '1 minute', now() + interval '59 minutes')$$,
  id, (select phone.id from phone where name = 'mine')), format('a time is stored for %s', id))
from public.session_logs where id not in
  ('00000000-0000-0000-0000-000000000515', '00000000-0000-0000-0000-000000000516',
   '00000000-0000-0000-0000-000000000518');
select lives_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000515', %L, now() + interval '1 hour', now() + interval '2 hours')$$,
  (select phone.id from phone where name = 'mine')), 'and for one that is not due yet');
select lives_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000516', %L, now() - interval '2 hours', now() - interval '1 hour')$$,
  (select phone.id from phone where name = 'mine')), 'and for one whose time has passed');
select throws_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000511', %L, now(), now() + interval '1 day')$$,
  (select phone.id from phone where name = 'mine')), '23514', null, 'a reminder cannot hang about for a day');

-- Another athlete, then the coach, with everything to find.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000502', true);
select is((select count(*) from public.push_subscriptions), 0::bigint, 'another athlete sees no phone');
select is((select count(*) from public.session_reminders), 0::bigint, 'nor any reminder');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000503', true);
select is((select count(*) from public.push_subscriptions), 0::bigint, 'a linked coach sees no phone');
select is((select count(*) from public.session_reminders), 0::bigint, 'nor any reminder');
select is(public.export_own_account() -> 'notifications', '{"phones":[],"reminders":[]}'::jsonb,
  'and a coach exports none of it');
select throws_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000511', %L, now(), now() + interval '1 hour')$$,
  (select id from phone where name = 'mine')), '42501', null, 'a coach cannot move an athlete''s reminder');
insert into phone select 'coach', public.save_push_subscription('https://web.push.apple.com/c', 'key', 'secret');
select throws_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000518', %L, now(), now() + interval '1 hour')$$,
  (select id from phone where name = 'coach')), '23503', null, 'nor point their own phone at an athlete''s session');
delete from public.push_subscriptions; delete from public.session_reminders;
reset role;
select is((select count(*) from public.push_subscriptions), 1::bigint, 'a coach can delete only their own phone');
select is((select count(*) from public.session_reminders), 7::bigint, 'and no reminder of an athlete''s');

-- The sender. Only the session that is due, unfinished, kept and not a second copy.
create temporary table claimed as select 1 as run, * from public.claim_session_reminders();
insert into claimed select 2, * from public.claim_session_reminders();
select is((select count(*) from claimed where run = 1), 1::bigint,
  'finished, removed, not known, early, late and duplicate sessions are left alone');
select is((select count(*) from claimed where run = 2), 0::bigint, 'a second run finds nothing to send');
select is((select array_agg(session_id) from public.session_reminders where sent_at is not null),
  array['00000000-0000-0000-0000-000000000511'::uuid], 'the unfinished one is marked as sent');
select ok((select endpoint = 'https://web.push.apple.com/a' and phone_key = 'key2' and phone_secret = 'secret2'
    and seconds_left between 3400 and 3540 from claimed),
  'the sender gets the address, its keys and how long the reminder is worth showing');

-- Once sent, never again for that session.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', true);
select lives_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000511', %L, now() - interval '1 minute', now() + interval '59 minutes')$$,
  (select id from phone where name = 'mine')), 'another set after the reminder is no error');
delete from public.session_reminders where session_id = '00000000-0000-0000-0000-000000000511';
select is((select count(*) from public.session_reminders where session_id = '00000000-0000-0000-0000-000000000511'
  and sent_at is not null), 1::bigint, 'and neither it nor a delete clears the sent mark');
select is((select count(*) from jsonb_array_elements(public.export_own_account() #> '{notifications,reminders}')), 7::bigint,
  'the account export carries the athlete''s reminders');
select ok(public.export_own_account()::text not like '%web.push.apple.com%', 'but not the phone''s address');

-- Turning it off, before one that was waiting comes due.
select lives_ok(format(
  $$select public.schedule_session_reminder('00000000-0000-0000-0000-000000000515', %L, now() - interval '1 minute', now() + interval '59 minutes')$$,
  (select id from phone where name = 'mine')), 'a waiting reminder can be moved');
delete from public.push_subscriptions;
reset role;
select is((select count(*) from public.claim_session_reminders()), 0::bigint,
  'with the phone gone, nothing is sent');
select is((select count(*) from public.session_reminders where sent_at is not null), 1::bigint,
  'and the sent mark outlives it, so turning it on again does not remind twice');

-- The five-minute job: harmless before it is set up, and it clears what was never sent.
update public.session_reminders set send_at = now() - interval '3 days', send_before = now() - interval '3 days' + interval '1 hour';
insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth, seen_at) values
  ('00000000-0000-0000-0000-000000000502', 'https://web.push.apple.com/old', 'key', 'secret', now() - interval '61 days'),
  ('00000000-0000-0000-0000-000000000502', 'https://web.push.apple.com/new', 'key', 'secret', now() - interval '59 days');
select lives_ok($$select private.run_session_reminders()$$, 'the job runs with no address or token stored');
select is((select array_agg(session_id) from public.session_reminders),
  array['00000000-0000-0000-0000-000000000511'::uuid], 'old unsent times are deleted, the sent mark is kept');
select is((select array_agg(endpoint) from public.push_subscriptions), array['https://web.push.apple.com/new'],
  'and only the address of a phone not seen for 60 days is deleted');

delete from auth.users where id = '00000000-0000-0000-0000-000000000501';
select is((select count(*) from public.session_reminders), 0::bigint, 'and everything goes with the account');

select * from finish();
rollback;
