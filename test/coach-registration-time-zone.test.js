import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import { isCoachRegistrationTimeZone } from '../public/coach-registration/time-zone.js';

const source = readFileSync(new URL('../public/coach-registration/registration.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/coach-registration/index.html', import.meta.url), 'utf8');

// An in-memory event/DOM stub, not a browser. No real network or registration.
function fixture({ detected = 'Asia/Phnom_Penh', existing = '' } = {}) {
  class Element {
    constructor() {
      this.value = ''; this.checked = false; this.hidden = false; this.children = [];
      this.listeners = {}; this.dataset = {}; this.classList = { add() {}, remove() {}, toggle() {} };
    }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    setAttribute() {}
    setCustomValidity(message) { this.validationMessage = message; }
    focus() {}
    querySelector() { return new Element(); }
    querySelectorAll() { return []; }
  }
  const nodes = new Map();
  const node = (selector) => { if (!nodes.has(selector)) nodes.set(selector, new Element()); return nodes.get(selector); };
  const form = node('#registration-form');
  form.elements = Object.fromEntries(['firstName', 'surname', 'email', 'phone', 'linkedin', 'workingTimeZone', 'timeZoneConfirmed'].map(name => [name, new Element()]));
  Object.entries({ firstName: 'Synthetic', surname: 'Coach', email: 'synthetic@example.test', phone: '+855 00 000000', linkedin: 'https://example.test/profile', workingTimeZone: existing }).forEach(([name, value]) => { form.elements[name].value = value; });
  form.querySelectorAll = () => Object.values(form.elements);
  form.reportValidity = () => Object.entries(form.elements).every(([name, field]) => !field.validationMessage && (name === 'timeZoneConfirmed' ? field.checked : Boolean(field.value)));
  const posts = [];
  const storage = new Map();
  const context = vm.createContext({
    document: { querySelector: node, createElement: () => new Element() },
    window: { scrollTo() {} },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    Intl, URL, TextEncoder, Uint8Array, FormData, AbortController, setTimeout, clearTimeout,
    crypto: webcrypto,
    isCoachRegistrationTimeZone, detectedCoachTimeZone: () => detected,
    fetch: async (url, options) => {
      if (options?.method === 'POST') {
        assert.equal(url, '/api/coach-registration');
        posts.push(options.body);
        return { ok: true, json: async () => ({ ok: true, status: 'registered', coachId: 'C-SYNTHETIC' }) };
      }
      assert.equal(url, '/api/coach-registration/status');
      return { ok: true, json: async () => ({ ready: true }) };
    },
  });
  vm.runInContext(source.replace(/^import .*\n/, ''), context);
  return {
    node, form, posts,
    async ready() { await new Promise(resolve => setImmediate(resolve)); },
    toggleMonday() { node('#availability-days').listeners.click({ target: { closest: () => ({ dataset: { action: 'toggle', day: '0' } }) } }); },
    submit() { form.listeners.submit({ preventDefault() {} }); },
    changeZone(zone) { form.elements.workingTimeZone.value = zone; form.listeners.input({ target: form.elements.workingTimeZone }); },
    create: () => node('#create-account').listeners.click(),
  };
}

test('registration requires a zone and separate confirmation, with no checkbox preselection', () => {
  assert.match(html, /<input name="workingTimeZone"[^>]*required/);
  assert.match(html, /<input type="checkbox" name="timeZoneConfirmed"[^>]*required/);
  assert.doesNotMatch(html.match(/<input type="checkbox" name="timeZoneConfirmed"[^>]*>/)[0], /\bchecked\b/);
  assert.doesNotMatch(html, /London time|GMT \/ BST/);
});

test('a detected default still needs Coach confirmation, and an existing valid value is retained', async () => {
  const detected = fixture();
  await detected.ready();
  assert.equal(detected.form.elements.workingTimeZone.value, 'Asia/Phnom_Penh');
  assert.equal(detected.form.elements.timeZoneConfirmed.checked, false);
  detected.toggleMonday();
  detected.submit();
  assert.equal(detected.node('#review-time-zone').textContent, undefined);
  assert.equal(detected.posts.length, 0);
  const existing = fixture({ existing: 'America/New_York' });
  await existing.ready();
  assert.equal(existing.form.elements.workingTimeZone.value, 'America/New_York');
});

test('review and submission retain the confirmed zone; changing it removes the confirmation', async () => {
  for (const zone of ['Europe/London', 'Asia/Phnom_Penh']) {
    const f = fixture({ detected: zone });
    await f.ready();
    f.toggleMonday();
    f.form.elements.timeZoneConfirmed.checked = true;
    f.submit();
    assert.equal(f.node('#review-time-zone').textContent, zone);
    assert.equal(f.node('#availability-time-zone').textContent, zone);
    await f.create();
    assert.equal(f.posts.length, 1);
    assert.equal(f.posts[0].get('workingTimeZone'), zone);
    assert.equal(f.posts[0].get('timeZoneConfirmed'), 'true');
    assert.deepEqual(JSON.parse(f.posts[0].get('availability')), [{ day: 'Monday', slots: [{ start: '09:00', end: '17:00' }] }]);
  }
  const changed = fixture();
  await changed.ready();
  changed.form.elements.timeZoneConfirmed.checked = true;
  changed.changeZone('Europe/London');
  assert.equal(changed.form.elements.timeZoneConfirmed.checked, false);
});

test('an invalid zone blocks review even if its confirmation box was checked', async () => {
  const f = fixture();
  await f.ready();
  f.toggleMonday();
  f.changeZone('UTC+7');
  f.form.elements.timeZoneConfirmed.checked = true;
  f.submit();
  assert.match(f.form.elements.workingTimeZone.validationMessage, /named time zone/);
  assert.equal(f.node('#review-time-zone').textContent, undefined);
  assert.equal(f.posts.length, 0);
});

test('detection never silently substitutes a fixed-offset default when no named location is available', () => {
  const helper = readFileSync(new URL('../public/coach-registration/time-zone.js', import.meta.url), 'utf8').replaceAll('export function ', 'function ');
  for (const [detected, expected] of [['UTC', ''], [undefined, ''], ['Asia/Phnom_Penh', 'Asia/Phnom_Penh']]) {
    const context = vm.createContext({ Intl: { DateTimeFormat: function (_locale, options) {
      return options ? new Intl.DateTimeFormat('en-GB', options) : { resolvedOptions: () => ({ timeZone: detected }) };
    } } });
    vm.runInContext(helper, context);
    assert.equal(context.detectedCoachTimeZone(), expected);
  }
});
