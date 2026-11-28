import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import express from 'express';
import { createInvitationRequests } from '../server/invitation-requests.js';
import { createRecruitmentRuntime } from '../server/app.js';

const ORIGIN = 'http://candidate.test';
async function fixture(t, { open = true, configured = true, uncertain = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'patch-invitation-request-'));
  const databasePath = path.join(root, 'recruitment.sqlite');
  // Existing application data must be preserved by the additive request store.
  const db = new DatabaseSync(databasePath);
  db.exec("CREATE TABLE retained_applications (id TEXT); INSERT INTO retained_applications VALUES ('preserve-me');");
  db.close();
  const deliveries = [];
  const client = { emails: { async send(payload, options) {
    deliveries.push({ payload, options });
    if (uncertain) throw new Error('Synthetic provider timeout');
    return { data: { id: 'synthetic-provider-id' } };
  } } };
  const options = { env: { RECRUITMENT_PUBLIC_ORIGIN: ORIGIN, RECRUITMENT_EMAIL_FROM: configured ? 'applications@example.com' : '' },
    databasePath, service: { getApplicantStatus: () => ({ state: open ? 'open' : 'closed' }) }, emailClient: client };
  let intake = createInvitationRequests(options);
  const app = express(); intake.mount(app, { express });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/recruitment/invitation-requests`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); intake.close(); rmSync(root, { recursive: true }); });
  return { base, deliveries, databasePath,
    async post(body, headers = {}) { const res = await fetch(base, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { res, body: await res.json() }; },
    restart() { intake.close(); intake = createInvitationRequests(options); return intake; },
  };
}
const request = () => ({ requestId: randomUUID(), fullName: 'Synthetic Candidate', email: 'candidate@example.com', linkedinUrl: 'https://www.linkedin.com/in/synthetic-candidate/' });

test('production runtime mounts signed-out intake without unlocking the existing application path', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'patch-invitation-runtime-'));
  const delivered = [];
  const runtime = await createRecruitmentRuntime({ dataRoot: root,
    env: { RECRUITMENT_COOKIE_SECRET: 'synthetic-cookie-secret-at-least-32-characters', RECRUITMENT_REVIEWER_SECRET: 'LOCALREVIEW1',
      RECRUITMENT_PUBLIC_ORIGIN: ORIGIN, RECRUITMENT_EMAIL_FROM: 'applications@example.com' },
    coachRegistrationRuntime: { mount() {}, close() {} },
    invitationRequestEmailClient: { emails: { async send(payload) { delivered.push(payload); return { data: { id: 'synthetic' } }; } } },
  });
  const server = runtime.app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); runtime.close(); rmSync(root, { recursive: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const submitted = await fetch(`${base}/api/recruitment/invitation-requests`, { method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(request()) });
  assert.equal(submitted.status, 201); assert.equal(delivered.length, 1);
  assert.equal((await (await fetch(`${base}/api/recruitment/status`)).json()).unlocked, false);
  assert.equal((await fetch(`${base}/api/recruitment/applications`, { method: 'POST' })).status, 401);
});

test('signed-out request notifies only Recruitment, returns a receipt, and preserves code approval/application data', async t => {
  const f = await fixture(t); const input = request();
  const { res, body } = await f.post(input);
  assert.equal(res.status, 201); assert.equal(body.status, 'received'); assert.equal(body.requestId, input.requestId);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.deepEqual(f.deliveries[0].payload.to, ['patrick@patch.app']);
  assert.equal(f.deliveries[0].payload.replyTo, input.email);
  assert.ok(f.deliveries[0].payload.text.includes(`LinkedIn profile: ${input.linkedinUrl}`));
  assert.match(f.deliveries[0].payload.text, /If approved, reply to the candidate/);
  assert.match(f.deliveries[0].payload.text, /No invitation code has been issued or disclosed/);
  assert.doesNotMatch(JSON.stringify(body), /password|bearer|provider|candidate@example/);
  const db = new DatabaseSync(f.databasePath);
  assert.deepEqual(db.prepare('SELECT id FROM retained_applications').all().map(row => row.id), ['preserve-me']); db.close();
});

test('closed applications accept next-intake interest without opening recruitment', async t => {
  const f = await fixture(t, { open: false });
  const state = await (await fetch(`${f.base}/status`)).json(); assert.equal(state.acceptingNow, false);
  const { body } = await f.post(request());
  assert.equal(body.intake, 'next'); assert.match(body.message, /next intake/);
  assert.match(f.deliveries[0].payload.text, /applications are not open/);
});

test('concurrent retries, restart and changed-details replay cannot duplicate a notification', async t => {
  const f = await fixture(t); const input = request();
  const results = await Promise.all([f.post(input), f.post(input)]);
  assert.ok(results.every(result => result.res.status === 201)); assert.equal(f.deliveries.length, 1);
  const resumed = f.restart(); const app = express(); resumed.mount(app, { express });
  const s = app.listen(0, '127.0.0.1'); await new Promise(resolve => s.once('listening', resolve));
  const r = await fetch(`http://127.0.0.1:${s.address().port}/api/recruitment/invitation-requests`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(r.status, 201); assert.equal(f.deliveries.length, 1); await new Promise(resolve => s.close(resolve));
  assert.equal((await f.post({ ...input, email: 'different@example.com' })).res.status, 409);
  assert.equal(f.deliveries.length, 1);
});

