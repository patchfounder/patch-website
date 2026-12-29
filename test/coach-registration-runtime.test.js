import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { createRecruitmentRuntime } from "../server/app.js";

const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC_ORIGIN = "https://registration.example.test";
const BACKEND_URL = "https://backend.example.test/api/integrations/coach-registration";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
const HOME = "<!doctype html><title>Unchanged homepage fixture</title><main>Current landing page</main>";
const APPLICATION = "<!doctype html><title>Protected application fixture</title><main>Unchanged application page</main>";

async function fixture(t, options = {}) {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), "website-registration-runtime-"));
  const dataRoot = path.join(temporaryRoot, "private-data");
  const staticRoot = path.join(temporaryRoot, "static");
  const backend = [];
  const emails = [];
  let runtime = null;
  let server = null;
  t.after(async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    } finally {
      try { runtime?.close(); } finally { rmSync(temporaryRoot, { recursive: true, force: true }); }
    }
  });

  mkdirSync(path.join(staticRoot, "application"), { recursive: true });
  mkdirSync(path.join(staticRoot, "coach-registration"));
  writeFileSync(path.join(staticRoot, "index.html"), HOME);
  writeFileSync(path.join(staticRoot, "application", "index.html"), APPLICATION);
  for (const name of ["index.html", "registration.js", "registration.css"]) {
    copyFileSync(new URL(`../public/coach-registration/${name}`, import.meta.url), path.join(staticRoot, "coach-registration", name));
  }

  const env = {
    NODE_ENV: "test",
    RECRUITMENT_COOKIE_SECRET: "runtime-fixture-cookie-secret-not-a-production-secret",
    RECRUITMENT_REVIEWER_SECRET: "RUNTIME12345",
    RECRUITMENT_EMAIL_FROM: "Patch fixture <registration@example.test>",
    COACH_REGISTRATION_BACKEND_URL: BACKEND_URL,
    COACH_REGISTRATION_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
    COACH_REGISTRATION_SECRET: "runtime-fixture-registration-secret-more-than-32-bytes",
    ...options.env,
  };
  runtime = await createRecruitmentRuntime({
    env,
    dataRoot,
    projectRoot: PROJECT_ROOT,
    staticDirectory: staticRoot,
    secureCookies: false,
    emailSender: { configured: false, async sendOutcome() { throw new Error("No recruitment outcome email is permitted in this fixture."); } },
    coachRegistrationFetch: async (...args) => {
      backend.push(args);
      assert.equal(args[0], BACKEND_URL, "only the fake registration destination is used");
      return new Response(JSON.stringify({ status: "created", coachId: "C9999", profileId: "runtime-fixture-profile", workingTimeZone: "Europe/London" }), { status: 201 });
    },
    coachRegistrationEmailClient: { emails: { async send(...args) {
      emails.push(args);
      return options.sendNotice?.(emails.length) ?? { data: { id: "runtime-fixture-email" } };
    } } },
  });
  server = runtime.app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return { runtime, dataRoot, url, backend, emails, env };
}

test("full Website runtime serves restored registration files without changing homepage/application or invoking registration side effects", async (t) => {
  const f = await fixture(t);
  for (const [route, expected] of [["/", HOME], ["/application/", APPLICATION]]) {
    const response = await fetch(`${f.url}${route}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html\b/);
    assert.equal(await response.text(), expected);
  }
  for (const [name, contentType] of [["index.html", /^text\/html\b/], ["registration.js", /^(?:application|text)\/javascript\b/], ["registration.css", /^text\/css\b/]]) {
    const route = name === "index.html" ? "/coach-registration/" : `/coach-registration/${name}`;
    const response = await fetch(`${f.url}${route}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), contentType);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(new URL(`../public/coach-registration/${name}`, import.meta.url)));
  }
  const status = await fetch(`${f.url}/api/coach-registration/status`);
  assert.equal(status.status, 200);
  assert.match(status.headers.get("content-type"), /^application\/json\b/);
  assert.deepEqual(await status.json(), { ready: true, message: "Registration is available." });
  assert.equal(status.headers.get("cache-control"), "private, no-store");
  assert.equal(f.backend.length, 0);
  assert.equal(f.emails.length, 0);
  assert.equal(existsSync(path.join(f.dataRoot, "coach-registration.sqlite")), false, "public GET requests do not create registration receipts");
});

