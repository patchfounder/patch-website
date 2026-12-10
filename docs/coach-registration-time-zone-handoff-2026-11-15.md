# Coach-confirmed registration time zone

## Reason

Patrick requested that Recruitment capture each selected Coach's confirmed local time zone for the Training/Academy handover. Audit of the actual sent **Your invitation to join Patch** message (Gmail `1a1cf5c635294062`) confirmed https://www.patch.app/coach-registration/ as its destination. It did not ask about time zone. The linked form's source displayed London time without an editable zone, and both registration servers forced `Europe/London`. A read-only Patch Admin MCP check of C028 returned that saved value; it does not prove Nabil confirmed London.

## Expected outcome

New registrations require a named IANA location and explicit confirmation. Browser detection provides only a starting value. The exact zone survives review, submission, the dedicated server-to-server contract, atomic profile persistence and the existing read-only Coach-profile MCP. The existing Patrick-only registration notification includes the confirmed zone so Recruitment can compare the exact Coach ID's readback and hand it to Training. Existing valid values and appointment times are preserved.

## Scope & invariants

Allowed UI: only the registration time-zone input, its label/help, its required unchecked confirmation, and the existing availability/review zone labels. Reuse the details grid and input styles. No CSS, parent cards, grid dimensions, spacing tokens, colours, navigation, icons, unrelated fields, photo handling, credentials, bookings, availability ranges, LiveKit rooms or module rules changed. The new fields naturally extend the existing form; no parent layout rules changed. The Website multipart limit is increased only by the two required fields and remains bounded.

**ICS preservation:** Do not modify, remove, disable, replace, or change the behavior of the existing Coach and User ICS delivery features. This includes individual ICS files delivered through Coach or User front-end download buttons and ICS files or attachments delivered to Coaches or Users by email. Preserve the current event contents, call times and time zones, duration, UID, filename and content type, recipients, and send/download triggers. Do not redirect this delivery to calendar subscriptions or treat a subscription feed as its replacement. Keep both front-end downloads and email ICS delivery working as they do today. Include or retain regression coverage for Coach and User front-end ICS downloads and email ICS delivery, and stop to report if the scoped change could affect them. Any intentional change to these protected ICS features requires Patrick's explicit authorization and separate scope.

No live Coach writes, account creation, schedules, credentials, emails, connection changes, commit, push or deployment were performed. Local Patch OS registration/persistence/MCP source and tests were accessed and modified within Patrick's explicit bounded correction, rather than claiming Website-only isolation. Operational Coach data came only from Patch Admin MCP; the actual invitation came from connected Gmail. All local submission/account/email tests used synthetic temporary state and mocked email transports.

## Exact task change set

Website (`codex/recruitment-live-release`):

- `public/coach-registration/index.html`: required zone and confirmation, existing zone labels, module-script loading.
- `public/coach-registration/registration.js`: detected starting value, optional datalist, confirmation reset on edit, validation, review and submission mapping.
- `public/coach-registration/time-zone.js`: small shared Website/browser named-zone validation and detection helper; no Patch OS import/dependency.
- `server/coach-registration.js`: required zone/confirmation, exact backend-result check, notification text and bounded multipart field count.
- `test/coach-registration.test.js`, `test/coach-registration-time-zone.test.js`: HTTP pipeline, invalid/unchecked zones, changed-zone retry, backend substitution, in-memory UI events and seasonal-zone coverage.
- `docs/coach-registration-backend.md` and this handoff.

Patch OS (`main`):

- `services/coach-account-registration.js`: requires confirmed named zone rather than a London default.
- `data/sqlite-state.js`: existing working/availability zone persistence, original confirmed-zone audit metadata, actual saved-zone retry response. No migrations or existing-record updates.
- `services/admin-coach-registration-mcp.js`: same existing tool/scopes, strict confirmed-zone input and dynamic named-zone output. No OAuth expansion.
- `tests/coach-account-registration.test.js`, `tests/coach-registration-server.test.js`, `tests/admin-coach-registration-mcp.test.js`: persistence/MCP readback for London, New York and Phnom Penh, local-range preservation, existing-profile edit preservation and retry conflicts.
- One fixture-only addition in `tests/admin-messages-mcp.test.js`, which was already dirty before this task. Select only this task's hunk if releasing.

Direct handover documentation:

- `Coaches/Recruitment/05 Onboarding/Selected candidate handover.md`: future invitation instruction and saved-zone/readback handover fields, explicitly gated on verified release.
- `Coaches/Training/README.md`: exact-Coach profile readback and confirmed-zone ownership, with legacy defaults marked unconfirmed. Automatic Academy integration is not claimed.

## Verification

