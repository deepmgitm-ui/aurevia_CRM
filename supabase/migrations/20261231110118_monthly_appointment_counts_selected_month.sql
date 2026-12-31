create or replace function public.crm_monthly_appointment_summary(p_assigned_to text default null, p_month date default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  viewer_role text := coalesce((select public.current_user_role())::text, '');
  viewer_id uuid := auth.uid();
  viewer_name text;
  month_start date := date_trunc('month', coalesce(p_month::timestamp, now() at time zone 'Asia/Kolkata'))::date;
  previous_month_start date := (date_trunc('month', coalesce(p_month::timestamp, now() at time zone 'Asia/Kolkata')) - interval '1 month')::date;
  next_month date := (date_trunc('month', coalesce(p_month::timestamp, now() at time zone 'Asia/Kolkata')) + interval '1 month')::date;
  result jsonb;
begin
  if viewer_id is null or viewer_role not in ('admin', 'manager', 'employee') then
    raise exception 'Sign in to view monthly appointment counts';
  end if;

  select p.name into viewer_name from public.profiles p where p.id = viewer_id;
  if viewer_role = 'employee' then p_assigned_to := viewer_name; end if;

  with appointments as materialized (
    select a.lead_id, a.kind,
      case
        when a.kind = 'ipdDone' and lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed') then 'completed'
        when a.kind in ('opdBooked', 'opdDone') and lower(btrim(l.status)) in ('opd done', 'consultation attended') then 'completed'
        else a.status
      end as status,
      case
        when a.kind = 'ipdDone' and lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed') then coalesce(public.crm_date(l.ipd_done_date), (status_change.created_at at time zone 'Asia/Kolkata')::date, a.starts_on)
        when a.kind in ('opdBooked', 'opdDone') and lower(btrim(l.status)) in ('opd done', 'consultation attended') then coalesce(public.crm_date(l.opd_done_date), (status_change.created_at at time zone 'Asia/Kolkata')::date, a.starts_on)
        else a.starts_on
      end as starts_on,
      l.assigned_to
    from public.crm_appointments a
    join public.leads l on l.id = a.lead_id
    left join lateral (
      select activity.created_at
      from public.lead_activities activity
      where activity.lead_id = l.id
        and activity.action_type = 'Status changed'
        and ((lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed') and (activity.description like '% → IPD Done' or activity.description like '% → Won' or activity.description like '% → Surgery Completed'))
          or (lower(btrim(l.status)) in ('opd done', 'consultation attended') and (activity.description like '% → OPD Done' or activity.description like '% → Consultation Attended')))
      order by activity.created_at desc, activity.id desc
      limit 1
    ) status_change on true
    where (p_assigned_to is null or lower(btrim(l.assigned_to)) = lower(btrim(p_assigned_to)))
      and lower(btrim(l.status)) not in ('dropped', 'lost')
      and (a.kind <> 'opdBooked' or lower(btrim(l.status)) in ('opd booked', 'consultation booked', 'opd done', 'consultation attended'))
      and (a.kind <> 'opdBooked' or a.legacy_column = 'opd_booked_date')
      and (a.kind <> 'ipdDone' or a.status = 'completed'
        or lower(btrim(l.status)) in ('ipd booked', 'surgery scheduled', 'ipd done', 'won', 'surgery completed'))
  ),
  legacy_completed as materialized (
    select l.id as lead_id,
      case when lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed') then 'ipdDone'::text else 'opdDone'::text end as kind,
      'completed'::text as status,
      case when lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed')
        then public.crm_date(l.ipd_done_date)
        else coalesce(public.crm_date(l.opd_done_date), public.crm_date(l.opd_booked_date), (status_change.created_at at time zone 'Asia/Kolkata')::date) end as starts_on,
      l.assigned_to
    from public.leads l
    left join lateral (
      select activity.created_at
      from public.lead_activities activity
      where activity.lead_id = l.id
        and activity.action_type = 'Status changed'
        and (activity.description like '% → OPD Done' or activity.description like '% → Consultation Attended')
      order by activity.created_at desc, activity.id desc
      limit 1
    ) status_change on true
    where lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed', 'opd done', 'consultation attended')
      and (p_assigned_to is null or lower(btrim(l.assigned_to)) = lower(btrim(p_assigned_to)))
      and not exists (
        select 1 from public.crm_appointments a
        where a.lead_id = l.id
          and ((lower(btrim(l.status)) in ('ipd done', 'won', 'surgery completed') and a.kind = 'ipdDone' and a.legacy_column = 'ipd_done_date')
            or (lower(btrim(l.status)) in ('opd done', 'consultation attended') and a.kind in ('opdBooked', 'opdDone')))
      )
  ),
  undated_bookings as materialized (
    select l.id as lead_id,
      case when lower(btrim(l.status)) in ('ipd booked', 'surgery scheduled') then 'ipdDone'::text else 'opdBooked'::text end as kind,
      'booked'::text as status,
      (coalesce(status_change.created_at, l.created_at) at time zone 'Asia/Kolkata')::date as starts_on,
      l.assigned_to
    from public.leads l
    left join lateral (
      select activity.created_at
      from public.lead_activities activity
      where activity.lead_id = l.id
        and activity.action_type = 'Status changed'
        and ((lower(btrim(l.status)) in ('opd booked', 'consultation booked')
              and (activity.description like '% → OPD Booked' or activity.description like '% → Consultation Booked'))
          or (lower(btrim(l.status)) in ('ipd booked', 'surgery scheduled')
              and (activity.description like '% → IPD Booked' or activity.description like '% → Surgery Scheduled')))
      order by activity.created_at desc, activity.id desc
      limit 1
    ) status_change on true
    where lower(btrim(l.status)) in ('opd booked', 'consultation booked', 'ipd booked', 'surgery scheduled')
      and (p_assigned_to is null or lower(btrim(l.assigned_to)) = lower(btrim(p_assigned_to)))
      and (
        (lower(btrim(l.status)) in ('opd booked', 'consultation booked')
          and public.crm_date(l.opd_booked_date) is null
          and not exists (select 1 from public.crm_appointments a where a.lead_id = l.id and a.kind = 'opdBooked' and a.legacy_column = 'opd_booked_date'))
        or (lower(btrim(l.status)) in ('ipd booked', 'surgery scheduled')
          and public.crm_date(l.ipd_done_date) is null
          and not exists (select 1 from public.crm_appointments a where a.lead_id = l.id and a.kind = 'ipdDone' and a.legacy_column = 'ipd_done_date'))
      )
      and (coalesce(status_change.created_at, l.created_at) at time zone 'Asia/Kolkata')::date >= previous_month_start
      and (coalesce(status_change.created_at, l.created_at) at time zone 'Asia/Kolkata')::date < next_month
  ),
  scoped as materialized (
    select * from appointments where starts_on >= previous_month_start and starts_on < next_month
    union all
    select * from legacy_completed where starts_on >= previous_month_start and starts_on < next_month
    union all
    select * from undated_bookings
  ),
  totals as (
    select
      count(*) filter (where starts_on >= month_start and kind = 'opdBooked' and status not in ('cancelled', 'no_show')) as opd_booked,
      count(*) filter (where starts_on >= month_start and kind in ('opdBooked', 'opdDone') and status = 'completed') as opd_done,
      count(*) filter (where starts_on >= month_start and kind = 'ipdDone' and status in ('booked', 'confirmed', 'arrived')) as ipd_booked,
      count(*) filter (where starts_on >= month_start and kind = 'ipdDone' and status = 'completed') as ipd_done,
      count(*) filter (where starts_on < month_start and kind = 'opdBooked' and status not in ('cancelled', 'no_show')) as previous_opd_booked,
      count(*) filter (where starts_on < month_start and kind in ('opdBooked', 'opdDone') and status = 'completed') as previous_opd_done,
      count(*) filter (where starts_on < month_start and kind = 'ipdDone' and status in ('booked', 'confirmed', 'arrived')) as previous_ipd_booked,
      count(*) filter (where starts_on < month_start and kind = 'ipdDone' and status = 'completed') as previous_ipd_done
    from scoped
  ),
  agent_totals as (
    select assigned_to,
      count(*) filter (where starts_on >= month_start and kind = 'opdBooked' and status not in ('cancelled', 'no_show')) as opd_booked,
      count(*) filter (where starts_on >= month_start and kind in ('opdBooked', 'opdDone') and status = 'completed') as opd_done,
      count(*) filter (where starts_on >= month_start and kind = 'ipdDone' and status in ('booked', 'confirmed', 'arrived')) as ipd_booked,
      count(*) filter (where starts_on >= month_start and kind = 'ipdDone' and status = 'completed') as ipd_done
    from scoped
    where nullif(btrim(assigned_to), '') is not null and btrim(assigned_to) <> '-'
    group by assigned_to
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', month_start, 'to', next_month - 1),
    'counts', jsonb_build_object('opdBooked', totals.opd_booked, 'opdDone', totals.opd_done, 'ipdBooked', totals.ipd_booked, 'ipdDone', totals.ipd_done),
    'previousPeriod', jsonb_build_object('from', previous_month_start, 'to', month_start - 1),
    'previousMonthCounts', jsonb_build_object('opdBooked', totals.previous_opd_booked, 'opdDone', totals.previous_opd_done, 'ipdBooked', totals.previous_ipd_booked, 'ipdDone', totals.previous_ipd_done),
    'byAgent', coalesce((
      select jsonb_agg(jsonb_build_object('assignedTo', agent_totals.assigned_to, 'opdBooked', agent_totals.opd_booked, 'opdDone', agent_totals.opd_done, 'ipdBooked', agent_totals.ipd_booked, 'ipdDone', agent_totals.ipd_done) order by agent_totals.assigned_to)
      from agent_totals
    ), '[]'::jsonb)
  ) into result from totals;
  return result;
end;
$function$;

revoke all on function public.crm_monthly_appointment_summary(text, date) from public, anon;
grant execute on function public.crm_monthly_appointment_summary(text, date) to authenticated;
