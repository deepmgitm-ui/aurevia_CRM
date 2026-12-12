-- Normal imports and lead intake retain the global duplicate-phone guard.
-- Only the scoped manual/recovery functions can issue a transaction-bound receipt.
create table crm_private.shared_phone_add_receipts (
  request_id uuid primary key, lead_id uuid not null unique, actor_id uuid not null,
  transaction_id xid8 not null, peer_ids uuid[] not null,
  salt uuid not null default gen_random_uuid(), phone_digest bytea not null,
  created_at timestamptz not null default now()
);
create index crm_shared_phone_peer_ids on crm_private.shared_phone_add_receipts using gin(peer_ids);
create table crm_private.shared_phone_delete_fingerprints (
  lead_id uuid primary key, salt uuid not null, row_digest bytea not null
);
create table crm_private.shared_phone_restore_receipts (
  id uuid primary key default gen_random_uuid(), backup_id uuid not null,
  lead_id uuid not null, actor_id uuid not null, transaction_id xid8 not null,
  created_at timestamptz not null default now()
);
create index crm_shared_phone_restore_lookup on crm_private.shared_phone_restore_receipts(lead_id, transaction_id);
alter table crm_private.shared_phone_add_receipts enable row level security;
alter table crm_private.shared_phone_delete_fingerprints enable row level security;
alter table crm_private.shared_phone_restore_receipts enable row level security;
revoke all on crm_private.shared_phone_add_receipts, crm_private.shared_phone_delete_fingerprints,
  crm_private.shared_phone_restore_receipts from public, anon, authenticated, service_role;

create or replace function crm_private.guard_phone()
returns trigger language plpgsql security definer set search_path = '' as $$
declare ph text := right(regexp_replace(coalesce(new.phone, ''), '\D', '', 'g'), 10);
begin
  if length(ph) = 10 and (tg_op = 'INSERT'
    or ph is distinct from right(regexp_replace(coalesce(old.phone, ''), '\D', '', 'g'), 10)) then
    perform pg_advisory_xact_lock(hashtextextended(ph, 0));
    if tg_op = 'INSERT' and (
      (new.source = 'Manual' and exists (
        select 1 from crm_private.shared_phone_add_receipts r
        where r.lead_id = new.id and r.request_id = new.source_batch_id
          and r.actor_id = (select auth.uid()) and r.transaction_id = pg_current_xact_id_if_assigned()
      )) or exists (
        select 1 from crm_private.shared_phone_restore_receipts r
        where r.lead_id = new.id and r.actor_id = (select auth.uid())
          and r.transaction_id = pg_current_xact_id_if_assigned()
      )
    ) then return new; end if;
    if exists (select 1 from public.leads l
      where length(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g')) >= 10
        and right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) = ph and l.id <> new.id) then
      raise exception using errcode = '23505', message = 'Phone already exists.';
    end if;
  end if;
  return new;
end;
$$;

create function public.crm_create_manual_shared_phone_lead(p_request_id uuid, p_confirmed_phone text, p_confirmed_name text, p_lead jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  ph text := right(regexp_replace(coalesce(p_lead->>'phone', ''), '\D', '', 'g'), 10);
  patient_name text := btrim(coalesce(p_lead->>'name', ''));
  name_key text := regexp_replace(lower(patient_name), '[[:space:][:punct:]]+', '', 'g');
  lead_status text := p_lead->>'status';
  lead_row public.leads;
  prior crm_private.shared_phone_add_receipts;
  peer_ids uuid[];
  receipt_salt uuid := gen_random_uuid();
begin
  if actor is null or coalesce((select public.current_user_role())::text, '') not in ('admin', 'manager') then
    raise exception using errcode = '42501', message = 'Only admins and managers can add a different patient on a shared number.';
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
  select * into prior from crm_private.shared_phone_add_receipts where request_id = p_request_id;
  if found then
    if prior.actor_id <> actor then raise exception using errcode = '42501', message = 'Start a new shared-number confirmation.'; end if;
    select * into lead_row from public.leads where id = prior.lead_id;
    if not found or lead_row.name <> patient_name or right(regexp_replace(coalesce(lead_row.phone, ''), '\D', '', 'g'), 10) <> ph then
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
    'Manual',p_request_id,left('Manual entry — ' || patient_name,240),now(),'-',lead_status)
  returning * into lead_row;
  insert into public.lead_activities(lead_id,user_id,action_type,description)
    values(lead_row.id,actor,'note','Added as a separate patient after confirming a shared contact number.');
  return to_jsonb(lead_row);