test('uncertain provider response never claims receipt or sends twice', async t => {
  const f = await fixture(t, { uncertain: true }); const input = request();
  for (let i = 0; i < 2; i++) {
    const { res, body } = await f.post(input);
    assert.equal(res.status, 503); assert.equal(body.ok, false); assert.match(body.message, /notification is not confirmed/);
  }
  assert.equal(f.deliveries.length, 1);
});

test('origin, content type, size, strict fields and email-header injection are rejected', async t => {
  const f = await fixture(t);
  assert.equal((await f.post(request(), { Origin: 'http://other.test' })).res.status, 403);
  assert.equal((await f.post(request(), { 'Content-Type': 'text/plain' })).res.status, 415);
  assert.equal((await f.post({ ...request(), fullName: 'x'.repeat(3000) })).res.status, 413);
  for (const invalid of [{ ...request(), code: 'not-authorised' }, { ...request(), fullName: 'Name\r\nInjected' }, { ...request(), email: 'candidate@example.com,other' }]) {
    assert.equal((await f.post(invalid)).res.status, 400);
  }
  assert.equal(f.deliveries.length, 0);
});

test('LinkedIn validation rejects other sites and credentials, and normalizes copied public profile URLs without fetching them', async t => {
  const f = await fixture(t);
  for (const linkedinUrl of ['https://example.com/in/candidate', 'javascript:alert(1)', 'https://linkedin.com@evil.example/in/candidate', 'https://www.linkedin.com/company/patch/', 'https://name:secret@linkedin.com/in/candidate/']) {
    assert.equal((await f.post({ ...request(), linkedinUrl })).res.status, 400);
  }
  const accepted = await f.post({ ...request(), linkedinUrl: 'www.linkedin.com/in/synthetic-candidate/?tracking=remove#fragment' });
  assert.equal(accepted.res.status, 201);
  assert.match(f.deliveries[0].payload.text, /LinkedIn profile: https:\/\/www.linkedin.com\/in\/synthetic-candidate\/\n/);
  assert.doesNotMatch(f.deliveries[0].payload.text, /tracking=remove|#fragment/);
});

test('missing email configuration fails closed and request rate is bounded', async t => {
  const disabled = await fixture(t, { configured: false });
  assert.equal((await (await fetch(`${disabled.base}/status`)).json()).available, false);
  assert.equal((await disabled.post(request())).res.status, 503); assert.equal(disabled.deliveries.length, 0);
  const f = await fixture(t);
  for (let i = 0; i < 8; i++) assert.equal((await f.post(request())).res.status, 201);
  const limited = await f.post(request()); assert.equal(limited.res.status, 429); assert.ok(limited.res.headers.get('retry-after'));
  assert.equal(f.deliveries.length, 8);
});
