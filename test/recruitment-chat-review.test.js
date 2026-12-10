import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createRecruitmentDatabase } from "../server/recruitment-db.js";
import { createRecruitmentChatReview, htmlFingerprint, mountRecruitmentChatReviewRoutes } from "../server/recruitment-chat-review.js";
import { createRecruitmentGmailDraft } from "../server/recruitment-email.js";

const NOW = "2026-11-04T10:00:00.000Z";
const WRITE = "synthetic_review_write_01234567890123456789";
const READ = "synthetic_review_read_012345678901234567890";
function fixture(t) {
  const raw = new DatabaseSync(":memory:");
  const database = createRecruitmentDatabase({ databasePath: ":memory:", database: raw });
  t.after(() => database.close());
  const cohortId = randomUUID();
  raw.prepare(`INSERT INTO recruitment_cohorts (cohort_id, month_key, display_name, slot,
    opens_at, closes_at, password_salt, password_hash, password_parameters, created_at)
    VALUES (?, '2026-11', 'Synthetic intake', 'current', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', ?, ?, '{}', ?)`)
    .run(cohortId, Buffer.from("synthetic"), Buffer.from("synthetic"), NOW);
  function applicant() { return database.createApplication({ cohortId, fullName: "Taylor Example", email: "taylor@example.test",
    linkedinUrl: "https://www.linkedin.com/in/synthetic", audioStorageKey: randomUUID(), audioMimeType: "audio/wav",
    audioFileSize: 10, audioDurationSeconds: 20, submittedAt: NOW }); }
  const application = applicant();
  const review = createRecruitmentChatReview({ database, now: () => new Date(NOW) });
  const prepare = (decision = "fail", applicationId = application.applicationId) => review.prepare(applicationId, { decision, confirmListened: true, confirmDecision: true }).review;
  const begin = prepared => review.begin(prepared.reviewId, { draftHash: prepared.draftHash, gmailDraftId: "r1234_draft", confirmEmailApproved: true });
  const receipt = prepared => ({ draftId: "r1234_draft", messageId: "1a1234567890abcd", threadId: "1a1234567890abce",
    from: prepared.draft.from, to: [prepared.draft.to], cc: [], bcc: [], subject: prepared.draft.subject,
    htmlSha256: htmlFingerprint(prepared.draft.html), sentAt: NOW, labels: ["SENT"], source: "gmail-connector-readback" });
  return { raw, database, review, applicant, application, prepare, begin, receipt };
}

test("preparation requires human listening/decision and never records an outcome", t => {
  const f = fixture(t);
  for (const body of [{ decision: "fail" }, { decision: "pass", confirmListened: false, confirmDecision: true },
    { decision: "invalid", confirmListened: true, confirmDecision: true }]) {
    assert.throws(() => f.review.prepare(f.application.applicationId, body), { code: "human_review_required" });
  }
  const prepared = f.prepare();
  assert.equal(prepared.state, "prepared");
  assert.deepEqual(f.prepare(), prepared);
  assert.equal(f.database.getApplication(f.application.applicationId).decision, "pending");
  assert.equal(f.database.getApplication(f.application.applicationId).emailAttemptCount, 0);
  assert.throws(() => f.prepare("pass"), { code: "chat_review_conflict" });
});

test("reservation blocks legacy decision and cohort deletion in SQLite; cancellation releases only unsent review", t => {
  const f = fixture(t); const prepared = f.prepare();
  for (const decision of ["pass", "fail"]) assert.throws(() => f.database.decideApplication(f.application.applicationId, decision, NOW), { code: "chat_review_reserved" });
  assert.throws(() => f.database.previewDeleteCurrentCohort(f.application.cohortId), { code: "chat_reviews_unresolved" });
  assert.equal(f.review.cancel(prepared.reviewId, { confirmCancel: true }).review.state, "cancelled");
  const fresh = f.prepare("pass"); assert.notEqual(fresh.reviewId, prepared.reviewId);
  f.begin(fresh);
  assert.throws(() => f.review.cancel(fresh.reviewId, { confirmCancel: true }), { code: "gmail_send_unresolved" });
});

for (const decision of ["pass", "fail"]) test(`${decision} completes only from matching Gmail evidence, once`, t => {
  const f = fixture(t); const prepared = f.prepare(decision);
  assert.equal(f.begin(prepared).sendAllowed, true);
  assert.equal(f.begin(prepared).sendAllowed, false);
  const receipt = f.receipt(prepared);
  assert.equal(f.review.complete(prepared.reviewId, { receipt }).review.state, "completed");
  assert.equal(f.review.complete(prepared.reviewId, { receipt: { ...receipt, labels: ["SENT", "SENT"] } }).review.state, "completed");
  assert.equal(f.begin(prepared).sendAllowed, false);
  const record = f.database.getApplication(prepared.applicationId);
  assert.equal(record.decision, decision); assert.equal(record.emailStatus, "sent");
  assert.equal(record.emailAttemptCount, 1); assert.equal(record.emailProviderId, `gmail:${receipt.messageId}`);
  assert.equal(f.review.read(prepared.applicationId).review.receipt.evidence, "gmail-connector-attestation");
  assert.throws(() => f.review.complete(prepared.reviewId, { receipt: { ...receipt, messageId: "1a1234567890abcf" } }), { code: "chat_review_conflict" });
});

