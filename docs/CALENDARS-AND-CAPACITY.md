# Calendars and capacity

- Language Issue is the selectable status; old Language values remain in its
  status card and filter without rewriting leads.
- Employees can open the appointments calendar. The appointment query and RLS
  both restrict them to leads assigned to their profile. Calendar editing is
  still limited by the existing admin permissions.
- The Follow-up Calendar lists scheduled follow-up dates only for the signed-in
  user's assigned leads. Date changes invalidate the calendar route.
- Lead detail appointment dates use the same status-to-column map and save
  action as the Leads table. Follow-Up rows expose the existing follow-up date.
- Admin Settings measures database relations and all current project storage
  object sizes through `crm_capacity_breakdown`, with admin-only authorization.
  Its 6-person / 100-leads-per-day estimate is an illustration using 1–3 times
  the current lead, activity and assignment footprint per lead. Other tables,
  backups, file storage, organization-wide storage, traffic and quotas can
  shorten it; the Supabase usage dashboard is authoritative for plan usage.
- Migration `20261030124221_capacity_breakdown_and_storage.sql` adds an
  aggregate function and does not modify existing lead rows.

## Multiple OPD and IPD visits

After saving the first date on **Leads**, choose **Add another OPD/IPD date**
and **Save date**. In **Calendar**, open a dated visit and choose **Add another visit**, or use
**Add appointment → Existing patient / lead → Add as another appointment**.
Choose OPD or IPD and the date. Additional visits are separate, with their own
date, time, status, notes and event history. Editing or completing an additional
visit does not alter the primary appointment or the lead's pipeline status.
Admins and managers add and edit visits. On Leads, agents can book repeat
visits only for leads assigned to them, and update the status of their own
visits. They cannot edit another agent’s appointments.

The selected day and calendar date-filter summary show both appointment volume
and unique patients, identified by lead ID. Two OPDs on different dates count
as two appointments but one patient when both dates are in the selection. A
patient can count in both OPD and IPD but only once in the overall total.
Cancelled, no-show, and date-needed entries are excluded from these totals.
Daily work metrics retain their existing distinct-lead definitions.

Apply migration `20261212093500_add_repeat_appointments.sql` before deploying the
web changes. It adds the marker and database logic without rewriting existing
visit rows as repeat visits. The calendar still shows only the current status-linked legacy appointment for
a lead; earlier detached legacy rows are not reclassified. Explicit additional
visits stay visible even if the lead moves between OPD and IPD. This change does not alter the existing lead-retention or
manual deletion-recovery scope.

On **Leads → Add another date**, choose **OPD Booked**, **OPD Done**,
**IPD Booked**, or **IPD Done**. Done dates must be today or earlier in IST.
An agent can record a booked or completed additional visit only for their
assigned lead. The primary date, lead status and ownership remain unchanged.
Apply `20261212095300_allow_assigned_employee_repeat_completed_visits.sql`
before deploying this four-choice Leads editor.
