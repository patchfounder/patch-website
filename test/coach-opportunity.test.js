import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRecruitmentApp, createRecruitmentRuntime } from "../server/app.js";
import { createSignedCookieCodec } from "../server/recruitment-access.js";
import { COACH_LINKEDIN_PAGE_URL, coachOpportunityDestination } from "../server/coach-opportunity.js";

// Synthetic URL IDs only; these tests never contact LinkedIn or production.
const jobA = "https://www.linkedin.com/jobs/view/1234567890/";
const jobB = "https://www.linkedin.com/jobs/view/2345678901";
const invalid = [
  undefined, null, "", " \t ", "not a URL", "https://", "//www.linkedin.com/jobs/view/123/",
  "http://www.linkedin.com/jobs/view/123/", "javascript:alert(1)",
  "https://example.test/jobs/view/123/", "https://www.linkedin.com.evil.test/jobs/view/123/",
  "https://linkedin.com/jobs/view/123/", "https://evil-linkedin.com/jobs/view/123/",
  "https://www.linkedin.com@evil.test/jobs/view/123/", "https://user@www.linkedin.com/jobs/view/123/",
  "https://user:secret@www.linkedin.com/jobs/view/123/", "https://@www.linkedin.com/jobs/view/123/",
  "https://www.linkedin.com:8443/jobs/view/123/", "https://www.linkedin.com:443/jobs/view/123/",
  "https://www.linkedin.com/in/someone/", "https://www.linkedin.com/jobs/",
  "https://www.linkedin.com/jobs/view/", "https://www.linkedin.com/jobs/view/not-a-number/",
  "https://www.linkedin.com/jobs/view/123/more", "https://www.linkedin.com/jobs/view/123/?next=https://evil.test",
  "https://www.linkedin.com/jobs/view/123/#fragment", "https://www.linkedin.com/jobs/view/%31%32%33/",
  "https://www.linkedin.com/other/../jobs/view/123/", "https://www.linkedin.com\\jobs\\view\\123",
  "https://www.linked\nin.com/jobs/view/123/", {}, 123,
];

test("only canonical HTTPS www.linkedin.com numeric job-detail URLs are accepted", () => {
  assert.equal(coachOpportunityDestination(jobA), jobA);
  assert.equal(coachOpportunityDestination(jobB), jobB);
  assert.equal(coachOpportunityDestination(` ${jobA} `), jobA);
  assert.equal(COACH_LINKEDIN_PAGE_URL, "https://www.linkedin.com/company/patchapp/");
  for (const value of invalid) assert.equal(coachOpportunityDestination(value), COACH_LINKEDIN_PAGE_URL, String(value));
});

async function fixture(t, value, useRuntime = false) {
  const root = mkdtempSync(path.join(tmpdir(), "patch-coach-opportunity-"));
  const site = path.join(root, "site");
  for (const route of ["application", "coach-application", "coach-opportunity"]) mkdirSync(path.join(site, route), { recursive: true });
  writeFileSync(path.join(site, "index.html"), "<main>SPA fallback</main>");
  writeFileSync(path.join(site, "application/index.html"), "<main>existing application</main>");
  writeFileSync(path.join(site, "coach-application/index.html"), "<main>retired page</main>");
  writeFileSync(path.join(site, "coach-opportunity/index.html"), "<main>must not replace redirect</main>");
  const env = { NODE_ENV: "test", RECRUITMENT_COOKIE_SECRET: "synthetic-cookie-key-at-least-32-characters", RECRUITMENT_REVIEWER_SECRET: "ABC123XYZ789", COACH_LINKEDIN_JOB_URL: value };
  const options = { env, staticDirectory: site, secureCookies: false };
  const runtime = useRuntime ? await createRecruitmentRuntime({ ...options, dataRoot: path.join(root, "private"),
    coachRegistrationRuntime: { mount() {}, close() {} }, emailSender: { configured: false } }) : null;
  const app = runtime?.app || await createRecruitmentApp({ ...options, service: {},
    cookieCodec: createSignedCookieCodec(env.RECRUITMENT_COOKIE_SECRET), reviewerSecret: env.RECRUITMENT_REVIEWER_SECRET });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    runtime?.close(); rmSync(root, { recursive: true, force: true });
  });
  return { base: `http://127.0.0.1:${server.address().port}`, env };
}

async function assertRedirect(base, destination) {
  for (const route of ["/coach-opportunity", "/coach-opportunity/"]) {
    for (const query of ["", "?url=https%3A%2F%2Fevil.test&destination=https%3A%2F%2Fwww.linkedin.com%2Fjobs%2Fview%2F999&invitationCode=C045"]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(base + route + query, { method, redirect: "manual", headers: { "x-forwarded-host": "evil.test", "x-redirect-url": jobB } });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("location"), destination);
        assert.equal(response.headers.get("cache-control"), "no-store, no-cache, max-age=0, must-revalidate");
        assert.equal(response.headers.get("pragma"), "no-cache");
        assert.equal(response.headers.get("expires"), "0");
        assert.equal(response.headers.get("set-cookie"), null, "visits create no application or attribution session");
        if (method === "HEAD") assert.equal(await response.text(), "");
      }
    }
  }
}

test("both paths and HEAD always return an uncached configured or fallback 302; requests cannot override it", async t => {
  for (const value of [jobA, jobB, ...invalid]) {
    const { base } = await fixture(t, value);
    await assertRedirect(base, coachOpportunityDestination(value));
    const post = await fetch(base + "/coach-opportunity/", { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: jobA }) });
    assert.equal(post.status, 404); assert.equal(post.headers.get("location"), null);
    const suffix = await fetch(base + "/coach-opportunity/extra", { redirect: "manual" });
    assert.equal(suffix.headers.get("location"), null);
  }
});

test("server configuration changes A to B for the same previously shared URL, ahead of production static/SPA handling", async t => {
  const permanentUrl = "https://www.patch.app/coach-opportunity/";
  const originalSharedUrl = permanentUrl;
  for (const value of [jobA, jobB, "", "https://example.test/not-a-job"]) {
    const { base, env } = await fixture(t, value, true);
    await assertRedirect(base, coachOpportunityDestination(value));
    const oldMessageVisit = await fetch(base + new URL(originalSharedUrl).pathname, { redirect: "manual" });
    assert.equal(oldMessageVisit.headers.get("location"), coachOpportunityDestination(value));
    assert.equal(originalSharedUrl, permanentUrl);
    env.COACH_LINKEDIN_JOB_URL = "https://example.test/";
    const beforeRestart = await fetch(base + "/coach-opportunity/", { redirect: "manual" });
    assert.equal(beforeRestart.headers.get("location"), coachOpportunityDestination(value), "server applies configuration when mounted, not from mutable request state");
    const application = await fetch(base + "/application/");
    assert.equal(application.status, 200); assert.match(await application.text(), /existing application/);
    for (const route of ["/coach-application", "/coach-application/"]) {
      const retired = await fetch(base + route, { redirect: "manual" });
      assert.equal(retired.status, 404); assert.equal(retired.headers.get("location"), null);
    }
    const spa = await fetch(base + "/other-client-route");
    assert.equal(spa.status, 200); assert.match(await spa.text(), /SPA fallback/);
  }
});
