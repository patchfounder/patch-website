import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { createRecruitmentRuntime } from "../server/app.js";
import { createSignedCookieCodec } from "../server/recruitment-access.js";
import { createInvitationCodeValidator } from "../server/invitation-code-validation.js";
import { createRecruitmentDatabase } from "../server/recruitment-db.js";
import { createRecruitmentService } from "../server/recruitment-service.js";
import { createRecruitmentStorage } from "../server/recruitment-storage.js";

const env = { NODE_ENV: "production", COACH_REGISTRATION_BACKEND_URL: "https://os.example.test/api/integrations/coach-registration", COACH_REGISTRATION_SECRET: "synthetic-only-connection-secret-0000" };
const unavailable = error => error.code === "invitation_validation_unavailable" && error.statusCode === 503;

test("validation uses the authenticated server connection, exact code and no redirects/cache", async () => {
  const requests = [];
  const validate = createInvitationCodeValidator({ env, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return Response.json({ ok: true, valid: JSON.parse(options.body).code === "U007" });
  } });
  assert.equal(await validate("U007"), true);
  assert.equal(await validate("C045"), false);
  assert.equal(await validate("A001"), false);
  assert.equal(requests.length, 2);
  const { url, options } = requests[0];
  assert.equal(url, "https://os.example.test/api/integrations/invitation-code/validate");
  assert.equal(options.headers.Authorization, `Bearer ${env.COACH_REGISTRATION_SECRET}`);
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
  assert.equal(options.method, "POST");
  assert.equal(options.signal instanceof AbortSignal, true);
  assert.equal(options.body, '{"code":"U007"}');
});

test("missing credentials, unsafe URLs, network failure and malformed responses fail closed", async () => {
  for (const change of [{ COACH_REGISTRATION_SECRET: "" }, { COACH_REGISTRATION_BACKEND_URL: "http://os.example.test/api/integrations/coach-registration" }, { COACH_REGISTRATION_BACKEND_URL: "https://os.example.test/other" }, { COACH_REGISTRATION_BACKEND_URL: "https://user:secret@os.example.test/api/integrations/coach-registration" }]) {
    const validate = createInvitationCodeValidator({ env: { ...env, ...change }, fetchImpl: () => { assert.fail("must not request an invalid connection"); } });
    await assert.rejects(validate("U007"), unavailable);
  }
  for (const fetchImpl of [async () => { throw new Error("private failure"); }, async () => new Response("down", { status: 503 }), async () => Response.json({ ok: true, valid: "yes" }), async () => Response.json({ valid: true }), async () => new Response("not json")]) {
    await assert.rejects(createInvitationCodeValidator({ env, fetchImpl })("C045"), unavailable);
  }
});

async function fixture(t, validateInvitation) {
  const dataRoot = mkdtempSync(path.join(tmpdir(), "patch-invitation-test-"));
  const storage = createRecruitmentStorage({ dataRoot, projectRoot: process.cwd() });
  storage.initialize();
  const database = createRecruitmentDatabase({ databasePath: storage.databasePath });
  t.after(() => { database.close(); rmSync(dataRoot, { recursive: true, force: true }); });
  const service = createRecruitmentService({ database, storage, validateInvitation, now: () => new Date("2026-11-15T12:00:00Z"), emailSender: { configured: false, sendOutcome() { assert.fail("no email"); } } });
  await service.createAndActivateCohort({ slug: "2026-11", password: "legacy-synthetic-code", opensAt: "2026-11-01T00:00", closesAt: "2026-12-01T00:00" });
  return { service, database };
}

test("User and Coach codes grant applicant-only access and remain attached to submitted applications", async t => {
  const checked = [];
  const { service, database } = await fixture(t, async code => { checked.push(code); return ["U007", "C045"].includes(code); });
  for (const input of [" u007 ", "C045"]) {
    const result = await service.unlockApplicant(input);
    assert.equal(result.sessionPayload.kind, "applicant");
    const code = input.trim().toUpperCase();
    assert.equal(result.sessionPayload.invitationCode, code);
    const submitted = service.submitApplication({ sessionPayload: result.sessionPayload, fullName: "Synthetic Applicant", email: "synthetic@example.test", linkedinUrl: "https://example.test/person", audioBuffer: Buffer.from("synthetic recording"), audioMimeType: "audio/webm", audioDurationSeconds: 0 });
    assert.equal(database.getApplication(submitted.application.applicationId).invitationCode, code);
    assert.equal(service.listPendingApplications().find(item => item.applicationId === submitted.application.applicationId).invitationCode, code);
  }
  assert.deepEqual(checked, ["U007", "C045"]);
  await assert.rejects(service.unlockApplicant("U7"), error => error.code === "invalid_cohort_password");
  await assert.rejects(service.unlockApplicant("A001"), error => error.code === "invalid_cohort_password");
  const legacy = await service.unlockApplicant("legacy-synthetic-code");
  assert.equal(legacy.sessionPayload.kind, "applicant");
  assert.equal(Object.hasOwn(legacy.sessionPayload, "invitationCode"), false);
});

