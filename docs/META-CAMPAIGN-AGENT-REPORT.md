# Meta campaign agent report

Open **Marketing → Campaign agent report** as an admin or manager. When you open the report from a campaign, that campaign is preselected. Change **Campaign**, **Period** (Day, Week or Month) and **Date in period (IST)**, then select **Apply filters**. A week runs Monday–Sunday; a month is the calendar month. The selected date can be any day in that period.

**Received in period** counts saved Meta Ads leads whose original CRM receipt date falls in the period, grouped by their current lead owner. **All-time current leads** counts all currently saved leads for the selected campaign scope under each current owner. **Unassigned** and configured agents with zero leads are included when visible under existing CRM permissions. Reassigned leads count under their new owner. This is not a history of who originally received the lead, and it does not include deleted or archived leads, duplicate reviews, website-form leads or other sources.

**Download report CSV** regenerates these aggregate counts for the same filters. It includes campaign, date range and agent counts, not individual lead contact details or medical data. Download access uses the same role and row permissions as Marketing. The report does not change any campaign routing and requires no database migration.

Regression check: run node scripts/verify-meta-agent-report.mts with Node 24.