test("full Website runtime forwards one synthetic international registration and sends one VCF through fake integrations, with idempotent retries", async (t) => {
  const f = await fixture(t);
  const input = {
    requestId: randomUUID(), firstName: "Synthetic", surname: "Coach", email: "synthetic@example.test",
    phone: "+1 202 555 0101", linkedin: "www.example.test/synthetic-coach",
    availability: JSON.stringify([{ day: "Monday", slots: [{ start: "09:00", end: "12:00" }] }, { day: "Wednesday", slots: [{ start: "14:00", end: "16:00" }] }]),
  };
  async function submit() {
    const body = new FormData();
    for (const [key, value] of Object.entries(input)) body.append(key, value);
    body.append("photo", new Blob([PNG], { type: "image/png" }), "synthetic-photo.png");
    const response = await fetch(`${f.url}/api/coach-registration`, { method: "POST", headers: { Origin: PUBLIC_ORIGIN }, body });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, status: "registered", coachId: "C9999" });
  }
  await submit();
  await submit();
  assert.equal(f.backend.length, 1);
  assert.equal(f.emails.length, 1);
  assert.equal(f.backend[0][1].headers.Authorization, `Bearer ${f.env.COACH_REGISTRATION_SECRET}`);
  const profile = JSON.parse(f.backend[0][1].body);
  assert.deepEqual(profile, {
    requestId: input.requestId, firstName: input.firstName, surname: input.surname,
    email: input.email, phone: input.phone, linkedin: "https://www.example.test/synthetic-coach",
    availability: JSON.parse(input.availability),
  }, "the account integration receives only existing profile fields, no photo, password, role or timezone override");
  const [payload, emailOptions] = f.emails[0];
  assert.deepEqual(payload.to, ["patrick@patch.app"]);
  assert.equal(emailOptions.idempotencyKey, `coach-registration/${input.requestId}`);
  assert.match(payload.text, /WhatsApp number: \+1 202 555 0101/);
  assert.match(payload.text, /Monday: 09:00–12:00/);
  assert.equal(payload.attachments.length, 1);
  assert.equal(payload.attachments[0].contentType, "text/vcard; charset=utf-8");
  const vcf = Buffer.from(payload.attachments[0].content, "base64").toString("utf8").replace(/\r\n /g, "");
  assert.ok(vcf.includes(`TEL;TYPE=CELL:${input.phone}\r\n`));
  assert.ok(vcf.includes(`PHOTO;ENCODING=b;TYPE=PNG:${PNG.toString("base64")}\r\n`));
  assert.equal(existsSync(path.join(f.dataRoot, "coach-registration.sqlite")), true);
  for (const [route, expected] of [["/", HOME], ["/application/", APPLICATION]]) {
    assert.equal(await (await fetch(`${f.url}${route}`)).text(), expected, "registration leaves existing pages unchanged");
  }
});

test("full Website runtime leaves existing pages available and registration fails closed when its connection is unconfigured", async (t) => {
  const f = await fixture(t, { env: { COACH_REGISTRATION_SECRET: "" } });
  const status = await fetch(`${f.url}/api/coach-registration/status`);
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { ready: false, message: "Coach registration is temporarily unavailable. Please try again later." });
  const submission = await fetch(`${f.url}/api/coach-registration`, { method: "POST", headers: { Origin: PUBLIC_ORIGIN }, body: new FormData() });
  assert.equal(submission.status, 503);
  assert.equal((await submission.json()).code, "registration_unavailable");
  assert.equal(await (await fetch(`${f.url}/`)).text(), HOME);
  assert.equal(await (await fetch(`${f.url}/application/`)).text(), APPLICATION);
  assert.equal(f.backend.length, 0);
  assert.equal(f.emails.length, 0);
  assert.equal(existsSync(path.join(f.dataRoot, "coach-registration.sqlite")), false);
});

