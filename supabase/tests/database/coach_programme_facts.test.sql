begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

-- What a coach reads about a programme. See "What a coach reads about a programme" in
-- docs/backend.md.
select ok(not has_function_privilege('anon', 'public.coach_programme_facts(uuid)', 'execute'),
  'anonymous users cannot ask');
select ok(has_function_privilege('authenticated', 'public.coach_programme_facts(uuid)', 'execute'),
  'an account can, and the link decides the rest');
select is(
  (select array_agg(p.proname::text) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'coach\_%' and p.prosrc ~ 'missed_reasons|stop_reason'),
  array['coach_programme_facts'], 'no other coach function reads a reason');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000901', 'facts-coach@example.invalid'),
  ('00000000-0000-0000-0000-000000000902', 'facts-athlete@example.invalid'),
  ('00000000-0000-0000-0000-000000000903', 'facts-stranger@example.invalid');
insert into public.coach_athletes (coach_id, athlete_id) values
  ('00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-000000000902');
insert into public.programs (id, owner_id, title, schema_version, program_version, payload, deleted_at)
select id::uuid, owner::uuid, title, 'tp-program-2', 1,
  '{"meta":{"schema":"tp-program-2"},"exercises":[]}'::jsonb, deleted::timestamptz
from (values
  ('90000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000902', 'Stopped', null),
  ('90000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000902', 'No record', null),
  ('90000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000902', 'Removed', '2026-11-01'),
  ('90000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000901', 'The coach''s own', null),
  ('90000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000903', 'A stranger''s', null)
) as seed (id, owner, title, deleted);
insert into public.programme_records (program_id, owner_id, started_on, ended_on, stop_reason, changed_at) values
  ('90000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000902',
   '2026-10-05', '2026-10-21', 'Ill or hurt', '2026-10-21T08:00:00Z'),
  ('90000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000902',
   '2026-08-03', '2026-08-10', 'Removed reason', '2026-08-10T08:00:00Z'),
  ('90000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000901',
   '2026-10-12', null, '', '2026-10-12T08:00:00Z'),
  ('90000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000903',
   '2026-10-05', '2026-10-06', 'Stranger reason', '2026-10-06T08:00:00Z');
insert into public.missed_reasons (program_id, week, owner_id, reason, changed_at) values
  ('90000000-0000-0000-0000-000000000001', 1, '00000000-0000-0000-0000-000000000902', 'Travelling', '2026-10-12T08:00:00Z'),
  ('90000000-0000-0000-0000-000000000001', 2, '00000000-0000-0000-0000-000000000902', '', '2026-10-19T08:00:00Z'),
  ('90000000-0000-0000-0000-000000000003', 1, '00000000-0000-0000-0000-000000000902', 'Removed reason', '2026-08-10T08:00:00Z'),
  ('90000000-0000-0000-0000-000000000005', 1, '00000000-0000-0000-0000-000000000903', 'Stranger reason', '2026-10-12T08:00:00Z');
insert into public.user_settings (owner_id, settings) values
  ('00000000-0000-0000-0000-000000000902', '{"painLabel":"Knee","runInOrder:block|a|4|2":true}');

