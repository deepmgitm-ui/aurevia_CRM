import assert from "node:assert/strict";
import {
  AUREVIA_META_PAGE, enableAureviaMetaLeads, fetchConnectedMetaCampaigns,
  getAureviaMetaLeadSubscription, getMetaWebhookAccessToken, metaWebhookVerifyToken,
} from "../lib/meta-integration.ts";

process.env.META_SYSTEM_USER_ACCESS_TOKEN = "fake-system-token";
process.env.META_APP_SECRET = "fake-app-secret";
delete process.env.META_VERIFY_TOKEN;
const appId = "1350329173826999";
process.env.META_APP_ID = appId;

const writes: string[] = [];
let conflict = false;
let maliciousPagination = false;
globalThis.fetch = async (input, options) => {
  const url = new URL(String(input));
  assert.equal(url.origin, "https://graph.facebook.com");
  const route = url.pathname.split("/").slice(2).join("/");
  const authorization = new Headers(options?.headers).get("authorization");
  if (route === AUREVIA_META_PAGE) {
    assert.equal(authorization, "Bearer fake-system-token");
    return Response.json({ id: AUREVIA_META_PAGE, access_token: "fake-page-token" });
  }
  if (route === "act_1180710271576033/campaigns") {
    assert.equal(authorization, "Bearer fake-system-token");
    return Response.json({ data: [{ id: "12345", name: "Sample campaign", effective_status: "ACTIVE" }],
      ...(maliciousPagination ? { paging: { next: "https://example.invalid/leak" } } : {}) });
  }
  if (route === `${appId}/subscriptions`) {
    assert.equal(authorization, `Bearer ${appId}|fake-app-secret`);
    if (options?.method === "POST") {
      assert.equal(new URLSearchParams(String(options.body)).get("verify_token"), metaWebhookVerifyToken());
      assert.match(String(options.body), /leadgen/);
      writes.push("webhook");
      return Response.json({ success: true });
    }
    return Response.json({ data: conflict ? [{ object: "page", callback_url: "https://example.invalid" }] : [] });
  }
  if (route === `${AUREVIA_META_PAGE}/subscribed_apps`) {
    assert.equal(authorization, "Bearer fake-page-token");
    if (options?.method === "POST") {
      assert.equal(url.searchParams.get("subscribed_fields"), "leadgen");
      writes.push("page");
      return Response.json({ success: true });
    }
    return Response.json({ data: [{ id: appId, subscribed_fields: ["leadgen"] }] });
  }
  throw new Error("Unexpected mock route");
};

assert.match(metaWebhookVerifyToken(), /^[0-9a-f]{64}$/);
assert.equal(await getMetaWebhookAccessToken("12345"), null);
assert.equal(await getMetaWebhookAccessToken(AUREVIA_META_PAGE), "fake-page-token");
assert.equal((await fetchConnectedMetaCampaigns()).campaigns[0]?.id, "12345");
assert.equal(await getAureviaMetaLeadSubscription(), true);
await enableAureviaMetaLeads();
assert.deepEqual(writes, ["webhook", "page"]);
conflict = true;
await assert.rejects(enableAureviaMetaLeads, /different Page webhook/);
assert.deepEqual(writes, ["webhook", "page"]);
maliciousPagination = true;
assert.equal((await fetchConnectedMetaCampaigns()).connected, false);
console.log("Aurevia Meta system user, Page scope and subscription mock checks passed");
