begin;

-- The opt-in reminder for an unfinished session. What it promises, what it stores and when
-- that is deleted: "Session reminder" in docs/backend.md.

-- A phone that asked for notifications. The endpoint and its keys are what a push service
-- needs to reach it, so the row exists only while the athlete wants one.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  -- The app saves its address each time it starts, so an old one is a phone no longer used.
  seen_at timestamptz not null default now(),
  constraint push_subscriptions_id_owner_unique unique (id, owner_id),
  constraint push_subscriptions_owner_endpoint_unique unique (owner_id, endpoint),
  constraint push_subscriptions_endpoint_valid
    check (endpoint like 'https://%' and length(endpoint) <= 2048),
  constraint push_subscriptions_keys_bounded
    check (length(p256dh) between 1 and 200 and length(auth) between 1 and 100)
);

-- One row per session, for as long as the session exists once sent: `sent_at` is what makes
-- it once. The phone works out both times in its own time zone, which is never stored.
create table public.session_reminders (
  session_id uuid primary key,
  owner_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  subscription_id uuid,
  send_at timestamptz not null,
  send_before timestamptz not null,
  sent_at timestamptz,
  constraint session_reminders_session_owner_fkey
    foreign key (session_id, owner_id)
    references public.session_logs (id, owner_id) on delete cascade,
  constraint session_reminders_subscription_owner_fkey
    foreign key (subscription_id, owner_id)
    references public.push_subscriptions (id, owner_id) on delete set null (subscription_id),
  constraint session_reminders_window_valid
    check (send_before > send_at and send_before <= send_at + interval '2 hours')
);

create index session_reminders_waiting_idx
  on public.session_reminders (send_at) where sent_at is null;
create index session_reminders_owner_idx on public.session_reminders (owner_id);
create index session_reminders_subscription_idx
  on public.session_reminders (subscription_id) where subscription_id is not null;

alter table public.push_subscriptions enable row level security;
alter table public.push_subscriptions force row level security;
alter table public.session_reminders enable row level security;
alter table public.session_reminders force row level security;

create policy push_subscriptions_select_own on public.push_subscriptions for select
to authenticated using ((select auth.uid()) = owner_id);
create policy push_subscriptions_insert_own on public.push_subscriptions for insert
to authenticated with check ((select auth.uid()) = owner_id);
create policy push_subscriptions_update_own on public.push_subscriptions for update
to authenticated using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy push_subscriptions_delete_own on public.push_subscriptions for delete
to authenticated using ((select auth.uid()) = owner_id);

create policy session_reminders_select_own on public.session_reminders for select
to authenticated using ((select auth.uid()) = owner_id);
create policy session_reminders_insert_own on public.session_reminders for insert
to authenticated with check ((select auth.uid()) = owner_id);
-- A sent reminder is out of the athlete's reach, or moving or deleting it would send another.
create policy session_reminders_update_own on public.session_reminders for update
to authenticated using ((select auth.uid()) = owner_id and sent_at is null)
with check ((select auth.uid()) = owner_id);
create policy session_reminders_delete_own on public.session_reminders for delete
to authenticated using ((select auth.uid()) = owner_id and sent_at is null);

revoke all on table public.push_subscriptions from public, anon, authenticated, service_role;
revoke all on table public.session_reminders from public, anon, authenticated, service_role;
grant select, delete on table public.push_subscriptions to authenticated;
grant insert (owner_id, endpoint, p256dh, auth) on table public.push_subscriptions to authenticated;
grant update (p256dh, auth, seen_at) on table public.push_subscriptions to authenticated;
grant select, delete on table public.session_reminders to authenticated;
grant insert (session_id, owner_id, subscription_id, send_at, send_before)
  on table public.session_reminders to authenticated;
grant update (subscription_id, send_at, send_before) on table public.session_reminders to authenticated;
grant select, insert, update, delete on table public.push_subscriptions to service_role;
grant select, insert, update, delete on table public.session_reminders to service_role;