end;
$$;
revoke all on function public.crm_create_manual_shared_phone_lead(uuid,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.crm_create_manual_shared_phone_lead(uuid,text,text,jsonb) to authenticated;

create function crm_private.guard_shared_phone_merge()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from crm_private.shared_phone_add_receipts r
    where r.lead_id in (new.target_id,(new.source_snapshot->>'id')::uuid)) then
    raise exception using errcode='22023', message='These leads include a confirmed shared contact. Review them as separate patients.';
  end if;
  return new;
end;
$$;
revoke all on function crm_private.guard_shared_phone_merge() from public, anon, authenticated, service_role;
create trigger crm_guard_shared_phone_merge before insert on public.crm_merge_history
  for each row execute function crm_private.guard_shared_phone_merge();

-- Protect ordinary Duplicate Reviews from replacing the wrong patient's data;
-- keep the regular intake and capture/review flow otherwise unchanged.
create or replace function public.crm_choose_duplicate_review_candidate(
  p_review_id uuid,
  p_candidate_index integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := auth.uid();
  candidate jsonb;
  queue_row public.crm_duplicate_review_queue%rowtype;
begin
  if actor_id is null or coalesce((select public.current_user_role())::text, '') not in ('admin', 'manager') then
    raise exception 'Admin or manager access required';
  end if;
  select * into queue_row from public.crm_duplicate_review_queue
  where id = p_review_id and resolved_at is null for update;
  if not found then raise exception 'This duplicate group is no longer pending'; end if;

  if p_candidate_index is not null then
    perform pg_advisory_xact_lock(hashtextextended(queue_row.phone_identity,0));
    if not exists(select 1 from public.leads l where l.id=queue_row.lead_id
      and right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10)=queue_row.phone_identity)
      or (select count(*) from public.leads l where length(regexp_replace(coalesce(l.phone,''),'\D','','g'))>=10
      and right(regexp_replace(coalesce(l.phone,''),'\D','','g'),10)=queue_row.phone_identity)>1 then
      raise exception 'This number is shared by separate patients or the review is stale. Open the correct lead instead of replacing it.';
    end if;
    if p_candidate_index < 0 or p_candidate_index >= jsonb_array_length(queue_row.incoming_candidates) then
      raise exception 'That incoming lead option is no longer available';
    end if;
    candidate := queue_row.incoming_candidates->p_candidate_index;
    if right(regexp_replace(coalesce(candidate->>'phone', ''), '\D', '', 'g'), 10) <> queue_row.phone_identity then
      raise exception 'The selected lead does not match this duplicate phone';
    end if;
    update public.leads set
      name = coalesce(nullif(candidate->>'name', ''), name),
      phone = coalesce(nullif(candidate->>'phone', ''), phone),
      email = coalesce(nullif(candidate->>'email', ''), email),
      gender = coalesce(nullif(candidate->>'gender', ''), gender),
      city = coalesce(nullif(candidate->>'city', ''), city),
      disease = coalesce(nullif(candidate->>'disease', ''), disease),
      insurance_status = coalesce(nullif(candidate->>'insurance_status', ''), insurance_status),
      remarks = coalesce(nullif(candidate->>'remarks', ''), remarks),
      lead_date = coalesce(nullif(candidate->>'lead_date', ''), lead_date),
      follow_up_date = coalesce(nullif(candidate->>'follow_up_date', ''), follow_up_date),
      source = coalesce(nullif(candidate->>'source', ''), source),
      status = coalesce(nullif(candidate->>'status', ''), status),
      imported_status = coalesce(nullif(candidate->>'imported_status', ''), imported_status)
    where id = queue_row.lead_id;
  end if;

  update public.crm_duplicate_review_queue
  set resolved_at = now(), resolved_by = actor_id, resolution = 'kept', incoming_candidates = '[]'::jsonb
  where id = p_review_id;
  return jsonb_build_object('kept', case when p_candidate_index is null then 'existing' else 'incoming' end);
end;
$function$;
revoke all on function public.crm_choose_duplicate_review_candidate(uuid, integer) from public, anon;
grant execute on function public.crm_choose_duplicate_review_candidate(uuid, integer) to authenticated;


