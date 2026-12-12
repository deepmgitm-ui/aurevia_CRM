-- Read-only shared numbers directory. Inputs are lead IDs, not phone numbers.
-- Role and row visibility apply before looking up any group or disclosing a count.
create or replace function public.crm_shared_contact_counts(p_lead_ids uuid[])
returns table(lead_id uuid, patient_count bigint)
language sql stable security invoker set search_path = ''
as $$
  with anchors as materialized (
    select l.id, right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10) as identity
    from public.leads l
    where coalesce(cardinality(p_lead_ids),0) between 1 and 75
      and (select auth.uid()) is not null
      and (select public.current_user_role())::text in ('admin','manager')
      and l.id = any(p_lead_ids)
      and length(regexp_replace(coalesce(l.phone,''),'\D','','g')) >= 10
  ), groups as materialized (
    select selected.identity, (
      select count(*) from public.leads l
      where length(regexp_replace(coalesce(l.phone,''),'\D','','g')) >= 10
        and right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10) = selected.identity
    ) as patient_count
    from (select distinct identity from anchors) selected
  )
  select a.id, g.patient_count from anchors a join groups g using (identity)
  where g.patient_count > 1;
$$;

create or replace function public.crm_shared_contact_patients(p_lead_id uuid)
returns table(lead_id uuid, lead_number bigint, patient_name text, patient_count bigint)
language sql stable security invoker set search_path = ''
as $$
  with anchor as materialized (
    select right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10) as identity
    from public.leads l
    where (select auth.uid()) is not null
      and (select public.current_user_role())::text in ('admin','manager')
      and l.id = p_lead_id
      and length(regexp_replace(coalesce(l.phone,''),'\D','','g')) >= 10
  )
  select l.id, l.lead_sequence_id::bigint, l.name::text, count(*) over ()
  from public.leads l join anchor a on
    right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10) = a.identity
  where length(regexp_replace(coalesce(l.phone,''),'\D','','g')) >= 10
  order by (l.id = p_lead_id) desc, l.lead_sequence_id, l.id
  limit 100;
$$;

revoke all on function public.crm_shared_contact_counts(uuid[]) from public, anon;
revoke all on function public.crm_shared_contact_patients(uuid) from public, anon;
grant execute on function public.crm_shared_contact_counts(uuid[]) to authenticated;
grant execute on function public.crm_shared_contact_patients(uuid) to authenticated;
