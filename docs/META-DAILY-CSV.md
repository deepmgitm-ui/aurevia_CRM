# Daily Meta leads CSV

1. Sign in as a CRM admin or manager and open **Marketing**.
2. Leave **All Meta leads** selected, or open a specific campaign or **Unmatched** to export only that selection.
3. Pick the India **Received date** (defaults to today) and click **Download CSV**.

The download contains saved CRM leads with the exact **Meta Ads** source received on that date in India time, including leads on other pages. It does not pull missing entries from Meta or include submissions still awaiting duplicate review. Status and assignment are taken from the CRM when the file is downloaded, not from the selected date's historical snapshot. Downloading the same day again gives the latest status. An empty day returns the column headings only.

The file includes lead number, name, phone, campaign, assignment, current CRM status and India received time. It excludes medical details and notes. Access is limited by the same login role and lead visibility as Marketing. No server-side copy is kept and nothing is sent elsewhere; store downloaded files securely.

Regression check: run node scripts/verify-meta-daily-csv.mts with Node 24.
