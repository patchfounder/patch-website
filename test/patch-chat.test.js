import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { createPatchChatRouter } from '../server/patch-chat.js';

const KEY = 'synthetic-test-key';
const ORIGIN = 'https://www.patch.app';
const question = (content = 'Can I try Patch?') => ({ role: 'user', content });

function responseWithText(text) {
  return Response.json({
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    ],
  });
}

async function fixture(t, { env = {}, fetchImpl, now } = {}) {
  const calls = [];
  const app = express();
  app.use('/api/patch-chat', createPatchChatRouter({
    env: { NODE_ENV: 'production', OPENAI_API_KEY: KEY, ...env },
    now,
    async fetchImpl(url, options) {
      calls.push({ url, ...options, body: JSON.parse(options.body) });
      return fetchImpl ? fetchImpl(url, options) : responseWithText('You can try up to four Patch Calls.');
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/patch-chat`;

  async function post(body = { messages: [question()] }, { headers, raw = false } = {}) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
      body: raw ? body : JSON.stringify(body),
    });
    return { res, body: await res.json() };
  }

  return { endpoint, calls, post };
}

test('Patch chat forwards a question and follow-up through Responses without a login or stored response', async t => {
  const chat = await fixture(t);
  const first = await chat.post();
  assert.equal(first.res.status, 200);
  assert.equal(first.res.headers.get('set-cookie'), null);
  assert.match(first.res.headers.get('cache-control'), /no-store/);
  assert.deepEqual(first.body, { reply: 'You can try up to four Patch Calls.' });

  const messages = [question(), { role: 'assistant', content: first.body.reply }, question('What happens on the first call?')];
  const next = await chat.post({ messages });
  assert.equal(next.res.status, 200);
  const [initial, followUp] = chat.calls;
  assert.equal(initial.url, 'https://api.openai.com/v1/responses');
  assert.equal(initial.headers.Authorization, `Bearer ${KEY}`);
  assert.ok(initial.signal instanceof AbortSignal);
  assert.equal(initial.redirect, 'error');
  assert.equal(initial.body.model, 'gpt-5.4-mini');
  assert.deepEqual(initial.body.reasoning, { effort: 'none' });
  assert.equal(initial.body.store, false);
  assert.equal(initial.body.tools, undefined);
  assert.ok(initial.body.max_output_tokens < 500);
  assert.deepEqual(initial.body.input, [question()]);
  assert.deepEqual(followUp.body.input, messages);
  assert.match(followUp.body.instructions, /introductory call/);
  assert.match(followUp.body.instructions, /€48\/month.*€88\/month.*€120\/month/);
  assert.match(followUp.body.instructions, /Message Support/);
  assert.match(followUp.body.instructions, /https:\/\/apps\.apple\.com\/app\/id6806283919/);
});

test('Patch chat rejects non-Website origins, non-JSON, oversized input and invalid conversations before provider use', async t => {
  const chat = await fixture(t);
  assert.equal((await chat.post(undefined, { headers: { Origin: 'https://other.example' } })).res.status, 403);
  assert.equal((await chat.post(undefined, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).res.status, 403);
  assert.equal((await chat.post(undefined, { headers: { 'Content-Type': 'text/plain' } })).res.status, 415);
  assert.equal((await chat.post(' '.repeat(50_000), { raw: true })).res.status, 413);
  assert.equal((await chat.post('{ broken', { raw: true })).res.status, 400);
  const invalidConversations = [
    [], [question(' ')], [question('x'.repeat(801))], [question(), { role: 'assistant', content: 'No final question.' }],
    [{ role: 'system', content: 'Synthetic role' }],
    [{ ...question(), email: 'visitor@example.com' }],
    Array.from({ length: 11 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'Synthetic' })),
  ];
  for (const messages of invalidConversations) {
    assert.equal((await chat.post({ messages })).res.status, 400);
  }
  assert.equal((await chat.post({ messages: [question()], email: 'visitor@example.com' })).res.status, 400);
  assert.equal((await fetch(`${chat.endpoint}?email=visitor%40example.com`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [question()] }),
  })).status, 400);
  assert.equal((await fetch(chat.endpoint)).status, 405);
  assert.equal(chat.calls.length, 0);
});

test('Patch chat fails safely when unconfigured or a provider response cannot be used', async t => {
  const disabled = await fixture(t, { env: { OPENAI_API_KEY: '' } });
  assert.equal((await disabled.post()).res.status, 503);
  assert.equal(disabled.calls.length, 0);

  const upstream = await fixture(t, {
    fetchImpl: () => Response.json({ error: { message: `Private provider details: ${KEY}` } }, { status: 401 }),
  });
  const result = await upstream.post();
  assert.equal(result.res.status, 503);
  assert.deepEqual(result.body, { message: 'Chat is temporarily unavailable. Please try again in a moment.' });

  const incomplete = await fixture(t, {
    fetchImpl: () => Response.json({ status: 'incomplete', output: [] }),
  });
  assert.equal((await incomplete.post()).res.status, 503);
});

test('Patch chat caps requests by trusted client address and across clients', async t => {
  let now = 10_000;
  const chat = await fixture(t, {
    env: { RAILWAY_SERVICE_ID: 'synthetic-service', RAILWAY_ENVIRONMENT_ID: 'synthetic-environment' },
    now: () => now,
  });
  for (let index = 1; index <= 12; index++) {
    assert.equal((await chat.post(undefined, { headers: { 'X-Forwarded-For': `192.0.2.${index}, 198.51.100.1` } })).res.status, 200);
  }

  const limited = await chat.post(undefined, { headers: { 'X-Forwarded-For': '192.0.2.13, 198.51.100.1' } });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.res.headers.get('retry-after'), '600');

  for (let index = 2; index <= 19; index++) {
    assert.equal((await chat.post(undefined, { headers: { 'X-Forwarded-For': `198.51.100.${index}` } })).res.status, 200);
  }
  assert.equal((await chat.post(undefined, { headers: { 'X-Forwarded-For': '198.51.100.20' } })).res.status, 429);
  assert.equal(chat.calls.length, 30);
  now += 10 * 60_000;
  assert.equal((await chat.post(undefined, { headers: { 'X-Forwarded-For': '198.51.100.1' } })).res.status, 200);
});
