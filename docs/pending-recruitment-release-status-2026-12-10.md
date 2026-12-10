# Recruitment work preserved for release review — 10 December 2026

Patrick authorised reviewing and tidying the pending Website and Patch OS work, followed by releasing the ready Patch Angels changes. This record preserves the older Website registration time-zone and recruitment chat-review changes as a separate review checkpoint. It is not a production activation record.

## Registration time-zone hold

The Website's confirmed-time-zone form and submission contract need the matching Patch OS backend changes. The current production Patch OS registration service still accepts the original London-default contract; it does not accept the new confirmed-zone fields. The matching seven-file Patch OS checkpoint exists at `af2f16da` on `codex/pending-runtime-review-20261117`.

The earlier handoff requires reconciliation of outstanding legacy registration requests before cutover. The configured Patch Admin MCP currently exposes submitted recruitment applications but no supported query for incomplete Coach-registration receipts. This check remains unresolved. Do not inspect production registration storage directly, invent confirmation, reset request IDs, or replay registrations/emails to clear this hold.

## Recruitment chat-review hold

The Website changes introduce schema 4 and durable review/send-intent records. The matching Patch OS checkpoint is `5c42e3fe` on `codex/pending-runtime-review-20261117`; its commit message records unresolved catalogue/schema assertions and numeric-ID coercion in the Gmail evidence helper. It cannot be merged and released unreviewed against the current backend.

Deployment and operational activation are separate. Activation needs distinct write configuration, normal `recruitment:write` OAuth consent, and the documented controlled acceptance check. Existing grants must not be widened implicitly. The currently connected grant has `recruitment:read`, not `recruitment:write`.

The Website schema upgrade needs a schema-4-aware rollback plan. An older schema-3 build cannot simply be redeployed after the upgrade.

## Ready release kept separate

Patch Angels changes only the Coach copied message and adds the permanent Website recruitment redirect. Its default is Patch's verified LinkedIn page, https://www.linkedin.com/company/patchapp/. A configured canonical LinkedIn job URL replaces that destination; clearing or invalid configuration restores the company page. The direct https://www.patch.app/application/ link remains in the message.

Release this feature from the existing committed Website baseline with only its redirect import/mount, route, tests and operating instructions. Do not include the held registration or schema changes. Preserve this checkpoint and its matching Patch OS branch until the holds are resolved.