create function pg_temp.act(account text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', account, true);
$$;
create function pg_temp.facts() returns jsonb language sql as $$
  select public.coach_programme_facts('00000000-0000-0000-0000-000000000902');
$$;
create function pg_temp.decide(action text, version integer, at timestamptz) returns void language sql as $$
  insert into public.health_consents (id, action, consent_version, decided_at)
  values (gen_random_uuid(), action, version, at);
$$;
-- Everything that is health data, whoever asks and whatever was decided.
create function pg_temp.withheld() returns boolean language sql as $$
  select not (f ->> 'healthConsent')::boolean and f -> 'missedReasons' = '[]'::jsonb
    and f #> '{programmeRecords,0,stopReason}' = 'null'::jsonb
    and f::text !~ 'Ill or hurt|Travelling' from pg_temp.facts() f;
$$;
-- And what is not, which is the same under every decision.
create function pg_temp.dates() returns jsonb language sql as $$
  select (f #> '{programmeRecords,0}') - 'stopReason' - 'changedAt' from pg_temp.facts() f;
$$;
create temporary table expected as select
  '{"programmeId":"90000000-0000-0000-0000-000000000001","startDate":"2026-10-05","endDate":"2026-10-21"}'::jsonb as dates;
grant select on expected to authenticated;
set local role authenticated;

select pg_temp.act('00000000-0000-0000-0000-000000000901');
select ok(pg_temp.withheld(), 'with no decision on record, a linked coach gets no reason and is told so');
select is(pg_temp.dates(), (select dates from expected), 'and the dates all the same');

select pg_temp.act('00000000-0000-0000-0000-000000000902');
select pg_temp.decide('declined', 1, '2026-10-01T08:00:00Z');
select pg_temp.act('00000000-0000-0000-0000-000000000901');
select ok(pg_temp.withheld(), 'declined: no reason');
select is(pg_temp.dates(), (select dates from expected), 'the dates are there');

select pg_temp.act('00000000-0000-0000-0000-000000000902');
select pg_temp.decide('given', 1, '2026-10-02T08:00:00Z');
select pg_temp.act('00000000-0000-0000-0000-000000000901');
select is(pg_temp.facts() #>> '{programmeRecords,0,stopReason}', 'Ill or hurt', 'given: why it was stopped');
select is(
  (select jsonb_agg(jsonb_build_array(m -> 'programmeId', m -> 'week', m -> 'reason'))
   from jsonb_array_elements(pg_temp.facts() -> 'missedReasons') m),
  '[["90000000-0000-0000-0000-000000000001",1,"Travelling"],
    ["90000000-0000-0000-0000-000000000001",2,""]]'::jsonb,
  'and why sessions were missed, a skip still told apart from no answer');
select is(pg_temp.dates(), (select dates from expected), 'with the same dates');
select is(jsonb_array_length(pg_temp.facts() -> 'programmeRecords'), 1, 'a removed programme is left out');
select is(jsonb_array_length(pg_temp.facts() -> 'programmes'), 2, 'and one with no record is listed');
select is(pg_temp.facts() -> 'runInOrder', '{"runInOrder:block|a|4|2":true}'::jsonb,
  'only the run-in-order choice comes from the settings');
select ok(pg_temp.facts()::text !~ 'Stranger|00000000-0000', 'nothing of another account, and no account id');

select throws_ok($$select public.coach_programme_facts('00000000-0000-0000-0000-000000000903')$$,
  '42501', 'not a coach of this athlete', 'an athlete who is not linked is refused');
select throws_ok('select public.coach_programme_facts(null)',
  '42501', 'not a coach of this athlete', 'as is nobody in particular');
select is(public.coach_programme_facts('00000000-0000-0000-0000-000000000901') #>> '{programmeRecords,0,startDate}',
  '2026-10-12', 'a coach who trains reads their own account, with no link');
select is((select count(*) from public.programme_records), 1::bigint,
  'and the table itself still shows a coach only their own');
select is((select count(*) from public.missed_reasons), 0::bigint, 'for the reasons too');

select pg_temp.act('00000000-0000-0000-0000-000000000902');
select throws_ok($$select public.coach_programme_facts('00000000-0000-0000-0000-000000000901')$$,
  '42501', 'not a coach of this athlete', 'a link does not work backwards');
select pg_temp.decide('withdrawn', 1, '2026-10-03T08:00:00Z');
select ok(pg_temp.withheld(), 'withdrawn: no reason, even for the athlete''s own account');
select pg_temp.act('00000000-0000-0000-0000-000000000901');
select ok(pg_temp.withheld(), 'nor for the coach');
select is(pg_temp.dates(), (select dates from expected), 'and the dates stay');

select pg_temp.act('00000000-0000-0000-0000-000000000902');
delete from public.coach_athletes where athlete_id = '00000000-0000-0000-0000-000000000902';
select pg_temp.act('00000000-0000-0000-0000-000000000901');
select throws_ok('select pg_temp.facts()', '42501', 'not a coach of this athlete',
  'once the athlete ends the link there is nothing');
select pg_temp.act('');
select throws_ok('select pg_temp.facts()', '28000', 'authentication required', 'nor with nobody signed in');

select * from finish();
rollback;
