begin;

-- The opt-in notification for a programme a coach published or revised. What it promises, and
-- why applying this file is what makes the switch appear: "Programme updates" in docs/backend.md.

alter table public.push_subscriptions
  add column programme_updates boolean not null default false;
grant update (programme_updates) on table public.push_subscriptions to authenticated;

-- Changes still to be told, for athletes who asked. In `private`, so no account can read or
-- write it. Rows are only ever added and deleted: one row per athlete, updated in place, could
-- make a coach's save wait on the sender's lock.
create table private.programme_notices (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  program_id uuid not null,
  changed_at timestamptz not null default now(),
  constraint programme_notices_program_owner_fkey
    foreign key (program_id, owner_id)
    references public.programs (id, owner_id) on delete cascade
);
alter table private.programme_notices enable row level security;
alter table private.programme_notices force row level security;
revoke all on table private.programme_notices from public, anon, authenticated, service_role;

-- Every failure is swallowed: the coach's save matters and this does not.
create function private.note_programme_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into private.programme_notices (owner_id, program_id)
    select new.owner_id, new.id
    where exists (select 1 from public.push_subscriptions p
                  where p.owner_id = new.owner_id and p.programme_updates);
  exception when others then
    raise warning 'programme notice not stored: %', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function private.note_programme_change() from public;

-- Somebody signed in who is not the owner can only be a coach, through the coach_* functions.
-- The athlete's own import, and maintenance with no signed-in account, tell nobody.
create trigger programs_note_change
after insert or update of payload on public.programs
for each row when (auth.uid() <> new.owner_id)
execute function private.note_programme_change();

-- Athletes to tell. Ten quiet minutes first, so a correction right after publishing is one
-- notification; after a day it is no longer news.
create function private.due_programme_updates(moment timestamptz)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select n.owner_id
  from private.programme_notices n
  join public.programs p on p.id = n.program_id
  where p.deleted_at is null and n.changed_at > moment - interval '1 day'
  group by n.owner_id
  having max(n.changed_at) <= moment - interval '10 minutes';
$$;

revoke all on function private.due_programme_updates(timestamptz) from public;

-- Deleted before anything is sent, all of an athlete's at once. Two runs at once meet on the
-- row locks, and the second finds the rows gone; a failed send is not retried.
create function public.claim_programme_updates()
returns table (subscription_id uuid, endpoint text, phone_key text, phone_secret text, seconds_left integer)
language sql
volatile
security definer
set search_path = ''
as $$
  with claimed as (
    delete from private.programme_notices n
    where n.owner_id in (select private.due_programme_updates(now()))
    returning n.owner_id
  )
  select p.id, p.endpoint, p.p256dh, p.auth, 86400
  from public.push_subscriptions p
  where p.programme_updates and p.owner_id in (select c.owner_id from claimed c);
$$;

revoke all on function public.claim_programme_updates() from public, anon, authenticated;
grant execute on function public.claim_programme_updates() to service_role;

-- A job of its own, so nothing here can hold up or break the session reminder. Both call the
-- same sender, and the body says which to claim.
create function private.run_programme_updates()
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  sender_url text;
  sender_token text;
begin
  delete from private.programme_notices where changed_at < now() - interval '1 day';
  if not exists (select 1 from private.due_programme_updates(now())) then return; end if;
  select decrypted_secret into sender_url
    from vault.decrypted_secrets where name = 'push_sender_url';
  select decrypted_secret into sender_token
    from vault.decrypted_secrets where name = 'push_sender_token';
  if sender_url is null or sender_token is null then return; end if;
  perform net.http_post(
    url := sender_url,
    body := jsonb_build_object('kind', 'programme-update'),
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-push-sender-token', sender_token),
    timeout_milliseconds := 20000);
end;
$$;

revoke all on function private.run_programme_updates() from public;

select cron.schedule('programme-updates', '*/5 * * * *', 'select private.run_programme_updates()')
where not exists (select 1 from cron.job where jobname = 'programme-updates');

-- The account export says which phones asked. A waiting notice is left out: the programme's own
-- `updatedAt` already says when it changed.
create or replace function public.export_own_account()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'account', jsonb_build_object('id', auth.uid(), 'email', auth.jwt() ->> 'email'),
    'settings', coalesce((
      select jsonb_build_object(
        'values', us.settings, 'fieldUpdatedAt', us.field_updated_at,
        'revision', us.revision, 'createdAt', us.created_at, 'updatedAt', us.updated_at
      )
      from public.user_settings us where us.owner_id = auth.uid()
    ), 'null'::jsonb),
    'healthConsents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'action', c.action, 'consentVersion', c.consent_version,
        'decidedAt', c.decided_at, 'recordedAt', c.recorded_at
      ) order by c.decided_at, c.recorded_at, c.id)
      from public.health_consents c where c.owner_id = auth.uid()
    ), '[]'::jsonb),
    'notifications', jsonb_build_object(
      'phones', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', n.id, 'createdAt', n.created_at, 'programmeUpdates', n.programme_updates)
          order by n.created_at, n.id)
        from public.push_subscriptions n where n.owner_id = auth.uid()
      ), '[]'::jsonb),
      'reminders', coalesce((
        select jsonb_agg(jsonb_build_object(
          'sessionId', r.session_id, 'phoneId', r.subscription_id,
          'sendAt', r.send_at, 'sendBefore', r.send_before, 'sentAt', r.sent_at
        ) order by r.send_at, r.session_id)
        from public.session_reminders r where r.owner_id = auth.uid()
      ), '[]'::jsonb)
    ),
    'programmes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', p.title, 'schemaVersion', p.schema_version,
        'programVersion', p.program_version, 'payload', p.payload, 'revision', p.revision,
        'createdAt', p.created_at, 'updatedAt', p.updated_at, 'deletedAt', p.deleted_at
      ) order by p.created_at, p.id)
      from public.programs p where p.owner_id = auth.uid()
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'programId', s.program_id, 'conflictOf', s.conflict_of,
        'date', s.session_date, 'day', s.day, 'week', s.week,
        'schemaVersion', s.schema_version, 'programVersion', s.program_version,
        'payload', s.payload, 'revision', s.revision, 'createdAt', s.created_at,
        'updatedAt', s.updated_at, 'deletedAt', s.deleted_at
      ) order by s.created_at, s.id)
      from public.session_logs s where s.owner_id = auth.uid()
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.export_own_account() from public, anon;
grant execute on function public.export_own_account() to authenticated;

commit;