test("internal registration notice pins the reviewed application, invitation and Coach ID across retries", async (t) => {
  const f = await fixture(t, {
    sendNotice: attempt => attempt === 1 ? { error: { message: "Synthetic interruption" } } : undefined,
  });
  const { current } = await f.runtime.service.createAndActivateCohort({
    slug: "2026-11", displayName: "November 2026", password: "synthetic-shared-password", opensAt: "2026-11-01T00:00",
    closesAt: "2026-11-30T23:59",
  });
  const input = {
    requestId: randomUUID(), firstName: "Synthetic", surname: "Coach", email: "match@example.test",
    phone: "+1 202 555 0101", linkedin: "www.linkedin.com/in/synthetic-coach/",
    availability: JSON.stringify([{ day: "Monday", slots: [{ start: "09:00", end: "12:00" }] }]),
  };
  function addApplication({ email = input.email, linkedinUrl = "https://linkedin.com/in/synthetic-coach?trk=fixture", invitationCode, decision }) {
    const record = f.runtime.database.createApplication({
      cohortId: current.cohortId, fullName: "Synthetic Coach", email, linkedinUrl, invitationCode,
      audioStorageKey: `2026-11/${randomUUID()}.webm`, audioMimeType: "audio/webm",
      audioFileSize: 1, audioDurationSeconds: 0, submittedAt: "2026-11-10T10:00:00.000Z",
    });
    if (decision) f.runtime.database.decideApplication(record.applicationId, decision, "2026-11-11T10:00:00.000Z");
    return record.applicationId;
  }
  const applicationId = addApplication({ invitationCode: "C045", decision: "pass" });
  addApplication({ invitationCode: "C046", decision: "fail" });
  addApplication({ invitationCode: "C047" });
  addApplication({ invitationCode: "C048", decision: "pass", linkedinUrl: "https://www.linkedin.com/in/other-coach" });

  async function submit(fields = {}) {
    const body = new FormData();
    for (const [key, value] of Object.entries({ ...input, ...fields })) body.append(key, value);
    const response = await fetch(`${f.url}/api/coach-registration`, { method: "POST", headers: { Origin: PUBLIC_ORIGIN }, body });
    return { status: response.status, body: await response.json() };
  }

  assert.equal((await submit()).status, 503, "delivery failed after synthetic account creation");
  const [firstNotice, firstOptions] = f.emails[0];
  assert.ok(firstNotice.text.includes(`Referral review: C045 → C9999 (application ${applicationId}).`));
  assert.deepEqual(firstNotice.to, ["patrick@patch.app"]);
  assert.equal(firstNotice.attachments[0].contentType, "text/vcard; charset=utf-8");
  const profile = JSON.parse(f.backend[0][1].body);
  assert.deepEqual(Object.keys(profile).sort(), ["availability", "email", "firstName", "linkedin", "phone", "requestId", "surname"]);

  addApplication({ decision: "pass" });
  assert.deepEqual(await submit(), { status: 200, body: { ok: true, status: "registered", coachId: "C9999" } });
  assert.deepEqual(f.emails[1][0], firstNotice, "a newly ambiguous match cannot change the retried provider payload");
  assert.equal(f.emails[1][1].idempotencyKey, firstOptions.idempotencyKey);
  assert.equal(f.backend.length, 1, "a notice retry does not create another Coach account");
  assert.equal((await submit()).status, 200);
  assert.equal(f.emails.length, 2, "a completed request does not resend");

  assert.equal((await submit({ requestId: randomUUID() })).status, 200);
  assert.match(f.emails.at(-1)[0].text, /Referral review: Multiple passed applications/);
  assert.doesNotMatch(f.emails.at(-1)[0].text, /C045|application [0-9a-f-]{36}/, "ambiguity never attributes a code or application");
  assert.equal((await submit({ requestId: randomUUID(), email: "no-match@example.test" })).status, 200);
  assert.doesNotMatch(f.emails.at(-1)[0].text, /Referral review:/, "no match is omitted");
  addApplication({ email: "no-code@example.test", decision: "pass" });
  assert.equal((await submit({ requestId: randomUUID(), email: "no-code@example.test" })).status, 200);
  assert.doesNotMatch(f.emails.at(-1)[0].text, /Referral review:/, "a unique passed application may have no code");
  addApplication({ email: "same-coach@example.test", decision: "pass", invitationCode: "C9999" });
  assert.equal((await submit({ requestId: randomUUID(), email: "same-coach@example.test" })).status, 200);
  assert.doesNotMatch(f.emails.at(-1)[0].text, /Referral review:/, "the newly returned Coach ID is never suggested as its own referrer");
});
