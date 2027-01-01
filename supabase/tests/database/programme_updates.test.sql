begin;

create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

-- The notification for a programme a coach changed: only the athlete whose programme it is,
-- only if they asked, once for a run of changes, and never at the cost of the coach's save.
-- See "Programme updates" in docs/backend.md.
select ok((select relrowsecurity and relforcerowsecurity from pg_class
  where oid = 'private.programme_notices'::regclass), 'waiting notices have forced RLS');
select ok(not has_schema_privilege(r, 'private', 'usage')
    or not has_table_privilege(r, 'private.programme_notices', p),
  format('%s cannot %s a waiting notice', r, p))
from unnest(array['anon', 'authenticated', 'service_role']) r,
     unnest(array['select', 'insert', 'update', 'delete']) p;
select ok(not has_function_privilege(r, 'public.claim_programme_updates()', 'execute'),
  format('%s cannot claim notices', r))
from unnest(array['anon', 'authenticated']) r;
select ok(has_function_privilege('service_role', 'public.claim_programme_updates()', 'execute'),
  'the sender can');
select is((select count(*) from cron.job where jobname = 'programme-updates'), 1::bigint,
  'the check is scheduled once');
select is((select command from cron.job where jobname = 'session-reminders'),
  'select private.run_session_reminders()', 'and the session reminder keeps its own');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000601', 'update-athlete@example.invalid'),
  ('00000000-0000-0000-0000-000000000602', 'update-other@example.invalid'),
  ('00000000-0000-0000-0000-000000000603', 'update-coach@example.invalid'),
  ('00000000-0000-0000-0000-000000000604', 'update-quiet@example.invalid');
insert into public.coach_athletes (coach_id, athlete_id) values
  ('00000000-0000-0000-0000-000000000603', '00000000-0000-0000-0000-000000000601'),
  ('00000000-0000-0000-0000-000000000603', '00000000-0000-0000-0000-000000000604');

create temporary table phone (name text primary key, id uuid);
grant select, insert on phone to authenticated;
create temporary table published (name text primary key, id uuid, revision bigint);
grant select, insert, update on published to authenticated;
create temporary table claimed (run integer, subscription_id uuid, endpoint text,
  phone_key text, phone_secret text, seconds_left integer);

-- Everybody has a phone. The athlete has two with it on and one without; the coach and another
-- athlete have it on, and the last athlete only has the session reminder.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000601', true);
insert into phone select n, public.save_push_subscription('https://web.push.apple.com/' || n, 'key-' || n, 'secret')
from unnest(array['one', 'two', 'three']) n;
select is((select count(*) from public.push_subscriptions where programme_updates), 0::bigint,
  'saving a phone does not ask for programme updates');
update public.push_subscriptions set programme_updates = true
 where id in (select id from phone where name in ('one', 'two'));
select public.save_push_subscription('https://web.push.apple.com/one', 'key-one', 'secret');
select is((select count(*) from public.push_subscriptions where programme_updates), 2::bigint,
  'an athlete turns it on for a phone, and saving the phone again leaves it on');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000604', true);
insert into phone select 'quiet', public.save_push_subscription('https://web.push.apple.com/quiet', 'key', 'secret');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000602', true);
insert into phone select 'other', public.save_push_subscription('https://web.push.apple.com/other', 'key', 'secret');
update public.push_subscriptions set programme_updates = true;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000603', true);
insert into phone select 'coach', public.save_push_subscription('https://web.push.apple.com/coach', 'key', 'secret');
update public.push_subscriptions set programme_updates = true;
reset role;
select is((select array_agg(p.name order by p.name) from phone p
    join public.push_subscriptions s on s.id = p.id where s.programme_updates),
  array['coach', 'one', 'other', 'two'], 'nobody can turn it on or off for another account''s phone');

-- The coach publishes, and corrects it straight away.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000603', true);
insert into published select 'new', p.* from public.coach_publish_program('00000000-0000-0000-0000-000000000601',
  'Invented block', '{"meta":{"schema":"tp-program-2","version":1}}') p;
select is((select r.revision from published p, public.coach_revise_program(
    '00000000-0000-0000-0000-000000000601', p.id, p.revision,
    '{"meta":{"schema":"tp-program-2","version":2}}') r where p.name = 'new'), 2::bigint,
  'a publish and a revision go through');
insert into published select 'unheard', p.* from public.coach_publish_program('00000000-0000-0000-0000-000000000604',
  'Invented block', '{"meta":{"schema":"tp-program-2","version":1}}') p;
-- The coach's own programme, and the other athlete's own import.
insert into public.programs (owner_id, title, schema_version, program_version, payload) values
  ('00000000-0000-0000-0000-000000000603', 'Own', 'tp-program-2', 1, '{"meta":{"schema":"tp-program-2","version":1}}');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000602', true);
insert into public.programs (owner_id, title, schema_version, program_version, payload) values
  ('00000000-0000-0000-0000-000000000602', 'Own', 'tp-program-2', 1, '{"meta":{"schema":"tp-program-2","version":1}}');
