-- Keep task-card counters scoped to the same search as their lead list.
CREATE OR REPLACE FUNCTION public.crm_task_page(p_bucket text DEFAULT 'all'::text, p_search text DEFAULT ''::text, p_page integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with base as (
   select l.*,
     greatest(coalesce(l.updated_at,l.created_at),
       coalesce((select max(a.created_at) from public.lead_activities a where a.lead_id=l.id),l.created_at),
       coalesce(l.assigned_at,l.created_at)) as last_touched_at
   from public.leads l
   where lower(btrim(l.status)) not in('lost','dropped','ipd done','surgery completed','won')
   and (p_search='' or strpos(lower(concat_ws(' ',l.name,l.phone,l.disease,l.assigned_to,l.source)),lower(p_search))>0)
 ),
 scoped as(select * from base where follow_up_day is not null),
 filtered as(
   select * from base
   where case p_bucket
     when 'stale' then last_touched_at < now()-interval '3 days'
     when 'overdue' then follow_up_day is not null and follow_up_day<(now() at time zone 'Asia/Kolkata')::date
     when 'today' then follow_up_day=(now() at time zone 'Asia/Kolkata')::date
     when 'upcoming' then follow_up_day>(now() at time zone 'Asia/Kolkata')::date
     else follow_up_day is not null
   end
 ),
 page as(
   select id,name,phone,disease,follow_up_date,follow_up_at,status,temperature,assigned_to,source,remarks,last_touched_at
   from filtered
   order by case when p_bucket='stale' then last_touched_at end,
     follow_up_day nulls last,coalesce(follow_up_at,'infinity'::timestamptz),id
   limit 50 offset (greatest(1,least(p_page,100000))-1)*50
 )
 select jsonb_build_object(
   'leads',coalesce((select jsonb_agg(to_jsonb(page)) from page),'[]'::jsonb),
   'total',(select count(*) from filtered),
   'stats',(select jsonb_build_object(
     'total',count(*),
     'overdue',count(*) filter(where follow_up_day<(now() at time zone 'Asia/Kolkata')::date),
     'today',count(*) filter(where follow_up_day=(now() at time zone 'Asia/Kolkata')::date),
     'upcoming',count(*) filter(where follow_up_day>(now() at time zone 'Asia/Kolkata')::date),
     'stale',(select count(*) from base where last_touched_at < now()-interval '3 days')
   ) from scoped)
 )
$function$;
