-- Align daily/team counts with the existing main dashboard and lead list.
-- Function signatures, caller permissions, and RLS remain unchanged.

CREATE OR REPLACE FUNCTION public.crm_daily_work_counts(p_day date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with requested_day as (
    select
      p_day::timestamp at time zone 'Asia/Kolkata' as starts_at,
      (p_day + 1)::timestamp at time zone 'Asia/Kolkata' as ends_at,
      p_day = (now() at time zone 'Asia/Kolkata')::date as is_today
  )
  select jsonb_build_object(
    'assigned', (
      select count(*)
      from public.leads l cross join requested_day d
      where case when d.is_today then
        l.workflow_bucket = 'fresh'
        and coalesce(l.fresh_pending_since, l.assigned_fresh_since, l.created_at) >= d.starts_at
        and coalesce(l.fresh_pending_since, l.assigned_fresh_since, l.created_at) < d.ends_at
      else l.assigned_at >= d.starts_at and l.assigned_at < d.ends_at
      end
    ),
    'opd', (
      select count(distinct lead_id)
      from public.crm_appointments
      where starts_on = p_day and kind in ('opdBooked', 'opdDone')
        and status not in ('cancelled', 'no_show')
    ),
    'opdDone', (
      select count(distinct lead_id)
      from public.crm_appointments
      where starts_on = p_day and kind in ('opdBooked', 'opdDone') and status = 'completed'
    ),
    'ipdDone', (
      select count(distinct lead_id)
      from public.crm_appointments
      where starts_on = p_day and kind = 'ipdDone' and status = 'completed'
    ),
    'ipd', (
      select count(distinct lead_id)
      from public.crm_appointments
      where starts_on = p_day and kind = 'ipdDone' and status not in ('cancelled', 'no_show')
    )
  );
$function$;

CREATE OR REPLACE FUNCTION public.crm_team_bucket_groups()
 RETURNS TABLE(assigned_to text, bucket text, lead_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with today as (
    select
      ((now() at time zone 'Asia/Kolkata')::date::timestamp at time zone 'Asia/Kolkata') as starts_at,
      (((now() at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata') as ends_at
  ),
  categorized as (
    select l.assigned_to, case
      when l.workflow_bucket = 'fresh'
        and coalesce(l.fresh_pending_since, l.assigned_fresh_since, l.created_at) >= d.starts_at
        and coalesce(l.fresh_pending_since, l.assigned_fresh_since, l.created_at) < d.ends_at then 'fresh'
      when l.workflow_bucket = 'fresh'
        and coalesce(l.fresh_pending_since, l.assigned_fresh_since, l.created_at) < d.starts_at then 'new'
      when l.workflow_bucket = 'closed'
        and lower(btrim(coalesce(l.status, ''))) in ('dropped', 'lost', 'not interested') then 'lost'
      when l.workflow_bucket = 'closed' then null
      when l.workflow_bucket = 'followup' and public.crm_is_followup_work_status(l.status) then 'followup'
      when l.workflow_bucket = 'followup' then null
      else l.workflow_bucket
    end as bucket
    from public.leads l cross join today d
  )
  select categorized.assigned_to, categorized.bucket, count(*)
  from categorized
  where categorized.bucket is not null
  group by categorized.assigned_to, categorized.bucket
  order by categorized.assigned_to, categorized.bucket;
$function$;
