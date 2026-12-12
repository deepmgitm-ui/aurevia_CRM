# Connect Meta Lead Ads

The CRM already receives lead-form webhooks at `/api/meta-webhook`, retrieves
the submitted form fields from the Graph API, maps custom questions, and saves
the lead with source `Meta Ads`. It records the Meta lead ID so Meta retries do
not create another CRM lead. It verifies Meta's request signature before
accepting patient data.

## Values to configure

Add these values as server-only environment variables in the Render
`aurevia-crm` service's Environment settings, then redeploy:

- `META_APP_ID`: the app ID from Meta App Dashboard → App settings → Basic.
- `META_APP_SECRET`: from Meta App Dashboard → App settings → Basic.
- `META_REDIRECT_URI`: `https://aurevia-crm.onrender.com/api/meta/callback`. Add this exact
  URL to Facebook Login → Valid OAuth Redirect URIs in the Meta app.
- `META_TOKEN_ENCRYPTION_KEY`: a random 32-byte key, encoded as 64 hex characters.
- `META_VERIFY_TOKEN`: a long random value you create and also enter in Meta.
- `META_ACCESS_TOKEN`: optional fallback Page access token for webhook delivery; OAuth
  stores connected Page tokens in the CRM.
- `SUPABASE_SERVICE_ROLE_KEY`: the existing server-side key used to save leads.
- `NEXT_PUBLIC_SUPABASE_URL`: the existing project URL.
- `META_GRAPH_API_VERSION`: currently `v26.0` unless the app has been tested
  against a different supported version.

Never paste these secrets into CRM chat or commit them to Git. Keep the token
and app secret out of browser-exposed variables.

## Meta Developer Dashboard

1. In Meta for Developers, create/select the business app, enable Facebook Login,
   and add the required Marketing API and Lead Ads permissions (`ads_read`,
   `ads_management`, `leads_retrieval`, `pages_show_list`,
   `pages_read_engagement`, `pages_manage_metadata`). Meta may require App Review
   or Advanced Access for people outside the app's roles.
2. Add `https://aurevia-crm.onrender.com/api/meta/callback` under Facebook Login →
   Valid OAuth Redirect URIs. This OAuth URL is different from the webhook URL.
3. Under Webhooks, select the Page object and subscribe to `leadgen`; set the
   callback URL to `https://aurevia-crm.onrender.com/api/meta-webhook` and the
   verify token to the exact Render `META_VERIFY_TOKEN`. Choose Verify and Save.
4. In the Page's Lead Ads settings, connect the app and grant the Facebook user
   access to the Page and lead forms.
5. In CRM Marketing, select Connect Facebook Ads and finish Facebook Login. The
   CRM then loads active campaigns and registers the Page leadgen webhook.
5. In Meta's Lead Ads Testing tool, submit a test lead. Confirm it appears in
   the CRM with source `Meta Ads`, the expected patient fields and campaign
   label. Submit/retry the same test lead and confirm only one record exists.

Meta may require business verification, app review and approved permissions
before a real clinic Page can authorize lead retrieval. Those approvals happen
in Meta and cannot be completed from this repository.

## Public webhook availability

Meta needs a public callback URL that does not require CRM sign-in. The current
Render service URL is `https://aurevia-crm.onrender.com`; use
`https://aurevia-crm.onrender.com/api/meta-webhook` unless the service's public
domain changes. Render Free can spin down after 15 minutes without inbound
traffic and take about a minute to wake, so the first webhook after idle may be
delayed. Meta retries and the stored `leadgen_id` make repeated deliveries
idempotent. See [Render's Free instance limits](https://render.com/docs/free).

## Troubleshooting

- Webhook verification fails: check the exact callback URL and verify token,
  then redeploy after setting Render variables.
- Delivery returns a signature error or 503: confirm `META_APP_SECRET` matches
  the selected Meta app and is present in the active deployment environment.
- Graph API lookup fails: refresh the Page token and verify lead retrieval
  permissions and Page access in Meta Business settings.
- Delivery succeeds but the lead is absent: inspect Render service logs by
  request ID and verify `SUPABASE_SERVICE_ROLE_KEY` and the Supabase URL.

## Aurevia 3: one-time server connection

For the Aurevia-owned Facebook Page (`974618082408917`) and ad account
(`1180710271576033`), prefer the dedicated Meta system user rather than personal
OAuth. Assign only this app, this Page, and this ad account to the system user;
grant only the token permissions required to read campaigns and receive leads.
Store `META_SYSTEM_USER_ACCESS_TOKEN` and `META_APP_SECRET` on Render as secrets.
Use Meta's Never expiration option only if available and appropriate; a revoked
token or removed asset permission still stops the sync. An explicit
`META_VERIFY_TOKEN` can be used; otherwise this mode derives a private verify
token from the App Secret. Never paste these values into chat or Git.

1. After deploying the CRM, sign in as a CRM admin on Render and open
   **Marketing → Meta Campaigns**. The campaign list uses the one configured ad
   account and displays currently active campaigns first. A campaign opens its
   ads/ad sets and the leads stored with its exact campaign ID.
2. Click **Connect Aurevia Page** once. It checks Page and campaign access and
   registers the production `leadgen` webhook if needed. It will not overwrite
   a different existing Page callback. If Meta denies access, check system user
   roles, Page permissions, token scopes, and app approval in Meta.
3. Send a synthetic test submission using Meta's Lead Ads Testing tool and check
   **Marketing → All Meta leads**. Tests without a real ad ID can appear in
   **Unmatched**. Verify campaign association with an approved campaign-linked
   test and verify replay does not add another CRM lead.
4. No further setup per new campaign or Instant Form on these assets. This
   webhook handles new submissions; it does not automatically import historical
   leads that were never saved in the CRM.

Only the primary Render host needs the Meta secrets. Other hosts can still
show saved Meta leads under the same CRM authorization rules. The website form
intake stays separate and unchanged. Do not copy patient data back into Meta.

## Assign agents to a campaign

In the live CRM, open **Marketing → Meta Campaigns**, then select a campaign.
Under **Campaign assignment**, select one or more eligible employees and click
**Save assignment**. One employee receives every matching new lead; with multiple
employees, each lead goes to one employee in rotation. Saved agents also appear
on the campaign cards. Only admins can change routes from this screen.

**Pause auto-assignment** stops automatic routing for new leads without removing
the agent list. Use **Clear assignment → Confirm clear** to remove the saved
agents and leave future matching leads unassigned until a new rule is saved.
Saving, pausing, resuming and clearing do not move existing leads. A lead
with no matching active route remains unassigned. Meta's generic test lead may
have no campaign ID and therefore does not verify campaign routing.