-- Functions rather than a table call so that a phone's address travels in the request body,
-- never in a URL. Both run as the caller: row-level security stays the boundary.
create function public.save_push_subscription(phone_endpoint text, phone_key text, phone_secret text)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  insert into public.push_subscriptions as s (owner_id, endpoint, p256dh, auth)
  values ((select auth.uid()), phone_endpoint, phone_key, phone_secret)
  on conflict (owner_id, endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, seen_at = now()
  returning s.id;
$$;

create function public.schedule_session_reminder(
  workout uuid, phone uuid, due_at timestamptz, expires_at timestamptz)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  insert into public.session_reminders as r (session_id, owner_id, subscription_id, send_at, send_before)
  values (workout, (select auth.uid()), phone, due_at, expires_at)
  on conflict (session_id) do update
    set subscription_id = excluded.subscription_id,
        send_at = excluded.send_at, send_before = excluded.send_before
    where r.sent_at is null;
$$;

revoke all on function public.save_push_subscription(text, text, text) from public, anon;
revoke all on function public.schedule_session_reminder(uuid, uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;
grant execute on function public.schedule_session_reminder(uuid, uuid, timestamptz, timestamptz) to authenticated;

-- The whole rule for what is due, read at the moment of sending. `finishedAt` is "" only for a
-- session known to be unfinished; an absent key means not known, so it is never reminded.
create function private.due_session_reminders(moment timestamptz)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select r.session_id
  from public.session_reminders r
  join public.session_logs s on s.id = r.session_id
  where r.sent_at is null and r.subscription_id is not null
    and r.send_at <= moment and r.send_before > moment
    and s.deleted_at is null and s.conflict_of is null
    and s.payload ->> 'finishedAt' = '';
$$;

revoke all on function private.due_session_reminders(timestamptz) from public;

-- Marked as sent before anything is sent. Two runs at once meet on the row lock, and the
-- second then finds `sent_at` set, so a session is claimed once; a failed send is not retried.
create function public.claim_session_reminders()
returns table (subscription_id uuid, endpoint text, phone_key text, phone_secret text, seconds_left integer)
language sql
volatile
security definer
set search_path = ''
as $$
  with claimed as (
    update public.session_reminders r set sent_at = now()
    where r.sent_at is null
      and r.session_id in (select private.due_session_reminders(now()))
    returning r.subscription_id, r.send_before
  )
  select p.id, p.endpoint, p.p256dh, p.auth,
         floor(extract(epoch from c.send_before - now()))::integer
  from claimed c
  join public.push_subscriptions p on p.id = c.subscription_id;
$$;

revoke all on function public.claim_session_reminders() from public, anon, authenticated;
grant execute on function public.claim_session_reminders() to service_role;

create extension if not exists pg_net with schema extensions;

-- Calls the sender only when something is due. Until both vault secrets exist it does nothing,
-- so this migration is safe to apply before the function is deployed.
create function private.run_session_reminders()
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  sender_url text;
  sender_token text;
begin
  delete from public.session_reminders
   where sent_at is null and send_before < now() - interval '1 day';
  delete from public.push_subscriptions where seen_at < now() - interval '60 days';
  if not exists (select 1 from private.due_session_reminders(now())) then return; end if;
  select decrypted_secret into sender_url
    from vault.decrypted_secrets where name = 'push_sender_url';
  select decrypted_secret into sender_token
    from vault.decrypted_secrets where name = 'push_sender_token';
  if sender_url is null or sender_token is null then return; end if;
  perform net.http_post(
    url := sender_url,
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-push-sender-token', sender_token),
    timeout_milliseconds := 20000);
end;
$$;

revoke all on function private.run_session_reminders() from public;

select cron.schedule('session-reminders', '*/5 * * * *', 'select private.run_session_reminders()')
where not exists (select 1 from cron.job where jobname = 'session-reminders');

-- pg_cron keeps a row per run for ever, and this job alone adds 288 a day.
select cron.schedule('trim-cron-history', '23 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$)
where not exists (select 1 from cron.job where jobname = 'trim-cron-history');

-- The account export carries the phones and the reminders, without a phone's address or keys:
-- those are how to send to it, not something about the athlete.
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
        select jsonb_agg(jsonb_build_object('id', n.id, 'createdAt', n.created_at)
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
