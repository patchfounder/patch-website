# Codex recruitment review implementation

Status: local implementation, awaiting release decision and connection setup. Process authority is `/Users/patrick/Desktop/Patch/Coaches/Recruitment/02 Process/Recruitment architecture and chat review.md`, approved on 4 November 2026. Recruitment owns the workflow; Website remains its record service during this phase. No second runtime, database, provider or storage system is introduced.

Patrick's later standing approval on 4 November means **pass** after listening authorizes the unchanged standard Pass invitation from Gmail and subsequent category update, without another preview. The operator still checks the actual saved draft and uses the one-time intent/receipt flow. Fail and changed invitations require individual approval. `confirmEmailApproved:true` attests either this narrowly scoped standing approval or explicit individual approval; it is never inferred from build permission. Report email and category results separately.

## State and persistence

Schema 4 adds `recruitment_chat_reviews` in the existing private SQLite database, preserving existing applications, outcomes and audio references. Reviews store exact draft/hash, chosen outcome, timestamps, Gmail draft ID and eventual sent evidence. One non-cancelled review per application and globally unique Gmail message IDs prevent duplicate completion.

Each prepared HTML body includes an invisible unique review marker outside the unchanged signature. Preserve it through Gmail so identical applicant details cannot attach a sent message to the wrong review. Gmail drafts are HTML-only; alternate MIME parts and attachments are rejected by the evidence helper.

Prepared reserves an application without finalizing it or incrementing its email attempt. Sending persists approved send intent. Only the first prepared-to-sending transition returns `sendAllowed:true`; repetitions return false. Completed atomically records the outcome, one email attempt, `gmail:{messageId}` reference and review completion. Only matching receipt replay is idempotent. Cancelled releases prepared reviews only. Uncertain sending never automatically expires, retries or unlocks.

The reservation guard runs inside the legacy decision's SQLite transaction. Unfinished reviews block window removal/purge. Existing unreserved web decisions keep their legacy behaviour during rollout. The applicant page, passwords, access rules, team outcomes, registration and ICS are unchanged.

## Endpoint contract

Fixed routes below `/api/recruitment/chat-review` require a distinct `RECRUITMENT_REVIEW_WRITE_TOKEN` Bearer credential. Missing configuration disables writes; it must differ from `RECRUITMENT_MONITOR_READ_TOKEN`. Cookies and browser Origin requests are rejected. JSON is bounded, fields strict, IDs exact UUIDs, and responses private/no-store.

| Method and suffix | Contract |
| --- | --- |
| GET `/applications/:applicationId` | Read current/latest cancelled review or null for recovery |
| POST `/applications/:applicationId/prepare` | `decision`, `confirmListened:true`, `confirmDecision:true`; return review/draft |
| POST `/reviews/:reviewId/begin` | `draftHash`, `gmailDraftId`, `confirmEmailApproved:true`; return review and one-time `sendAllowed` |
| POST `/reviews/:reviewId/complete` | Matching `receipt`; finalize outcome and evidence together |
| POST `/reviews/:reviewId/cancel` | `confirmCancel:true`; prepared only |

These routes never send Gmail or Resend. Gmail actions occur through the existing connected Gmail tools after Patrick's individual approval.

Receipt fields are bound draft ID, actual Gmail message/thread IDs, exact From, sole To, empty CC/BCC, subject, normalized HTML SHA256, UTC sent time, SENT without DRAFT labels and `source:gmail-connector-readback`. Time is at most five minutes before intent or later and no more than two minutes into the future. Stored evidence is explicitly `gmail-connector-attestation`: Website trusts the authenticated operator's actual connector readback, not a direct server-side Gmail query or proof of recipient delivery.

Gmail and SQLite have no shared transaction. A lost begin/send response or mismatched receipt leaves sending unresolved. Reconcile the original intent and actual sent message without sending again or falling back to Resend. Draft checking cannot atomically prevent an outside edit before sending; changed messages remain unresolved.

## Adapter and evidence

The bounded local Patch OS exception is recorded in Website/AGENTS.md. `services/admin-recruitment-review-mcp.js` exposes five review tools under new `recruitment:write` consent. It forwards fixed bounded HTTPS requests, rejects redirects, verifies response identity/schema/hash, redacts errors and never retries. It uses the existing `RECRUITMENT_MONITOR_BASE_URL` origin with the distinct write token. No existing grant is expanded automatically; existing read credentials/tools stay read-only.

Pure `services/recruitment-gmail-evidence.js` verifies saved drafts and builds receipts from standard Gmail message DTOs. It has no network, credentials or send operations. It rejects attachments, extra recipients, duplicate addressing headers and changed HTML. Missing connector metadata blocks completion; it must not be invented. Existing desktop audio export remains a fallback, not a guarantee of mobile playback.

## Activation

1. Review tests, exact scope, dirty files and Planner handoff; obtain separate release approval.
2. Release Website and Patch OS through existing services/gates. No new service/volume/domain or applicant-storage migration is required. The approved release runs the additive schema upgrade.

   Schema 4 is forward-version guarded: an older schema-3 Website binary will refuse startup after upgrade. Rollback requires a schema-4-aware build; do not blindly redeploy the previous image or downgrade the database.
3. Configure distinct server-only write tokens on both existing services without printing/committing them. Preserve read configuration.
4. Obtain normal OAuth consent for `recruitment:write`, retaining existing granted scopes.
5. Verify real discovery/recovery read-only first. Then use one explicitly authorized candidate and individually approved email for the real draft/send/readback check; no fake live applicants or unsolicited test emails. Verify desktop and phone audio separately.
6. Complete Patrick's required authenticated 20-page Back Office refresh after the Patch OS release. Record actual results before claiming activation.

Local implementation authorizes no production configuration, live outcome or email send. Archived source text and the previous Resend release remain historical evidence.

## Local validation and release handoff

Website's full synthetic suite passes 157/157; production build and 15 metadata pages pass. The focused Patch OS suite passes 81/81, including recruitment read/write authorization, Gmail evidence, existing private audio export and protected ICS delivery. Both diffs pass whitespace checks. The canonical and static signatures match exactly. Independent review fixes cover alternate MIME content, strict Gmail ID types and unique review-bound HTML markers; persistence tests verify restart recovery without renewed send permission.

All changes are uncommitted. The existing Website branch is `codex/recruitment-live-release`; Patch OS remains on `main` with pre-existing email/audio work preserved. Detailed file scope, excluded dirty files and the required Planner decision are recorded in `/Users/patrick/Desktop/Patch/Patch OS/docs/releases/admin-recruitment-chat-review-mcp-2026-11-04.md`. No live applicant, email or production configuration was used for validation. Release approval and real end-to-end activation remain pending.
