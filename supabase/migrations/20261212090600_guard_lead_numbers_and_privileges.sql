-- Client operations need row-based DML, not table-wide maintenance or direct
-- sequence access. Normal identity inserts use the table's identity default;
-- deletion recovery can still insert a previously recorded permanent number.
revoke truncate, references, trigger, maintain
  on table public.leads from public, anon, authenticated;
revoke all privileges
  on sequence public.leads_lead_sequence_id_seq from public, anon, authenticated;

create or replace function crm_private.guard_lead_sequence_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.lead_sequence_id is distinct from old.lead_sequence_id then
    raise exception 'Lead ID is permanent and cannot be changed.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function crm_private.guard_lead_sequence_id() from public, anon, authenticated;

drop trigger if exists crm_guard_lead_sequence_id on public.leads;
create trigger crm_guard_lead_sequence_id
  before update of lead_sequence_id on public.leads
  for each row execute function crm_private.guard_lead_sequence_id();
