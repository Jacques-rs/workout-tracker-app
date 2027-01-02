begin;

-- What a coach needs to tell missed from not reached, as the phone does: when each programme
-- started and ended, why it was stopped, why sessions were missed, and whether a programme runs
-- in order. What it promises: "What a coach reads about a programme" in docs/backend.md.
--
-- One object, so it is one reading of the account and no row limit can cut it short. The existing
-- coach_* functions keep their shapes.
create function public.coach_programme_facts(athlete uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  consented boolean;
begin
  -- A coach who trains too asks for their own account, which no link can cover.
  if (athlete = auth.uid()) is not true then
    perform private.require_coach_of(athlete);
  end if;
  consented := private.health_consent_given(athlete);
  return jsonb_build_object(
    -- Says why the reasons are missing, so their absence is not read as "no reason".
    'healthConsent', consented,
    -- Only this one kind of setting: the rest are the athlete's own.
    'runInOrder', coalesce((
      select jsonb_object_agg(s.key, s.value)
      from public.user_settings us, jsonb_each(us.settings) as s (key, value)
      where us.owner_id = athlete and starts_with(s.key, 'runInOrder:')
    ), '{}'::jsonb),
    'programmes', coalesce((
      select jsonb_agg(jsonb_build_object('programmeId', p.id, 'createdAt', p.created_at)
                       order by p.created_at, p.id)
      from public.programs p
      where p.owner_id = athlete and p.deleted_at is null
    ), '[]'::jsonb),
    'programmeRecords', coalesce((
      select jsonb_agg(jsonb_build_object(
        'programmeId', r.program_id, 'startDate', r.started_on, 'endDate', r.ended_on,
        'stopReason', case when consented then r.stop_reason end, 'changedAt', r.changed_at
      ) order by r.program_id)
      from public.programme_records r
      join public.programs p on p.id = r.program_id
      where r.owner_id = athlete and p.deleted_at is null
    ), '[]'::jsonb),
    'missedReasons', coalesce((
      select jsonb_agg(jsonb_build_object(
        'programmeId', m.program_id, 'week', m.week, 'reason', m.reason,
        'changedAt', m.changed_at
      ) order by m.program_id, m.week)
      from public.missed_reasons m
      join public.programs p on p.id = m.program_id
      where consented and m.owner_id = athlete and p.deleted_at is null
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.coach_programme_facts(uuid) from public, anon;
grant execute on function public.coach_programme_facts(uuid) to authenticated;

commit;