test("mismatched or uncertain sends remain pending and cannot grant another send", t => {
  const f = fixture(t); const prepared = f.prepare();
  assert.throws(() => f.review.complete(prepared.reviewId, { receipt: f.receipt(prepared) }), { code: "gmail_receipt_mismatch" });
  f.begin(prepared);
  for (const changes of [{ to: ["wrong@example.test"] }, { from: "wrong@example.test" }, { subject: "Changed" },
    { htmlSha256: "f".repeat(64) }, { draftId: "other" }, { labels: ["DRAFT"] }, { cc: ["other@example.test"] },
    { bcc: ["hidden@example.test"] }, { sentAt: "2026-11-03T10:00:00.000Z" }, { sentAt: "2026-11-05T10:00:00.000Z" },
    { source: "manual-claim" }, { messageId: "bad" }, { messageId: 12345678 }, { threadId: 12345678 }]) {
    assert.throws(() => f.review.complete(prepared.reviewId, { receipt: { ...f.receipt(prepared), ...changes } }), { code: "gmail_receipt_mismatch" });
  }
  assert.equal(f.database.getApplication(prepared.applicationId).decision, "pending");
  assert.equal(f.review.read(prepared.applicationId).review.state, "sending");
  const resumed = createRecruitmentChatReview({ database: f.database, now: () => new Date(NOW) });
  assert.equal(resumed.begin(prepared.reviewId, { draftHash: prepared.draftHash, gmailDraftId: "r1234_draft", confirmEmailApproved: true }).sendAllowed, false);
});

test("one sent Gmail message cannot complete another application", t => {
  const f = fixture(t); const first = f.prepare(); f.begin(first);
  f.review.complete(first.reviewId, { receipt: f.receipt(first) });
  const second = f.prepare("fail", f.applicant().applicationId); f.begin(second);
  assert.throws(() => f.review.complete(second.reviewId, { receipt: f.receipt(second) }), { code: "gmail_receipt_reused" });
});

test("identical applicant details receive unique review-bound HTML and cancelled drafts cannot match replacements", t => {
  const f = fixture(t); const first = f.prepare();
  const second = f.prepare("fail", f.applicant().applicationId);
  assert.notEqual(first.draft.html, second.draft.html);
  assert.ok(first.draft.html.includes(`<!-- PATCH_RECRUITMENT_REVIEW:${first.reviewId} -->`));
  f.review.cancel(first.reviewId, { confirmCancel: true });
  const replacement = f.prepare();
  assert.notEqual(first.draftHash, replacement.draftHash);
});

test("persisted send intent survives database reopen without granting another send", t => {
  const f = fixture(t); const prepared = f.prepare(); f.begin(prepared);
  const directory = mkdtempSync(path.join(tmpdir(), "synthetic-chat-review-"));
  const filename = path.join(directory, "review.sqlite");
  f.raw.prepare("VACUUM INTO ?").run(filename);
  const reopened = createRecruitmentDatabase({ databasePath: filename });
  try {
    const resumed = createRecruitmentChatReview({ database: reopened, now: () => new Date(NOW) });
    assert.equal(resumed.read(prepared.applicationId).review.state, "sending");
    assert.equal(resumed.begin(prepared.reviewId, { draftHash: prepared.draftHash, gmailDraftId: "r1234_draft", confirmEmailApproved: true }).sendAllowed, false);
    assert.equal(resumed.complete(prepared.reviewId, { receipt: f.receipt(prepared) }).review.state, "completed");
  } finally { reopened.close(); rmSync(directory, { recursive: true }); }
});

test("chat Gmail drafts preserve signature once, inherited body type and visible URLs", t => {
  const f = fixture(t);
  for (const decision of ["pass", "fail"]) {
    const draft = createRecruitmentGmailDraft({ ...f.application, fullName: "Taylor<script>" }, decision);
    assert.ok(draft.html.includes("Taylor&lt;script&gt;"));
    const signature = readFileSync(new URL("../server/patrick-email-signature.html", import.meta.url), "utf8");
    assert.equal(draft.html.split(signature).length - 1, 1);
    const authored = draft.html.replace(signature, "");
    assert.ok(draft.html.includes("<div>Patrick</div>"));
    assert.equal((draft.html.match(/Patrick Beattie/g) || []).length, 1);
    assert.ok(!/font-family|font-size|line-height/.test(authored));
    if (decision === "pass") assert.ok(draft.html.includes('href="https://www.patch.app/coaching">https://www.patch.app/coaching</a>'));
    assert.ok(draft.text.includes("Kind regards,\nPatrick\n\nPatrick Beattie"));
  }
});

test("separate write credential protects routes from read token, cookies and browser Origin", async t => {
  const f = fixture(t); const app = express();
  mountRecruitmentChatReviewRoutes(app, { express, token: WRITE, readToken: READ, review: f.review });
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/recruitment/chat-review/applications/${f.application.applicationId}`;
  for (const headers of [{}, { Authorization: `Bearer ${READ}` }, { Cookie: "reviewer=anything" }, { Authorization: `Bearer ${WRITE}`, Origin: "https://www.patch.app" }]) {
    assert.equal((await fetch(url, { headers })).status, 401);
  }
  const read = await fetch(url, { headers: { Authorization: `Bearer ${WRITE}` } });
  assert.equal(read.status, 200); assert.ok(read.headers.get("cache-control").includes("no-store"));
  const result = await fetch(url + "/prepare", { method: "POST", headers: { Authorization: `Bearer ${WRITE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "fail", confirmListened: true, confirmDecision: true }) });
  assert.equal(result.status, 200);
  assert.throws(() => mountRecruitmentChatReviewRoutes(express(), { express, token: READ, readToken: READ, review: f.review }), /separate/);
});