-- Allow ordinary editing of an unchanged shared number in the legacy Calendar
-- editor while preserving the installed function version and role checks.
do $calendar$
declare
  definition text := pg_get_functiondef('public.crm_save_calendar_entry(jsonb)'::regprocedure);
  old_part text := 'if normalized_phone <> ''-'' and exists(select 1 from public.leads where';
  new_part text := $part$if normalized_phone <> '-'
    and normalized_phone is distinct from right(regexp_replace(coalesce(lead_row.phone,''),'\D','','g'),10)
    and exists(select 1 from public.leads where$part$;
begin
  if length(definition)-length(replace(definition,old_part,'')) <> length(old_part) then
    raise exception 'Calendar phone check changed; review the shared-contact migration before applying it.';
  end if;
  execute replace(definition,old_part,new_part);
end;
$calendar$;

-- Fingerprint a real deleted row but do not keep a second copy of any contact
-- information. Both the original peer and the manually added lead qualify.
create function crm_private.record_shared_phone_deletion()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  ph text := right(regexp_replace(coalesce(old.phone,''),'\D','','g'),10);
  row_salt uuid := gen_random_uuid();
  deleted_row jsonb := to_jsonb(old);
  latest_backup jsonb;
begin
  if length(ph)=10 and exists(select 1 from crm_private.shared_phone_add_receipts r
    where (r.lead_id=old.id or r.peer_ids @> array[old.id])
      and r.phone_digest=sha256(convert_to(ph || ':' || r.salt::text,'UTF8'))) then
    -- Manual capture and DELETE are separate requests. Do not destroy a newer
    -- row version if the saved recovery snapshot became stale in between.
    select b.lead_rows into latest_backup from public.lead_deletion_backups b
      where b.lead_rows @> jsonb_build_array(jsonb_build_object('id',old.id::text))
        or b.activity_rows @> jsonb_build_array(jsonb_build_object('lead_id',old.id::text))
      order by b.created_at desc,b.id desc limit 1 for share;
    if not found or not exists(select 1 from jsonb_array_elements(latest_backup) as s(value)
      where s.value->>'id'=old.id::text and s.value=deleted_row) then
      raise exception using errcode='22023',
        message='Delete blocked: this shared-number lead does not have a current backup. Refresh and try again.';
    end if;
    insert into crm_private.shared_phone_delete_fingerprints(lead_id,salt,row_digest)
      values(old.id,row_salt,sha256(convert_to(deleted_row::text || ':' || row_salt::text,'UTF8')))
      on conflict (lead_id) do update set salt=excluded.salt,row_digest=excluded.row_digest;
  end if;
  return old;
end;
$$;
revoke all on function crm_private.record_shared_phone_deletion() from public, anon, authenticated, service_role;
create trigger crm_record_shared_phone_deletion before delete on public.leads
  for each row execute function crm_private.record_shared_phone_deletion();

create function public.crm_restore_verified_shared_phone_rows(p_backup_id uuid,p_lead_ids uuid[])
returns table(lead_id uuid, inserted boolean)
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  backup jsonb;
  r record;
  columns text;
  new_id uuid;
begin
  if actor is null or coalesce((select public.current_user_role())::text,'') <> 'admin' then
    raise exception using errcode='42501',message='Only admins can recover previously confirmed shared contacts.';
  end if;
  if p_backup_id is null or coalesce(cardinality(p_lead_ids),0) not between 1 and 200 then
    raise exception using errcode='22023',message='Choose a valid set of saved leads.';
  end if;
  select b.lead_rows into backup from public.lead_deletion_backups b where b.id=p_backup_id for share;
  if not found or jsonb_typeof(backup) is distinct from 'array' then
    raise exception using errcode='22023',message='This lead backup is no longer available.';
  end if;
  for r in select f.lead_id as id,s.value as payload,
      right(regexp_replace(coalesce(s.value->>'phone',''),'\D','','g'),10) as ph
    from crm_private.shared_phone_delete_fingerprints f
    join jsonb_array_elements(backup) as s(value) on s.value->>'id'=f.lead_id::text
    where f.lead_id=any(p_lead_ids)
      and f.row_digest=sha256(convert_to(s.value::text || ':' || f.salt::text,'UTF8'))
    order by 3,1
  loop
    if length(r.ph)<>10 then continue; end if;
    perform pg_advisory_xact_lock(hashtextextended(r.ph,0));
    if exists(select 1 from public.leads l where l.id=r.id) then
      return query select r.id,false;
      continue;
    end if;
    select string_agg(format('%I',a.attname),', ' order by a.attnum) into columns
    from pg_attribute a where a.attrelid='public.leads'::regclass and a.attnum>0 and not a.attisdropped
      and a.attgenerated='' and r.payload ? a.attname::text;
    insert into crm_private.shared_phone_restore_receipts(backup_id,lead_id,actor_id,transaction_id)
      values(p_backup_id,r.id,actor,pg_current_xact_id());
    execute format('insert into public.leads (%1$s) overriding system value select %1$s from jsonb_populate_record(null::public.leads,$1) on conflict (id) do nothing returning id',columns)
      into new_id using r.payload;
    return query select r.id,new_id is not null;
  end loop;
end;
$$;
revoke all on function public.crm_restore_verified_shared_phone_rows(uuid,uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.crm_restore_verified_shared_phone_rows(uuid,uuid[]) to authenticated;
