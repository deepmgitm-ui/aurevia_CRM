-- Assigned staff can record a completed additional visit, just as they can
-- complete their assigned visit after booking. Other insert/update rights do not change.
alter policy crm_appointment_insert_assigned_repeat on public.crm_appointments
with check (
  (select public.current_user_role())::text = 'employee'
  and additional_visit and legacy_column is null and status in ('booked','completed')
  and kind in ('opdBooked', 'ipdDone') and isfinite(starts_on) and notes = ''
  and assigned_profile_id = (select auth.uid()) and created_by = (select auth.uid())
  and (
    (status = 'booked' and performed_by is null)
    or (status = 'completed' and starts_on <= (now() at time zone 'Asia/Kolkata')::date
      and performed_by = (select auth.uid()))
  )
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
  if actor_role = 'employee' and (visit is not null or (visit_status is null or visit_status not in ('booked','completed')) or visit_notes <> '') then
    raise exception 'Agents can only add booked or completed visits for their assigned leads';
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