test("validation outage grants no applicant session and intake changes during a lookup invalidate it", async t => {
  const offline = await fixture(t, async () => { throw Object.assign(new Error("unavailable"), { code: "invitation_validation_unavailable", statusCode: 503 }); });
  await assert.rejects(offline.service.unlockApplicant("U007"), unavailable);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const racing = await fixture(t, () => pending);
  const attempt = racing.service.unlockApplicant("C045");
  const cohort = racing.database.getCohortBySlot("current");
  racing.service.deleteCurrentCohort(cohort.cohortId);
  release(true);
  await assert.rejects(attempt, error => error.statusCode === 403);
});

test("existing application databases gain the optional code without rewriting older records", async () => {
  const dataRoot = mkdtempSync(path.join(tmpdir(), "patch-invitation-migration-"));
  const databasePath = path.join(dataRoot, "synthetic.sqlite");
  let database = createRecruitmentDatabase({ databasePath });
  try {
    const cohort = database.createNextCohort({ monthKey: "2026-11", displayName: "Synthetic", opensAt: "2026-11-01T00:00:00Z", closesAt: "2026-12-01T00:00:00Z", passwordSalt: Buffer.from("synthetic"), passwordHash: Buffer.from("synthetic"), passwordParameters: "{}", createdAt: "2026-11-01T00:00:00Z" });
    database.activateNext(database.previewActivateNext(), "2026-11-01T00:00:00Z");
    const application = database.createApplication({ cohortId: cohort.cohortId, fullName: "Old Applicant", email: "old@example.test", linkedinUrl: "https://example.test/old", audioStorageKey: "private/synthetic.webm", audioMimeType: "audio/webm", audioFileSize: 3, audioDurationSeconds: 0, submittedAt: "2026-11-15T12:00:00Z" });
    database.close();
    const raw = new DatabaseSync(databasePath);
    raw.exec("ALTER TABLE recruitment_applications DROP COLUMN invitation_code");
    raw.close();
    database = createRecruitmentDatabase({ databasePath });
    assert.deepEqual(database.getApplication(application.applicationId), application);
    database.close();
    database = createRecruitmentDatabase({ databasePath });
    assert.deepEqual(database.getApplication(application.applicationId), application);
  } finally {
    database.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("the real Website runtime unlock route uses its server connection and grants no reviewer cookie", async t => {
  const codes = [];
  let online = true;
  const backend = createServer(async (req, res) => {
    assert.equal(req.url, "/api/integrations/invitation-code/validate");
    assert.equal(req.headers.authorization, `Bearer ${env.COACH_REGISTRATION_SECRET}`);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { code } = JSON.parse(Buffer.concat(chunks).toString());
    codes.push(code);
    res.writeHead(online ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, valid: ["U007", "C045"].includes(code) }));
  });
  backend.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { backend.once("listening", resolve); backend.once("error", reject); });
  t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
  const dataRoot = mkdtempSync(path.join(tmpdir(), "patch-invitation-http-"));
  const codec = createSignedCookieCodec("synthetic-only-cookie-key-at-least-32-characters");
  const runtime = await createRecruitmentRuntime({
    dataRoot, cookieCodec: codec, reviewerSecret: "abc123DEF456", secureCookies: false,
    env: { ...env, NODE_ENV: "test", COACH_REGISTRATION_BACKEND_URL: `http://127.0.0.1:${backend.address().port}/api/integrations/coach-registration` },
    now: () => new Date("2026-11-15T12:00:00Z"), emailSender: { configured: false },
    coachRegistrationRuntime: { mount() {}, close() {} },
  });
  t.after(() => { runtime.close(); rmSync(dataRoot, { recursive: true, force: true }); });
  await runtime.service.createAndActivateCohort({ slug: "2026-11", password: "legacy-synthetic-code", opensAt: "2026-11-01T00:00", closesAt: "2026-12-01T00:00" });
  const server = runtime.app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const unlock = password => fetch(`${base}/api/recruitment/unlock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
  for (const input of [" u007 ", "C045"]) {
    const response = await unlock(input);
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.doesNotMatch(cookie, /patch_recruitment_reviewer/);
    const sealed = cookie.match(/patch_recruitment_applicant=([^;]+)/)[1];
    const payload = codec.unseal(decodeURIComponent(sealed));
    assert.equal(payload.kind, "applicant");
    assert.equal(payload.invitationCode, input.trim().toUpperCase());
    assert.equal((await fetch(`${base}/api/recruitment/reviewer/state`, { headers: { cookie: cookie.split(";")[0] } })).status, 401);
  }
  assert.equal((await unlock("U999")).status, 401);
  online = false;
  const offline = await unlock("U007");
  assert.equal(offline.status, 503);
  assert.equal(offline.headers.get("set-cookie"), null);
  assert.deepEqual(codes, ["U007", "C045", "U999", "U007"]);
});
