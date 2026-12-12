-- Explicit repeat visits coexist with legacy status-linked visits; never
-- infer that historical rows detached from the legacy columns are repeats.
alter table public.crm_appointments
  add column additional_visit boolean not null default false,
  add constraint crm_additional_visit_is_independent check (not additional_visit or legacy_column is null);

-- The same team members who book first visits on Leads can book a repeat
-- for their own lead. This does not grant ordinary appointment inserts.
create policy crm_appointment_insert_assigned_repeat on public.crm_appointments
for insert to authenticated with check (
  (select public.current_user_role())::text = 'employee'
  and additional_visit and legacy_column is null and status = 'booked'
  and kind in ('opdBooked', 'ipdDone') and isfinite(starts_on) and notes = ''
  and assigned_profile_id = (select auth.uid()) and created_by = (select auth.uid())
  and performed_by is null
  and exists (
    select 1 from public.leads l
    join public.profiles p on p.id = (select auth.uid())
    where l.id = lead_id and lower(btrim(l.assigned_to)) = lower(btrim(p.name))
  )
);

create or replace function public.crm_save_additional_appointment(p jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  patient uuid;
  owner_id uuid;
  actor_role text := coalesce(public.current_user_role()::text, '');
  visit uuid := nullif(p->>'appointmentId', '')::uuid;
  visit_kind text := p->>'kind';
  visit_date date := (p->>'date')::date;
  visit_status text := p->>'appointmentStatus';
  visit_time time := nullif(p->>'time', '')::time;
  visit_notes text := coalesce(p->>'appointmentNotes', '');
begin
  if auth.uid() is null or actor_role not in ('admin','manager','employee') then
    raise exception 'Sign in before saving an appointment';
  end if;
  if actor_role = 'employee' and (visit is not null or visit_status is distinct from 'booked' or visit_notes <> '') then
    raise exception 'Agents can only book new visits for their assigned leads';
  end if;
  if visit_kind is null or visit_kind not in ('opdBooked','opdDone','ipdDone') or visit_date is null or not isfinite(visit_date) then
    raise exception 'Choose a valid appointment type and date';
  end if;
  if visit_status is null or visit_status not in ('booked','confirmed','arrived','completed','cancelled','no_show') then
    raise exception 'Choose a valid appointment status';
  end if;
  if visit_kind = 'opdDone' then visit_kind := 'opdBooked'; end if;
  if char_length(visit_notes) > 5000 then raise exception 'Appointment notes are too long'; end if;

  select l.id, (select pr.id from public.profiles pr
    where lower(btrim(pr.name)) = lower(btrim(l.assigned_to))
    order by pr.id limit 1)
  into patient, owner_id
  from public.leads l where l.id = (p->>'leadId')::uuid;
  if not found or (actor_role = 'employee' and owner_id is distinct from auth.uid()) then
    raise exception 'Patient unavailable';
  end if;
  if visit is null then
    perform 1 from public.leads l where l.id=patient for share;
    -- Read owner again while a concurrent lead transfer is blocked.
    select pr.id into owner_id from public.leads l join public.profiles pr
      on lower(btrim(pr.name)) = lower(btrim(l.assigned_to))
      where l.id=patient order by pr.id limit 1;
    if actor_role = 'employee' and owner_id is distinct from auth.uid() then raise exception 'Patient unavailable'; end if;
    -- A retry of the same form submission must not add a second visit.
    visit := coalesce(nullif(p->>'requestId', '')::uuid, gen_random_uuid());
    insert into public.crm_appointments (id, lead_id, kind, status, starts_on, starts_at, notes, additional_visit, assigned_profile_id, created_by)
    values (visit, patient, visit_kind, visit_status, visit_date, visit_time, visit_notes, true, owner_id, auth.uid())
    on conflict (id) do nothing;
    if not found and not exists (
      select 1 from public.crm_appointments a
      where a.id=visit and a.lead_id=patient and a.additional_visit and a.created_by=auth.uid()
        and (a.kind,a.status,a.starts_on,a.starts_at,a.notes) is not distinct from
            (visit_kind,visit_status,visit_date,visit_time,visit_notes)
    ) then
      raise exception 'This visit could not be saved again. Refresh and check the calendar';
    end if;
  else
    update public.crm_appointments
    set kind=visit_kind, status=visit_status, starts_on=visit_date, starts_at=visit_time, notes=visit_notes
    where id=visit and lead_id=patient and additional_visit
      and updated_at=(p->>'expectedAppointmentUpdatedAt')::timestamptz;
    if not found then raise exception 'Additional appointment changed or is unavailable. Reopen before saving'; end if;
  end if;
  return jsonb_build_object('id',patient,'appointmentId',visit);
end;
$$;
revoke all on function public.crm_save_additional_appointment(jsonb) from public, anon;
grant execute on function public.crm_save_additional_appointment(jsonb) to authenticated;

CREATE OR REPLACE FUNCTION crm_private.appointment_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if tg_op='UPDATE' then
  if old.additional_visit is distinct from new.additional_visit then
   raise exception 'Cannot change the appointment record type';
  end if;
  if auth.uid() is not null and coalesce(public.current_user_role()::text,'')<>'admin' and pg_trigger_depth()=1 and
   (to_jsonb(new)-'status') is distinct from (to_jsonb(old)-'status') and not (
    old.additional_visit and coalesce(public.current_user_role()::text,'') = 'manager' and
    (to_jsonb(new)-array['kind','status','starts_on','starts_at','notes']) =
    (to_jsonb(old)-array['kind','status','starts_on','starts_at','notes'])
   ) then raise exception 'Only admins can change appointment details'; end if;
  new.updated_at:=clock_timestamp();
 end if;
 if new.status='completed' and new.starts_on>(now() at time zone 'Asia/Kolkata')::date then raise exception 'A future appointment cannot be completed';end if;
 if new.status='completed' and (tg_op='INSERT' or old.status is distinct from 'completed') then new.performed_by:=auth.uid(); end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.crm_change_appointment_status(p_id uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  appointment public.crm_appointments;
  clinic_today date := (now() at time zone 'Asia/Kolkata')::date;
  callback_day date;
  previous_lead_status text;
  next_lead_status text;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_status not in ('booked', 'confirmed', 'arrived', 'completed', 'cancelled', 'no_show') then
    raise exception 'Invalid appointment status';
  end if;

  select * into appointment
  from public.crm_appointments
  where id = p_id
  for update;
  if not found then raise exception 'Appointment unavailable'; end if;
  if p_status = 'completed' and appointment.starts_on > clinic_today then
    raise exception 'A future appointment cannot be completed';
  end if;

  update public.crm_appointments set status = p_status where id = p_id;
  -- An additional visit has its own history and never advances the lead.
  if appointment.additional_visit then return; end if;
  if p_status = 'completed' then
    select l.status into previous_lead_status
    from public.leads l
    where l.id = appointment.lead_id
    for update;
    if not found then raise exception 'Lead unavailable'; end if;

    next_lead_status := case appointment.kind when 'ipdDone' then 'IPD Done' else 'OPD Done' end;
    update public.leads
    set status = next_lead_status,
        opd_done_date = case when appointment.kind in ('opdBooked', 'opdDone') then appointment.starts_on::text else opd_done_date end,
        ipd_done_date = case when appointment.kind = 'ipdDone' then appointment.starts_on::text else ipd_done_date end
    where id = appointment.lead_id;

    if previous_lead_status is distinct from next_lead_status then
      insert into public.lead_activities (lead_id, user_id, action_type, description)
      values (appointment.lead_id, auth.uid(), 'Status changed', coalesce(previous_lead_status, '—') || ' → ' || next_lead_status);
    end if;
  elsif p_status = 'no_show' and appointment.status is distinct from 'no_show' then
    update public.leads
    set follow_up_date = case when follow_up_day is null or follow_up_day <= clinic_today then (clinic_today + 1)::text else follow_up_date end,
        follow_up_at = case when follow_up_day is null or follow_up_day <= clinic_today then null else follow_up_at end
    where id = appointment.lead_id
    returning follow_up_day into callback_day;
    insert into public.lead_activities (lead_id, user_id, action_type, description)
    values (appointment.lead_id, auth.uid(), 'follow_up', 'Appointment marked no-show. Callback follow-up scheduled for ' || coalesce(callback_day::text, (clinic_today + 1)::text) || '.');
  end if;
end;
$function$;

-- The lead status/date editor must leave explicit repeat visits untouched.
CREATE OR REPLACE FUNCTION crm_private.sync_legacy_appointment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare col text;d date;k text;s text; begin
 foreach col in array array['opd_booked_date','opd_done_date','ipd_done_date'] loop
 d:=public.crm_date(to_jsonb(new)->>col);
 if d is null then continue; end if;
 if col='opd_done_date' then
  update public.crm_appointments set status='completed' where lead_id=new.id and not additional_visit and starts_on=d and kind='opdBooked' and status in('booked','confirmed','arrived') and d<=(now() at time zone 'Asia/Kolkata')::date;
  if found or exists(select 1 from public.crm_appointments where lead_id=new.id and not additional_visit and starts_on=d and kind in('opdBooked','opdDone') and status='completed') then continue;end if;
 end if;
 k:=case col when 'opd_booked_date' then 'opdBooked' when 'opd_done_date' then 'opdDone' else 'ipdDone' end;
 s:=case when col<>'opd_booked_date' and lower(coalesce(new.status,''))<>'ipd booked' and d<=(now() at time zone 'Asia/Kolkata')::date then 'completed' else 'booked' end;
 update public.crm_appointments set legacy_column=null where lead_id=new.id and legacy_column=col and starts_on<>d and status in('completed','cancelled','no_show');
 insert into public.crm_appointments(lead_id,kind,status,starts_on,legacy_column,created_by)
 values(new.id,k,s,d,col,auth.uid()) on conflict(lead_id,legacy_column) where legacy_column is not null
 do update set starts_on=excluded.starts_on where crm_appointments.starts_on is distinct from excluded.starts_on;
 end loop;return new;
end $function$;
