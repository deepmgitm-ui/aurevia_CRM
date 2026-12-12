-- Keep the team flow; let an employee use the shared-contact exception only from their own lead.
create or replace function public.crm_create_manual_shared_phone_lead(p_request_id uuid, p_confirmed_phone text, p_confirmed_name text, p_lead jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text := coalesce((select public.current_user_role())::text, '');
  owner_name text := '-';
  anchor_id uuid;
  owner_profile_id text := nullif(p_lead->>'assign_profile_id','');
  ph text := right(regexp_replace(coalesce(p_lead->>'phone', ''), '\D', '', 'g'), 10);
  patient_name text := btrim(coalesce(p_lead->>'name', ''));
  name_key text := regexp_replace(lower(patient_name), '[[:space:][:punct:]]+', '', 'g');
  lead_status text := p_lead->>'status';
  lead_row public.leads;
  prior crm_private.shared_phone_add_receipts;
  peer_ids uuid[];
  receipt_salt uuid := gen_random_uuid();
begin
  if actor is null or actor_role not in ('admin', 'manager', 'employee') then
    raise exception using errcode = '42501', message = 'Sign in before adding another patient.';
  end if;
  if p_request_id is null or jsonb_typeof(p_lead) is distinct from 'object'
    or length(ph) <> 10 or ph is distinct from p_confirmed_phone
    or patient_name is distinct from p_confirmed_name or length(patient_name) > 160 or length(name_key) < 2
    or lead_status is null or lead_status not in (
      'New','Follow-Up','DNP','DNP2','DNP3','RNR','Not Interested','Didn’t Enquired','Budget Issue',
      'Location Issue','Language Issue','Non Surgical','OPD Booked','OPD Done','IPD Done','IPD Booked',
      'Dropped','Invalid Number','CallBack','Wrong Number'
    ) then
    raise exception using errcode = '22023', message = 'Review the current name and phone, then confirm again.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 1));
  perform pg_advisory_xact_lock(hashtextextended(ph, 0));
  if actor_role = 'employee' then
    -- Employees have no general duplicate override. Lock an existing lead
    -- assigned to this identity and verify its current contact number.
    if coalesce(p_lead->>'anchor_lead_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception using errcode='42501', message='Open your assigned lead and use Add another person.';
    end if;
    anchor_id := (p_lead->>'anchor_lead_id')::uuid;
    select p.name into owner_name from public.profiles p where p.id=actor and p.role::text='employee';
    if nullif(btrim(coalesce(owner_name,'')),'') is null or btrim(owner_name)='-'
      or exists(select 1 from public.profiles p where p.id<>actor and lower(btrim(p.name))=lower(btrim(owner_name))) then
      raise exception using errcode='42501', message='Your CRM assignment identity could not be verified.';
    end if;
    perform 1 from public.leads l where l.id=anchor_id and l.assigned_to=owner_name
      and right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10)=ph for share of l;
    if not found then
      raise exception using errcode='42501', message='This lead or its contact number is no longer available to you.';
    end if;
    if owner_profile_id is not null then
      raise exception using errcode='42501', message='The new lead is assigned to you. An admin can transfer it later.';
    end if;
  elsif owner_profile_id is not null then
    if owner_profile_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception using errcode='22023', message='Choose an eligible assignee.';
    end if;
    select p.name into owner_name from public.profiles p
      where p.id=owner_profile_id::uuid and p.role::text in ('employee','admin','manager');
    if nullif(btrim(coalesce(owner_name,'')),'') is null or btrim(owner_name)='-'
      or exists(select 1 from public.profiles p where p.id<>owner_profile_id::uuid and lower(btrim(p.name))=lower(btrim(owner_name))) then
      raise exception using errcode='22023', message='Choose an eligible assignee.';
    end if;
  end if;
  select * into prior from crm_private.shared_phone_add_receipts where request_id = p_request_id;
  if found then
    if prior.actor_id <> actor then raise exception using errcode = '42501', message = 'Start a new shared-number confirmation.'; end if;
    select * into lead_row from public.leads where id = prior.lead_id;
    if not found or (actor_role = 'employee' and lead_row.assigned_to is distinct from owner_name)
      or lead_row.name <> patient_name or right(regexp_replace(coalesce(lead_row.phone, ''), '\D', '', 'g'), 10) <> ph then
      raise exception using errcode = '22023', message = 'The earlier confirmed lead changed. Check Leads before trying again.';
    end if;
    return to_jsonb(lead_row);
  end if;
  select array(select l.id from public.leads l where length(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g')) >= 10
    and right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) = ph order by l.id for key share)
    into peer_ids;
  if cardinality(peer_ids) = 0 then
    raise exception using errcode = '22023', message = 'This number is no longer shared. Use the normal Add Lead button.';
  end if;
  if exists(select 1 from public.leads l where l.id = any(peer_ids)
    and regexp_replace(lower(btrim(l.name)), '[[:space:][:punct:]]+', '', 'g') = name_key) then
    if actor_role = 'employee' then
      raise exception using errcode = '23505', message = 'Could not add a separate patient with these details. Check the name or ask an admin.';
    end if;
    raise exception using errcode = '23505', message = 'This patient already has a lead with that number. Open the existing lead instead.';
  end if;
  lead_row.id := gen_random_uuid();
  insert into crm_private.shared_phone_add_receipts(request_id,lead_id,actor_id,transaction_id,peer_ids,salt,phone_digest)
    values(p_request_id,lead_row.id,actor,pg_current_xact_id(),peer_ids,receipt_salt,
      sha256(convert_to(ph || ':' || receipt_salt::text,'UTF8')));
  insert into public.leads(id,name,phone,email,gender,city,disease,insurance_status,remarks,lead_date,
    follow_up_date,source,source_batch_id,source_batch_label,source_batch_created_at,assigned_to,status)
  values (lead_row.id,patient_name,ph,coalesce(nullif(left(btrim(p_lead->>'email'),254),''),'-'),
    coalesce(nullif(left(btrim(p_lead->>'gender'),40),''),'-'),
    coalesce(nullif(left(btrim(p_lead->>'city'),120),''),'-'),
    coalesce(nullif(left(btrim(p_lead->>'disease'),160),''),'-'),
    coalesce(nullif(left(btrim(p_lead->>'insurance_status'),80),''),'-'),
    coalesce(left(btrim(p_lead->>'remarks'),5000),''),
    coalesce(nullif(left(btrim(p_lead->>'lead_date'),32),''),((now() at time zone 'Asia/Kolkata')::date)::text),
    coalesce(nullif(left(btrim(p_lead->>'follow_up_date'),32),''),'-'),
    'Manual',p_request_id,left('Manual entry — ' || patient_name,240),now(),owner_name,lead_status)
  returning * into lead_row;
  insert into public.lead_activities(lead_id,user_id,action_type,description)
    values(lead_row.id,actor,'note','Added as a separate patient after confirming a shared contact number.');
  return to_jsonb(lead_row);
end;
$$;
revoke all on function public.crm_create_manual_shared_phone_lead(uuid,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.crm_create_manual_shared_phone_lead(uuid,text,text,jsonb) to authenticated;