select throws_ok($$select public.coach_publish_program('00000000-0000-0000-0000-000000000601',
    'Not theirs', '{"meta":{"schema":"tp-program-2","version":1}}')$$,
  '42501', null, 'somebody who is not the coach cannot publish, so cannot notify');
reset role;
select is((select array_agg(distinct owner_id) from private.programme_notices),
  array['00000000-0000-0000-0000-000000000601'::uuid],
  'only the athlete the coach wrote for has anything waiting, and only because they asked');
select is((select count(*) from private.programme_notices), 2::bigint, 'one for each change');

-- Ten quiet minutes, counted from the last change.
insert into claimed select 0, * from public.claim_programme_updates();
update private.programme_notices set changed_at = now() - interval '20 minutes'
 where id = (select min(id) from private.programme_notices);
insert into claimed select 0, * from public.claim_programme_updates();
select is((select count(*) from claimed), 0::bigint, 'nothing is sent while the coach may still be correcting it');
update private.programme_notices set changed_at = now() - interval '10 minutes'
 where id = (select max(id) from private.programme_notices);
insert into claimed select 1, * from public.claim_programme_updates();
insert into claimed select 2, * from public.claim_programme_updates();
select is((select array_agg(p.name order by p.name) from claimed c join phone p on p.id = c.subscription_id where run = 1),
  array['one', 'two'],
  'two changes are one notification on each phone that asked, and on nobody else''s');
select is((select count(*) from claimed where run = 2), 0::bigint, 'a second run finds nothing to send');
select ok((select bool_and(endpoint like 'https://web.push.apple.com/%' and phone_key like 'key-%'
    and phone_secret = 'secret' and seconds_left = 86400) from claimed), 'the sender gets what it needs to send');
select is((select count(*) from private.programme_notices), 0::bigint, 'and nothing is kept once it is sent');

-- Checked again at the moment of sending.
create function pg_temp.change(who uuid, aged interval) returns void language sql as $$
  insert into private.programme_notices (owner_id, program_id, changed_at)
  select who, id, now() - aged from published where name = 'new';
$$;
select pg_temp.change('00000000-0000-0000-0000-000000000601', interval '25 hours');
select is((select count(*) from public.claim_programme_updates()), 0::bigint, 'a change from yesterday is not news');
select lives_ok($$select private.run_programme_updates()$$, 'the job runs with no address or token stored');
select is((select count(*) from private.programme_notices), 0::bigint, 'and clears what is too old to send');

select pg_temp.change('00000000-0000-0000-0000-000000000601', interval '1 hour');
update public.programs set deleted_at = now() where id = (select id from published where name = 'new');
select is((select count(*) from public.claim_programme_updates()), 0::bigint, 'nor is one to a programme since removed');
update public.programs set deleted_at = null where id = (select id from published where name = 'new');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000601', true);
update public.push_subscriptions set programme_updates = false;
reset role;
select is((select count(*) from public.claim_programme_updates()), 0::bigint, 'nor one for a switch since turned off');
select is((select count(*) from public.push_subscriptions p join phone on phone.id = p.id
    where phone.name in ('one', 'two', 'three')), 3::bigint,
  'and turning it off leaves the phones there for the session reminder');

-- The export says which phones asked, and never where they are.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000602', true);
select is(public.export_own_account() #> '{notifications,phones,0,programmeUpdates}', 'true'::jsonb,
  'the account export carries the choice');
select ok(public.export_own_account()::text not like '%web.push.apple.com%', 'but not the phone''s address');
reset role;

-- A notice that cannot be stored never costs the coach their save.
update public.push_subscriptions set programme_updates = true
 where id = (select id from phone where name = 'one');
update published p set revision = g.revision from public.programs g where g.id = p.id;
alter table private.programme_notices add constraint broken check (false) not valid;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000603', true);
select lives_ok($$select public.coach_publish_program('00000000-0000-0000-0000-000000000601',
    'Saved anyway', '{"meta":{"schema":"tp-program-2","version":1}}')$$,
  'publishing works when the notice cannot be stored');
select lives_ok(format($$select public.coach_revise_program('00000000-0000-0000-0000-000000000601', %L, %s,
    '{"meta":{"schema":"tp-program-2","version":3}}')$$, id, revision), 'and so does revising')
from published where name = 'new';
reset role;
select is((select count(*) from public.programs where title = 'Saved anyway' or program_version = 3), 2::bigint,
  'and both are in the library');
select is((select count(*) from private.programme_notices), 0::bigint, 'with no notice');
alter table private.programme_notices drop constraint broken;

select pg_temp.change('00000000-0000-0000-0000-000000000601', interval '1 hour');
delete from auth.users where id = '00000000-0000-0000-0000-000000000601';
select is((select count(*) from private.programme_notices), 0::bigint, 'and everything goes with the account');

select * from finish();
rollback;
