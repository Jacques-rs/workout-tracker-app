begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

select ok(
  (select relrowsecurity and relforcerowsecurity
   from pg_class where oid = 'public.missed_reasons'::regclass),
  'missed_reasons has forced RLS'
);
select ok(not has_table_privilege('anon', 'public.missed_reasons', 'select'),
  'anonymous users cannot read an answer');
select ok(not has_table_privilege('anon', 'public.missed_reasons', 'insert'),
  'or write one');
select ok(not has_table_privilege('authenticated', 'public.missed_reasons', 'delete'),
  'taking a reason back is a write, not a delete');
select ok(not has_column_privilege('authenticated', 'public.missed_reasons', 'owner_id', 'update'),
  'an answer cannot be handed to another account');
select ok(not has_column_privilege('authenticated', 'public.missed_reasons', 'program_id', 'update'),
  'moved to another programme');
select ok(not has_column_privilege('authenticated', 'public.missed_reasons', 'week', 'update'),
  'or to another week');
select ok(not has_column_privilege('authenticated', 'public.missed_reasons', 'revision', 'update'),
  'and its revision is never set by hand');
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'coach\_%' and p.prosrc like '%missed_reasons%'),
  0::bigint, 'no coach function reads the answers');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000801', 'reason-one@example.invalid'),
  ('00000000-0000-0000-0000-000000000802', 'reason-two@example.invalid');
-- The first is also the second's coach: a link opens nothing here.
insert into public.coach_athletes (coach_id, athlete_id) values
  ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-000000000802');
insert into public.programs (id, owner_id, title, schema_version, program_version, payload)
select id::uuid, owner::uuid, title, 'tp-program-2', 1,
  '{"meta":{"schema":"tp-program-2"},"exercises":[]}'::jsonb
from (values
  ('80000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000801', 'First'),
  ('80000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000801', 'Second'),
  ('80000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000802', 'Other athlete')
) as seed (id, owner, title);
insert into public.missed_reasons (program_id, week, owner_id, reason, changed_at) values
  ('80000000-0000-0000-0000-000000000003', 1, '00000000-0000-0000-0000-000000000802',
   'Ill or hurt', '2026-11-02T08:00:00Z');

create temporary table programme_before as
  select id, revision, updated_at from public.programs;
grant select on programme_before to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-0000-0000-000000000801',
  'email', 'reason-one@example.invalid', 'role', 'authenticated')::text, true);

select lives_ok(
  $$insert into public.missed_reasons (program_id, week, reason, changed_at) values
      ('80000000-0000-0000-0000-000000000001', 1, 'Travelling', '2026-10-12T08:00:00.123Z'),
      ('80000000-0000-0000-0000-000000000001', 2, '', '2026-10-19T08:00:00Z'),
      ('80000000-0000-0000-0000-000000000002', 1, 'Busy', '2026-10-19T08:00:00Z')$$,
  'an athlete answers for one week, skips another, and answers for a second programme'
);
select is((select count(*) from public.missed_reasons), 3::bigint,
  'and sees only their own answers, a linked athlete''s not included');
select is((select changed_at from public.missed_reasons where reason = 'Travelling'),
  '2026-10-12T08:00:00.123Z'::timestamptz, 'with the time of the answer as the phone gave it');

select lives_ok(
  $$update public.missed_reasons set reason = '', changed_at = '2026-10-13T08:00:00Z'
    where program_id = '80000000-0000-0000-0000-000000000001' and week = 1$$,
  'a reason can be taken back'
);
select is((select revision from public.missed_reasons
           where program_id = '80000000-0000-0000-0000-000000000001' and week = 1), 2::bigint,
  'which moves the answer on by one');

select lives_ok(
  $$update public.missed_reasons set changed_at = '2999-01-01T00:00:00Z'
    where program_id = '80000000-0000-0000-0000-000000000001' and week = 1$$,
  'a phone clock running ahead is accepted'
);
select ok((select changed_at <= statement_timestamp() from public.missed_reasons
           where program_id = '80000000-0000-0000-0000-000000000001' and week = 1),
  'but cannot win every later change');
insert into public.missed_reasons (program_id, week, changed_at) values
  ('80000000-0000-0000-0000-000000000002', 2, '2999-01-01T00:00:00Z');
select ok((select changed_at <= statement_timestamp() from public.missed_reasons
           where program_id = '80000000-0000-0000-0000-000000000002' and week = 2),
  'on a first answer either');

select throws_ok(
  $$update public.missed_reasons set reason = repeat('x', 501)
    where program_id = '80000000-0000-0000-0000-000000000002' and week = 1$$,
  '23514', null, 'a reason is bounded');
select throws_ok(
  $$insert into public.missed_reasons (program_id, week, changed_at) values
      ('80000000-0000-0000-0000-000000000001', 0, now())$$,
  '23514', null, 'weeks are numbered from 1');
select throws_ok(
  $$insert into public.missed_reasons (program_id, week, changed_at) values
      ('80000000-0000-0000-0000-000000000001', 1, now())$$,
  '23505', null, 'a week has one answer');

-- The other athlete.
select throws_ok(
  $$insert into public.missed_reasons (program_id, week, changed_at) values
      ('80000000-0000-0000-0000-000000000003', 2, now())$$,
  '23503', null, 'no answer for somebody else''s programme');
select throws_ok(
  $$insert into public.missed_reasons (program_id, week, owner_id, changed_at) values
      ('80000000-0000-0000-0000-000000000003', 2, '00000000-0000-0000-0000-000000000802', now())$$,
  '42501', null, 'or in somebody else''s name');
select lives_ok(
  $$update public.missed_reasons set reason = 'changed'
    where program_id = '80000000-0000-0000-0000-000000000003'$$,
  'a change aimed at another athlete''s answer does nothing');

select is(
  (select count(*) from public.programs p join programme_before b using (id)
   where p.revision <> b.revision or p.updated_at <> b.updated_at),
  0::bigint, 'an answer never makes its programme look updated');

select is(jsonb_array_length(public.export_own_account() -> 'missedReasons'), 4,
  'the account export carries the athlete''s own answers');
select is((select m ->> 'reason' from jsonb_array_elements(
             public.export_own_account() -> 'missedReasons') m
           where m ->> 'programmeId' = '80000000-0000-0000-0000-000000000002' and m ->> 'week' = '1'),
  'Busy', 'with their reasons');
select is(jsonb_typeof(public.export_own_account() -> 'programmeRecords'), 'array',
  'beside the programme records');
reset role;

select is((select reason from public.missed_reasons
           where program_id = '80000000-0000-0000-0000-000000000003'),
  'Ill or hurt', 'and the other answer is untouched');

delete from public.programs where id = '80000000-0000-0000-0000-000000000001';
select is((select count(*) from public.missed_reasons
           where program_id = '80000000-0000-0000-0000-000000000001'),
  0::bigint, 'a purged programme takes its answers with it');
delete from auth.users where id = '00000000-0000-0000-0000-000000000801';
select is((select count(*) from public.missed_reasons), 1::bigint,
  'as does a deleted account, and only its own');

select * from finish();
rollback;
