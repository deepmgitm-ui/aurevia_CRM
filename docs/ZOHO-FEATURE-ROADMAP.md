# Aurevia CRM feature roadmap

Scope: Zoho-inspired CRM features for the Aurevia workflow. Do not add telephony, dialers or call recording. Existing call-note history is not changed by this roadmap. This is an implementation checklist, not a claim of feature parity.

Reference: [Zoho CRM edition comparison](https://www.zoho.com/crm/complete-feature-list.html). Features vary by edition; build the capabilities that fit the healthcare workflow, not edition quotas.

| Area | Present in Aurevia code | Next gaps |
| --- | --- | --- |
| Lead work | Lead list, detail drawer, filters, pipeline board, import, duplicate review and assignment history | Named saved views, pinned views, safe bulk updates and field-level audit |
| Ownership | Manual and bulk assignment, campaign rules, round-robin, notifications and team metrics | Capacity- and territory-based assignment, reassignment approvals and escalation rules |
| Daily work | Task queue, follow-up calendar, appointments, team activity and daily reports | Task templates, configurable reminders, approval queues and team workload views |
| Processes | Automation settings, closed-lead review and retention controls | Rule builder, stage requirements, configurable approval chains and automation execution history |
| Reporting | Pipeline charts, filters and current/previous month appointment metrics | Saved reports, forecasting, scheduled internal summaries and drill-downs with matching counts |
| CRM records | Lead and appointment records | Facility/contact directory, related cases and private documents with explicit roles |
| Administration | Roles, database row policies, master data, assignment and activity history | Field permissions, role matrix, audit export, retention tests and access review workflow |
| Integrations | Website and Meta intake | Approved email/calendar or messaging connectors, delivery logs and consent checks; no automatic external sends enabled by default |

Ship in order: assignment alerts and saved views; workflows and approvals; reports and forecasting; related records and approved integrations. Make each batch independently testable and reversible.

Security and performance gates:
- Never weaken server-side role checks or row-level security to speed up a page. Test admin, manager and agent access separately.
- Only the actual recipient should see or hear their assignment alert. Use generic popups with no patient details.
- Keep protected records out of shared caches, browser notification previews and external AI tools by default.
- Preserve pagination and test badge counts against the corresponding filtered lists.
- Do not enable outbound email, push, calendar sharing, document exposure or third-party synchronization without the necessary authorization and scope.
