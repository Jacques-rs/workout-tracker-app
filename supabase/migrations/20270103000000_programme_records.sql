begin;

-- When each programme started and ended, and why it was stopped. What the record promises:
-- "Programme records" in docs/backend.md.
--
-- Its own table, not columns on public.programs: every update there moves `revision`, which a
-- phone reads as an update from the coach and a coach's save checks against.
create table public.programme_records (
  program_id uuid primary key,
  owner_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  started_on date,
  ended_on date,
  stop_reason text not null default '',
  -- When the athlete changed it, by the phone's clock: the later change wins.
  changed_at timestamptz not null,
  revision bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint programme_records_program_owner_fkey
    foreign key (program_id, owner_id)
    references public.programs (id, owner_id) on delete cascade,
  constraint programme_records_dates_ordered check (ended_on >= started_on),
  constraint programme_records_reason_bounded check (length(stop_reason) <= 500),
  constraint programme_records_reason_needs_end check (stop_reason = '' or ended_on is not null),
  constraint programme_records_revision_valid check (revision > 0)
);

create index programme_records_owner_idx on public.programme_records (owner_id);

create function private.set_programme_record_metadata()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.revision := 1;
    new.created_at := statement_timestamp();
  else
    new.program_id := old.program_id;
    new.owner_id := old.owner_id;
    new.created_at := old.created_at;
    new.revision := old.revision + 1;
  end if;
  -- A phone clock running ahead must not win every later change. Milliseconds, because that
  -- is all a phone can hold and compare.
  new.changed_at := date_trunc('milliseconds', least(new.changed_at, statement_timestamp()));
  new.updated_at := statement_timestamp();
  return new;
end;
$$;

revoke all on function private.set_programme_record_metadata() from public;

create trigger programme_records_set_metadata
before insert or update on public.programme_records
for each row execute function private.set_programme_record_metadata();

alter table public.programme_records enable row level security;
alter table public.programme_records force row level security;

create policy programme_records_select_own
on public.programme_records for select
to authenticated
using ((select auth.uid()) = owner_id);

create policy programme_records_insert_own
on public.programme_records for insert
to authenticated
with check ((select auth.uid()) = owner_id);

create policy programme_records_update_own
on public.programme_records for update
to authenticated
using ((select auth.uid()) = owner_id)
with check ((select auth.uid()) = owner_id);

revoke all on table public.programme_records from public, anon, authenticated, service_role;

-- No delete for the athlete: undoing a start is a write, and the row goes with its programme.
grant select, insert on table public.programme_records to authenticated;
grant update (started_on, ended_on, stop_reason, changed_at)
  on table public.programme_records to authenticated;
grant select, insert, update, delete on table public.programme_records to service_role;

-- The account export carries the records too.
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
    'programmeRecords', coalesce((
      select jsonb_agg(jsonb_build_object(
        'programmeId', r.program_id, 'startDate', r.started_on, 'endDate', r.ended_on,
        'stopReason', r.stop_reason, 'changedAt', r.changed_at, 'revision', r.revision,
        'createdAt', r.created_at, 'updatedAt', r.updated_at
      ) order by r.created_at, r.program_id)
      from public.programme_records r where r.owner_id = auth.uid()
    ), '[]'::jsonb),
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