- Website registration HTTP/VCF/retry/privacy suite: **25/25 passed**.
- Website in-memory UI event/validation suite: **5/5 passed**; no browser was opened for these tests.
- Patch OS registration persistence/API/MCP and protected Coach/User front-end and email ICS suites: **39/39 passed** after the additional non-London MCP test (the earlier combined run was 38/38 before that test was added; all nine MCP tests then passed).
- Disposable fully wired Patch registration server/login test: **1/1 passed**, saved/read back `Asia/Phnom_Penh` through the actual registration endpoint.
- Focused MCP HTTP transport registration/profile checks: **2/2 passed**.
- London and New York seasonal offsets differ between January and July; Phnom Penh stays UTC+7. Tests read the persisted field through the same MCP read service before formatting both dates.
- Production Website build passed; existing optional LiveKit chunk-size warning remains unrelated.
- Both repository `git diff --check` checks passed.
- Broader existing MCP suite: 59/60 passed. The unrelated initialization inventory assertion expects no recruitment-chat-review tools, but pre-existing untracked recruitment work advertises five of them. This task changes no tool names or discovery list. The focused affected registration/profile transport checks pass; do not include or fix the unrelated recruitment work in this release.

Initial loopback tests were blocked by the sandbox (`listen EPERM`), then passed using the approved local-test escalation. No live endpoints or test emails were used.

## Remaining review and release gates

1. Browser visual/mobile verification is **complete** following Patrick's explicit Safari readiness reply; see the addendum below. The five in-memory UI tests remain distinct from these actual Safari checks.
2. Coordinate the Website and Patch backend/MCP contract cutover. Existing open legacy registrations have no confirmation; reconcile them before release without fabricating confirmation, resetting/unlocking request IDs or creating replacement accounts. New required fields intentionally fail closed on an old client. Do not silently accept an unconfirmed default for compatibility.
3. Existing Coach profiles are not retroactively confirmed. The one read-only operational sample remains unchanged. Any individual correction needs its own explicit Coach evidence and supported MCP action; bulk changes are outside scope.
4. Training can consume the verified saved zone through its documented handover and current `read_coach_profile`. No automatic Academy/booking integration was added.
5. No release permission is inferred from implementation. Follow both repositories' release rules and obtain the explicit Planner decision. After any separately authorised release, Patrick's authenticated 20-page Back Office refresh remains required.

## Unrelated working-tree state

Both repositories were dirty at entry. Preserve all unrelated work. Patch OS pre-existing changes include AGENTS.md, server.js, OAuth/Messages/recruitment work and access-release records plus untracked chat-review/audio/email files. Website pre-existing changes include AGENTS.md, recruitment server/tests/docs and chat-review files. Concurrent Training work also changed `docs/training-activation.md` and added `docs/activation-settings-release-2026-11-15.md`; these are unrelated and must not be selected. This task did not reset, stash, stage, commit or overwrite them.

Finished. Should we push, commit, and deploy? Please make that decision.

## Planner decision

Read-only Planner review on 15 November: **accept the bounded local implementation; HOLD commit, push and deployment.** No additional material code blocker was found. Browser/mobile verification, a concrete coordinated cutover with legacy-request reconciliation, separate Website release authority and verification of the exact selected release tree remain required. In-memory UI tests do not establish Safari behaviour or visual layout.

Further concurrent Website edits to `src/components/ActivationTraining.css`, `src/components/ActivationTraining.jsx` and `src/components/activation-shared-room-state.js` are unrelated and must also be excluded. No files were changed by the Planner review.

## Safari verification addendum — 15 November 2026

Patrick explicitly approved Safari for the local registration check. Safari Responsive Design Mode rendered the exact local form at 375×812, 390×844, 430×932 and a 900×900 wider review size. Screenshots were visually inspected in the tool transcript. The input, help and confirmation remain contained and readable; the long `America/Argentina/ComodRivadavia` zone is visible in both review fields and the availability label without clipping. Existing photo controls, local availability ranges and review/back/create controls remain intact. No CSS or layout correction was needed.

Observed native browser behaviour: device detection started at `Europe/Madrid` with confirmation unchecked; an unchecked confirmation blocked review with Safari's “Select this tickbox” message; changing a checked zone to `Europe/London` cleared confirmation; `UTC+7` was rejected with the named-zone validation message. A complete non-DST `Asia/Phnom_Penh` registration reached the visible completion screen at 430×932.

The preview used the real Website registration runtime with only an in-memory synthetic account adapter, in-memory receipt database and mocked email transport. Its local evidence readback confirmed exactly one synthetic C9001 registration with `workingTimeZone=Asia/Phnom_Penh`, `timeZoneConfirmed=true`, and one mocked notification. This is browser integration evidence, not a live Coach write, real email receipt or production verification. The earlier disposable Patch backend tests separately verify actual profile persistence and MCP readback for DST and non-DST zones.

The browser gate is cleared. The Planner's **HOLD commit/push/deploy** remains applicable to the coordinated contract cutover, legacy-request reconciliation, separate release authority and exact selected release tree. No release permission was inferred from Safari approval.

The loopback preview process was stopped and its temporary launcher removed after verification. Its synthetic account and mock-send data were memory-only. The Safari tool session was completed after observing the confirmation screen.
