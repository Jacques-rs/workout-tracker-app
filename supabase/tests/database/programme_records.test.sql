begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

select ok(
  (select relrowsecurity and relforcerowsecurity
   from pg_class where oid = 'public.programme_records'::regclass),
  'programme_records has forced RLS'
);
select ok(not has_table_privilege('anon', 'public.programme_records', 'select'),
  'anonymous users cannot read a record');
select ok(not has_table_privilege('anon', 'public.programme_records', 'insert'),
  'or write one');
select ok(not has_table_privilege('authenticated', 'public.programme_records', 'delete'),
  'undoing a start is a write, not a delete');
select ok(not has_column_privilege('authenticated', 'public.programme_records', 'owner_id', 'update'),
  'a record cannot be handed to another account');
select ok(not has_column_privilege('authenticated', 'public.programme_records', 'program_id', 'update'),
  'or moved to another programme');
select ok(not has_column_privilege('authenticated', 'public.programme_records', 'revision', 'update'),
  'and its revision is never set by hand');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000701', 'record-one@example.invalid'),
  ('00000000-0000-0000-0000-000000000702', 'record-two@example.invalid');
insert into public.programs (id, owner_id, title, schema_version, program_version, payload)
select id::uuid, owner::uuid, title, 'tp-program-2', 1,
  '{"meta":{"schema":"tp-program-2"},"exercises":[]}'::jsonb
from (values
  ('70000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000701', 'First'),
  ('70000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000701', 'Second'),
  ('70000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000702', 'Other athlete'),
  ('70000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000702', 'Other athlete, no record')
) as seed (id, owner, title);
insert into public.programme_records (program_id, owner_id, started_on, changed_at) values
  ('70000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000702',
   '2026-11-02', '2026-11-02T08:00:00Z');

create temporary table programme_before as
  select id, revision, updated_at from public.programs;
grant select on programme_before to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-0000-0000-000000000701',
  'email', 'record-one@example.invalid', 'role', 'authenticated')::text, true);

select lives_ok(
  $$insert into public.programme_records (program_id, started_on, ended_on, stop_reason, changed_at) values
      ('70000000-0000-0000-0000-000000000001', '2026-09-07', '2026-10-04', 'Moved house', '2026-10-04T18:00:00.123Z'),
      ('70000000-0000-0000-0000-000000000002', null, '2026-10-05', '', '1970-01-01T00:00:00Z')$$,
  'an athlete records a stopped programme, and one that was never started'
);
select is((select count(*) from public.programme_records), 2::bigint,
  'and sees only their own records');
select is((select changed_at from public.programme_records where started_on is not null),
  '2026-10-04T18:00:00.123Z'::timestamptz, 'with the time of the change as the phone gave it');

select lives_ok(
  $$update public.programme_records set started_on = null, ended_on = null, stop_reason = '',
      changed_at = '2026-10-06T08:00:00Z'
    where program_id = '70000000-0000-0000-0000-000000000001'$$,
  'a start can be undone'
);
select is((select revision from public.programme_records
           where program_id = '70000000-0000-0000-0000-000000000001'), 2::bigint,
  'which moves the record on by one');

select lives_ok(
  $$update public.programme_records set changed_at = '2999-01-01T00:00:00Z'
    where program_id = '70000000-0000-0000-0000-000000000001'$$,
  'a phone clock running ahead is accepted'
);
select ok((select changed_at <= statement_timestamp() from public.programme_records
           where program_id = '70000000-0000-0000-0000-000000000001'),
  'but cannot win every later change');

select throws_ok(
  $$update public.programme_records set started_on = '2026-10-05', ended_on = '2026-10-04'
    where program_id = '70000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'a programme cannot end before it started');
select throws_ok(
  $$update public.programme_records set stop_reason = 'x', ended_on = null
    where program_id = '70000000-0000-0000-0000-000000000001'$$,
  '23514', null, 'a reason for stopping needs an end');
select throws_ok(
  $$update public.programme_records set stop_reason = repeat('x', 501)
    where program_id = '70000000-0000-0000-0000-000000000002'$$,
  '23514', null, 'and is bounded');
select throws_ok(
  $$insert into public.programme_records (program_id, started_on, changed_at) values
      ('70000000-0000-0000-0000-000000000002', '2026-10-05', now())$$,
  '23505', null, 'a programme has one record');

-- The other athlete.
select throws_ok(
  $$insert into public.programme_records (program_id, started_on, changed_at) values
      ('70000000-0000-0000-0000-000000000004', '2026-10-05', now())$$,
  '23503', null, 'no record for somebody else''s programme');
select throws_ok(
  $$insert into public.programme_records (program_id, owner_id, started_on, changed_at) values
      ('70000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000702', '2026-10-05', now())$$,
  '42501', null, 'or in somebody else''s name');
select lives_ok(
  $$update public.programme_records set ended_on = '2026-12-01'
    where program_id = '70000000-0000-0000-0000-000000000003'$$,
  'a change aimed at another athlete''s record does nothing');

select is(
  (select count(*) from public.programs p join programme_before b using (id)
   where p.revision <> b.revision or p.updated_at <> b.updated_at),
  0::bigint, 'a record never makes its programme look updated');

select is(jsonb_array_length(public.export_own_account() -> 'programmeRecords'), 2,
  'the account export carries the athlete''s own records');
select is((select r ->> 'endDate' from jsonb_array_elements(
             public.export_own_account() -> 'programmeRecords') r
           where r ->> 'programmeId' = '70000000-0000-0000-0000-000000000002'),
  '2026-10-05', 'with their dates');
select is(jsonb_array_length(public.export_own_account() -> 'programmes'), 2,
  'beside the programmes');
reset role;

select is((select ended_on from public.programme_records
           where program_id = '70000000-0000-0000-0000-000000000003'),
  null::date, 'and the other record is untouched');

delete from public.programs where id = '70000000-0000-0000-0000-000000000001';
select is((select count(*) from public.programme_records
           where program_id = '70000000-0000-0000-0000-000000000001'),
  0::bigint, 'a purged programme takes its record with it');
delete from auth.users where id = '00000000-0000-0000-0000-000000000701';
select is((select count(*) from public.programme_records), 1::bigint,
  'as does a deleted account, and only its own');

select * from finish();
rollback;
