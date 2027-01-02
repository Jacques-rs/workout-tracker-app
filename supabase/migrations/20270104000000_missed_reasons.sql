begin;

-- Why an athlete missed sessions: one answer per programme and week. What it promises:
-- "Missed-session reasons" in docs/backend.md.
create table public.missed_reasons (
  program_id uuid not null,
  week integer not null,
  owner_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  -- Empty when the athlete skipped the question, which is an answer: it is not asked again.
  -- Anything else can name an illness or injury, so it is health data.
  reason text not null default '',
  -- When the athlete answered, by the phone's clock: the later change wins.
  changed_at timestamptz not null,
  revision bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (program_id, week),
  constraint missed_reasons_program_owner_fkey
    foreign key (program_id, owner_id)
    references public.programs (id, owner_id) on delete cascade,
  constraint missed_reasons_week_valid check (week >= 1),
  constraint missed_reasons_reason_bounded check (length(reason) <= 500),
  constraint missed_reasons_revision_valid check (revision > 0)
);

create index missed_reasons_owner_idx on public.missed_reasons (owner_id);

create function private.set_missed_reason_metadata()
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
    new.week := old.week;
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

revoke all on function private.set_missed_reason_metadata() from public;

create trigger missed_reasons_set_metadata
before insert or update on public.missed_reasons
for each row execute function private.set_missed_reason_metadata();

alter table public.missed_reasons enable row level security;
alter table public.missed_reasons force row level security;

create policy missed_reasons_select_own
on public.missed_reasons for select
to authenticated
using ((select auth.uid()) = owner_id);

create policy missed_reasons_insert_own
on public.missed_reasons for insert
to authenticated
with check ((select auth.uid()) = owner_id);

create policy missed_reasons_update_own
on public.missed_reasons for update
to authenticated
using ((select auth.uid()) = owner_id)
with check ((select auth.uid()) = owner_id);

revoke all on table public.missed_reasons from public, anon, authenticated, service_role;

-- No delete for the athlete: a missing row would be asked about again. A reason is taken back by
-- writing it empty, and the rows go with their programme.
grant select, insert on table public.missed_reasons to authenticated;
grant update (reason, changed_at) on table public.missed_reasons to authenticated;
grant select, insert, update, delete on table public.missed_reasons to service_role;

-- The account export carries the answers too.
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
    'missedReasons', coalesce((
      select jsonb_agg(jsonb_build_object(
        'programmeId', m.program_id, 'week', m.week, 'reason', m.reason,
        'changedAt', m.changed_at, 'revision', m.revision,
        'createdAt', m.created_at, 'updatedAt', m.updated_at
      ) order by m.program_id, m.week)
      from public.missed_reasons m where m.owner_id = auth.uid()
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
