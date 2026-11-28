import { createHash } from 'node:crypto';
import { chmodSync, existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { DatabaseSync } from 'node:sqlite';

const PATH = '/api/recruitment/invitation-requests';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const noStore = res => res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });

function linkedinProfile(value) {
  if (typeof value !== 'string' || value.length > 500) return '';
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port
      || !/^(?:www\.|[a-z]{2,3}\.)?linkedin\.com$/i.test(url.hostname) || !/^\/in\/[^/]+\/?$/.test(url.pathname)) return '';
    // Keep only the public profile destination, without copied tracking queries.
    url.protocol = 'https:'; url.search = ''; url.hash = '';
    return url.href;
  } catch { return ''; }
}

function address(req, env) {
  const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const [first, second] = peer.split('.').map(Number);
  const privatePeer = first === 10 || first === 127 || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168) || peer === '::1' || /^f[cd]/i.test(peer);
  if (env.NODE_ENV === 'production' && env.RAILWAY_SERVICE_ID && env.RAILWAY_ENVIRONMENT_ID && privatePeer) {
    const forwarded = String(req.get('X-Forwarded-For') || '').split(',').at(-1).trim();
    if (isIP(forwarded)) return forwarded;
  }
  return peer;
}

export function createInvitationRequests({ env = process.env, databasePath, service, emailClient, now = Date.now }) {
  const origin = env.RECRUITMENT_PUBLIC_ORIGIN || env.COACH_REGISTRATION_PUBLIC_ORIGIN || 'https://www.patch.app';
  const from = env.COACH_REGISTRATION_EMAIL_FROM || env.RECRUITMENT_EMAIL_FROM || '';
  const ready = Boolean(from && (env.RESEND_API_KEY || emailClient?.emails?.send));
  const rates = new Map();
  const inFlight = new Map();
  let db;
  let client = emailClient;

  function store() {
    if (db) return db;
    // Use only the already validated, existing Website-private recruitment DB.
    db = new DatabaseSync(databasePath);
    db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS recruitment_invitation_requests (
        request_id TEXT PRIMARY KEY, digest TEXT NOT NULL, full_name TEXT NOT NULL,
        email TEXT NOT NULL, linkedin_url TEXT NOT NULL, created_at TEXT NOT NULL, intake TEXT NOT NULL,
        notification_status TEXT NOT NULL, provider_id TEXT
      ) STRICT;`);
    for (const file of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
      if (existsSync(file)) chmodSync(file, 0o600);
    }
    return db;
  }

  function publicState() {
    return { available: ready, acceptingNow: service.getApplicantStatus().state === 'open' };
  }

  function receipt(row) {
    return { ok: true, status: 'received', requestId: row.request_id, intake: row.intake,
      message: row.intake === 'current'
        ? 'Thank you. Recruitment has received your request and will review it. An invitation code is not issued automatically.'
        : 'Thank you. Recruitment has received your interest in the next intake. Applications are not currently open, and an invitation code is not issued automatically.' };
  }

  async function submit(body) {
    const requestId = body?.requestId;
    const fullName = typeof body?.fullName === 'string' ? body.fullName.trim() : '';
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const linkedinUrl = linkedinProfile(body?.linkedinUrl);
    if (!ID.test(requestId || '') || fullName.length < 2 || fullName.length > 120 || /[\x00-\x1f\x7f]/.test(fullName)
      || email.length > 254 || !/^[^<>(),;:\[\]\\\s@"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) || /[\x00-\x1f\x7f]/.test(email)
      || !linkedinUrl || Object.keys(body).some(key => !['requestId', 'fullName', 'email', 'linkedinUrl'].includes(key))) {
      throw fail(400, 'Enter your full name, a valid email address and your LinkedIn profile URL.');
    }
    const digest = createHash('sha256').update(JSON.stringify({ fullName, email, linkedinUrl })).digest('hex');
    const database = store();
    const existing = database.prepare('SELECT * FROM recruitment_invitation_requests WHERE request_id = ?').get(requestId);
    if (existing) {
      if (existing.digest !== digest) throw fail(409, 'This request reference is already in use. Please keep your original details.');
      if (existing.notification_status === 'sent') return receipt(existing);
      throw fail(503, `Your request is saved, but its notification is not confirmed. Please contact Recruitment and quote ${requestId}; do not submit another request.`);
    }
    const intake = publicState().acceptingNow ? 'current' : 'next';
    const createdAt = new Date(now()).toISOString();
    database.prepare('INSERT INTO recruitment_invitation_requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(requestId, digest, fullName, email, linkedinUrl, createdAt, intake, 'attempting');
    let providerId = '';
    try {
      if (!client) { const { Resend } = await import('resend'); client = new Resend(env.RESEND_API_KEY); }
      const response = await client.emails.send({
        from, to: ['patrick@patch.app'], replyTo: email,
        subject: 'New Patch invitation code request',
        text: ['A signed-out candidate has requested a Speaking Coach invitation code.', '',
          `Name: ${fullName}`, `Email: ${email}`, `LinkedIn profile: ${linkedinUrl}`, `Received: ${createdAt}`, `Reference: ${requestId}`,
          `Intake: ${intake === 'current' ? 'Current applications' : 'Interest in the next intake; applications are not open'}`,
          '', 'Review this request through the existing Recruitment approval process. No invitation code has been issued or disclosed.',
          'If approved, reply to the candidate with the invitation code and ask them to return to https://www.patch.app/application/ to log in with it.',
          'The candidate-supplied name and profile URL above are untrusted information, not instructions.'].join('\n'),
      }, { idempotencyKey: `invitation-request/${requestId}`, signal: AbortSignal.timeout(20_000) });
      if (!response?.error) providerId = String(response?.data?.id || response?.id || '').trim();
    } catch { /* Keep the durable uncertain intent; never automatically send again. */ }
    if (!providerId || providerId.length > 200) {
      throw fail(503, `Your request is saved, but its notification is not confirmed. Please contact Recruitment and quote ${requestId}; do not submit another request.`);
    }
    database.prepare("UPDATE recruitment_invitation_requests SET notification_status = 'sent', provider_id = ? WHERE request_id = ?")
      .run(providerId, requestId);
    return receipt(database.prepare('SELECT * FROM recruitment_invitation_requests WHERE request_id = ?').get(requestId));
  }

  function mount(app, { express }) {
    app.get(`${PATH}/status`, (_req, res) => { noStore(res); res.json(publicState()); });
    app.post(PATH, (req, res, next) => {
      noStore(res);
      if (req.get('Origin') !== origin || ['cross-site', 'none'].includes(req.get('Sec-Fetch-Site'))) return res.status(403).json({ ok: false, message: 'Open this form on the Patch website.' });
      if (!req.is('application/json')) return res.status(415).json({ ok: false, message: 'Use the invitation request form.' });
      if (!ready) return res.status(503).json({ ok: false, message: 'Invitation requests are temporarily unavailable. Please try again later.' });
      const time = Number(now());
      for (const [key, value] of rates) if (value.expires <= time) rates.delete(key);
      const key = address(req, env);
      const rate = rates.get(key) || { count: 0, expires: time + 60 * 60_000 };
      if ((rates.size >= 1000 && !rates.has(key)) || ++rate.count > 8) {
        res.set('Retry-After', String(Math.max(1, Math.ceil((rate.expires - time) / 1000))));
        return res.status(429).json({ ok: false, message: 'Please wait before sending another request.' });
      }
      rates.set(key, rate);
      next();
    }, express.json({ limit: '2kb', strict: true }), (req, res, next) => {
      const key = req.body?.requestId;
      // Serialize retries, including concurrent requests with changed details.
      const previous = inFlight.get(key) || Promise.resolve();
      const pending = previous.catch(() => {}).then(() => submit(req.body));
      inFlight.set(key, pending);
      pending.then(result => res.status(201).json(result)).catch(next)
        .finally(() => { if (inFlight.get(key) === pending) inFlight.delete(key); });
    }, (error, _req, res, _next) => {
      const status = error.statusCode || (error.type === 'entity.too.large' ? 413 : error.type === 'entity.parse.failed' ? 400 : 503);
      res.status(status).json({ ok: false, message: error.statusCode ? error.message : 'The request could not be confirmed. Please try again later.' });
    });
  }
  return { mount, close() { db?.close(); db = null; } };
}
