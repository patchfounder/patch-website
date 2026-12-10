import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createRecruitmentGmailDraft } from "./recruitment-email.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const GMAIL_ID = /^[a-f0-9]{8,64}$/;
const DRAFT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const fail = (message, code = "chat_review_conflict", statusCode = 409) => {
  throw Object.assign(new Error(message), { code, statusCode });
};
const exact = (value, keys) => {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))) fail("Invalid review fields.", "invalid_chat_review", 400);
};
const id = value => { if (typeof value !== "string" || !UUID.test(value)) fail("Use an exact ID.", "invalid_chat_review", 400); return value; };
export const htmlFingerprint = html => createHash("sha256").update(String(html).replaceAll("\r\n", "\n")).digest("hex");
export const draftFingerprint = draft => createHash("sha256").update(JSON.stringify([
  draft.from, draft.to, draft.subject, draft.text, draft.html.replaceAll("\r\n", "\n"),
])).digest("hex");

export function initializeChatReviewSchema(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS recruitment_chat_reviews (
    review_id TEXT PRIMARY KEY NOT NULL,
    application_id TEXT NOT NULL REFERENCES recruitment_applications(application_id) ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK(decision IN ('pass','fail')),
    state TEXT NOT NULL CHECK(state IN ('prepared','sending','completed','cancelled')),
    draft_json TEXT NOT NULL, draft_hash TEXT NOT NULL, created_at TEXT NOT NULL,
    gmail_draft_id TEXT, send_started_at TEXT, completed_at TEXT,
    gmail_message_id TEXT UNIQUE, receipt_json TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS recruitment_chat_review_active
    ON recruitment_chat_reviews(application_id) WHERE state <> 'cancelled';`);
}

export function createChatReviewStore({ database, getApplication, transaction }) {
  const stamp = (draft, reviewId) => ({ ...draft, html: `${draft.html}<!-- PATCH_RECRUITMENT_REVIEW:${reviewId} -->\n` });
  const project = row => row ? {
    reviewId: row.review_id, applicationId: row.application_id, decision: row.decision,
    state: row.state, draft: JSON.parse(row.draft_json), draftHash: row.draft_hash,
    createdAt: row.created_at, gmailDraftId: row.gmail_draft_id || "",
    sendStartedAt: row.send_started_at || "", completedAt: row.completed_at || "",
    receipt: row.receipt_json ? JSON.parse(row.receipt_json) : null,
  } : null;
  const read = reviewId => project(database.prepare("SELECT * FROM recruitment_chat_reviews WHERE review_id = ?").get(reviewId));
  const readForApplication = applicationId => project(database.prepare(`SELECT * FROM recruitment_chat_reviews
    WHERE application_id = ? ORDER BY (state <> 'cancelled') DESC, created_at DESC, rowid DESC LIMIT 1`).get(applicationId));
  function assertNoActiveReview(applicationId) {
    const active = database.prepare(`SELECT 1 FROM recruitment_chat_reviews
      WHERE application_id = ? AND state IN ('prepared','sending')`).get(applicationId);
    if (active) fail("This application is reserved for chat review. Finish or cancel that review first.", "chat_review_reserved");
  }
  function assertNoUnfinishedReviews() {
    if (database.prepare("SELECT 1 FROM recruitment_chat_reviews WHERE state IN ('prepared','sending') LIMIT 1").get()) {
      fail("Resolve active chat reviews before removing recruitment records.", "chat_reviews_unresolved");
    }
  }
  function pending(applicationId) {
    const application = getApplication(applicationId);
    if (!application) fail("Application not found.", "application_missing", 404);
    if (application.decision !== "pending" || application.emailAttemptCount !== 0 || application.emailStatus !== "not_attempted") {
      fail("This application is already processed.", "application_already_decided");
    }
    return application;
  }
  return Object.freeze({ read, readForApplication, assertNoActiveReview, assertNoUnfinishedReviews,
    prepare({ applicationId, decision, draft, createdAt }) {
      return transaction(database, () => {
        pending(applicationId);
        const current = readForApplication(applicationId);
        if (current && current.state !== "cancelled") {
          if (current.decision !== decision || current.draftHash !== draftFingerprint(stamp(draft, current.reviewId))) fail("A different review is already reserved.");
          return current;
        }
        const reviewId = randomUUID();
        const savedDraft = stamp(draft, reviewId);
        const draftHash = draftFingerprint(savedDraft);
        database.prepare(`INSERT INTO recruitment_chat_reviews
          (review_id, application_id, decision, state, draft_json, draft_hash, created_at)
          VALUES (?, ?, ?, 'prepared', ?, ?, ?)`).run(reviewId, applicationId, decision, JSON.stringify(savedDraft), draftHash, createdAt);
        return read(reviewId);
      });
    },
    begin({ reviewId, draftHash, gmailDraftId, now }) {
      return transaction(database, () => {
        const review = read(reviewId);
        if (!review) fail("Review not found.", "chat_review_missing", 404);
        if (review.draftHash !== draftHash) fail("The approved draft changed.", "chat_review_draft_mismatch");
        if (review.state === "sending" || review.state === "completed") {
          if (review.gmailDraftId !== gmailDraftId) fail("A different Gmail draft is already bound.");
          return { review, sendAllowed: false };
        }
        if (review.state !== "prepared") fail("This review is cancelled.");
        const application = pending(review.applicationId);
        if (application.email.trim() !== review.draft.to) fail("The applicant contact changed.", "chat_review_stale");
        database.prepare(`UPDATE recruitment_chat_reviews SET state = 'sending', gmail_draft_id = ?, send_started_at = ?
          WHERE review_id = ? AND state = 'prepared'`).run(gmailDraftId, now, reviewId);
        return { review: read(reviewId), sendAllowed: true };
      });
    },
    complete({ reviewId, receipt, now }) {
      return transaction(database, () => {
        const review = read(reviewId);
        if (!review) fail("Review not found.", "chat_review_missing", 404);
        if (review.state === "completed") {
          if (JSON.stringify(review.receipt) !== JSON.stringify(receipt)) fail("A different sent receipt is already recorded.");
          return review;
        }
        if (review.state !== "sending") fail("No send intent is recorded.");
        const application = pending(review.applicationId);
        if (application.email.trim() !== review.draft.to) fail("The applicant contact changed.", "chat_review_stale");
        if (database.prepare("SELECT 1 FROM recruitment_chat_reviews WHERE gmail_message_id = ?").get(receipt.messageId)) {
          fail("That Gmail message already belongs to another application.", "gmail_receipt_reused");
        }
        const updated = database.prepare(`UPDATE recruitment_applications SET decision = ?, reviewed_at = ?, email_status = 'sent',
          email_attempted_at = ?, email_attempt_count = 1, email_provider_id = ?, email_error = NULL
          WHERE application_id = ? AND decision IS NULL AND email_attempt_count = 0`)
          .run(review.decision, now, review.sendStartedAt, `gmail:${receipt.messageId}`, review.applicationId);
        if (Number(updated.changes) !== 1) fail("The application changed.", "chat_review_stale");
        database.prepare(`UPDATE recruitment_chat_reviews SET state = 'completed', completed_at = ?,
          gmail_message_id = ?, receipt_json = ? WHERE review_id = ? AND state = 'sending'`)
          .run(now, receipt.messageId, JSON.stringify(receipt), reviewId);
        return read(reviewId);
      });
    },
    cancel(reviewId) {
      return transaction(database, () => {
        const review = read(reviewId);
        if (!review) fail("Review not found.", "chat_review_missing", 404);
        if (review.state === "cancelled") return review;
        if (review.state !== "prepared") fail("A send may have happened. Reconcile Gmail; do not cancel or resend.", "gmail_send_unresolved");
        database.prepare("UPDATE recruitment_chat_reviews SET state = 'cancelled' WHERE review_id = ?").run(reviewId);
        return read(reviewId);
      });
    },
  });
}

export function createRecruitmentChatReview({ database, bookingUrl, now = () => new Date() }) {
  const clock = () => new Date(now()).toISOString();
  const store = database.chatReviews;
  function prepare(applicationId, input) {
    id(applicationId); exact(input, ["decision", "confirmListened", "confirmDecision"]);
    if (!["pass", "fail"].includes(input.decision) || input.confirmListened !== true || input.confirmDecision !== true) {
      fail("Patrick must listen and confirm his decision before preparing a review.", "human_review_required", 400);
    }
    const application = database.getApplication(applicationId);
    if (!application) fail("Application not found.", "application_missing", 404);
    const draft = createRecruitmentGmailDraft(application, input.decision, bookingUrl);
    return { review: store.prepare({ applicationId, decision: input.decision, draft, createdAt: clock() }) };
  }
  return Object.freeze({ prepare,
    read(applicationId) { id(applicationId); if (!database.getApplication(applicationId)) fail("Application not found.", "application_missing", 404);
      return { review: store.readForApplication(applicationId) }; },
    begin(reviewId, input) {
      id(reviewId); exact(input, ["draftHash", "gmailDraftId", "confirmEmailApproved"]);
      if (typeof input.draftHash !== "string" || !HASH.test(input.draftHash)
        || typeof input.gmailDraftId !== "string" || !DRAFT_ID.test(input.gmailDraftId) || input.confirmEmailApproved !== true) {
        fail("Approve the exact saved Gmail draft before sending.", "email_approval_required", 400);
      }
      return store.begin({ reviewId, ...input, now: clock() });
    },
    complete(reviewId, input) {
      id(reviewId); exact(input, ["receipt"]);
      const r = input.receipt;
      exact(r, ["draftId", "messageId", "threadId", "from", "to", "cc", "bcc", "subject", "htmlSha256", "sentAt", "labels", "source"]);
      const review = store.read(reviewId);
      if (!review) fail("Review not found.", "chat_review_missing", 404);
      if (r.source !== "gmail-connector-readback" || r.draftId !== review.gmailDraftId
        || typeof r.messageId !== "string" || !GMAIL_ID.test(r.messageId)
        || typeof r.threadId !== "string" || !GMAIL_ID.test(r.threadId)
        || r.from !== review.draft.from || !Array.isArray(r.to) || r.to.length !== 1 || r.to[0] !== review.draft.to
        || !Array.isArray(r.cc) || r.cc.length || !Array.isArray(r.bcc) || r.bcc.length
        || r.subject !== review.draft.subject || r.htmlSha256 !== htmlFingerprint(review.draft.html)
        || !Array.isArray(r.labels) || r.labels.length > 100 || r.labels.some(x => typeof x !== "string" || x.length > 200)
        || !r.labels.includes("SENT") || r.labels.includes("DRAFT")
        || typeof r.sentAt !== "string" || !Number.isFinite(Date.parse(r.sentAt))
        || new Date(r.sentAt).toISOString() !== r.sentAt || !review.sendStartedAt
        || Date.parse(r.sentAt) < Date.parse(review.sendStartedAt) - 300000
        || Date.parse(r.sentAt) > Date.parse(clock()) + 120000) {
        fail("The sent Gmail message does not match the approved review. Reconcile it before proceeding.", "gmail_receipt_mismatch");
      }
      // This is the OAuth operator's authenticated connector attestation, not a
      // server-side Gmail lookup or proof of recipient delivery. Canonical order
      // makes retries independent of object key and label ordering.
      const receipt = Object.fromEntries(["draftId", "messageId", "threadId", "from", "to", "cc", "bcc", "subject", "htmlSha256", "sentAt", "source"].map(key => [key, r[key]]));
      receipt.labels = [...new Set(r.labels)].sort();
      receipt.evidence = "gmail-connector-attestation";
      return { review: store.complete({ reviewId, receipt, now: clock() }) };
    },
    cancel(reviewId, input) {
      id(reviewId); exact(input, ["confirmCancel"]);
      if (input.confirmCancel !== true) fail("Confirm cancellation.", "invalid_chat_review", 400);
      return { review: store.cancel(reviewId) };
    },
  });
}

export function mountRecruitmentChatReviewRoutes(app, { express, token = "", readToken = "", review }) {
  if (token && (!/^[A-Za-z0-9_-]{32,256}$/.test(token) || token === readToken)) throw new Error("Use a separate valid recruitment review write token.");
  const prefix = "/api/recruitment/chat-review";
  app.use(prefix, (req, res, next) => {
    res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    if (!token || !review) return res.status(503).json({ ok: false, code: "chat_review_unavailable" });
    const supplied = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(String(req.headers.authorization || ""))?.[1];
    const digest = value => createHash("sha256").update(value).digest();
    if (!supplied || !timingSafeEqual(digest(supplied), digest(token)) || req.get("Origin")) return res.status(401).json({ ok: false, code: "chat_review_access_denied" });
    if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ ok: false, code: "chat_review_method_denied" });
    if (req.method === "POST" && !req.is("application/json")) return res.status(415).json({ ok: false, code: "chat_review_json_required" });
    return next();
  }, express.json({ limit: "16kb", strict: true }));
  const route = action => (req, res) => {
    try { return res.json({ ok: true, ...action(req) }); } catch (error) {
      const status = [400, 404, 409].includes(error.statusCode) ? error.statusCode : 503;
      return res.status(status).json({ ok: false, code: status === 503 ? "chat_review_failed" : error.code });
    }
  };
  app.get(`${prefix}/applications/:applicationId`, route(req => review.read(req.params.applicationId)));
  app.post(`${prefix}/applications/:applicationId/prepare`, route(req => review.prepare(req.params.applicationId, req.body)));
  for (const action of ["begin", "complete", "cancel"]) {
    app.post(`${prefix}/reviews/:reviewId/${action}`, route(req => review[action](req.params.reviewId, req.body)));
  }
  app.use(prefix, (_req, res) => res.status(404).json({ ok: false, code: "chat_review_route_missing" }));
}
