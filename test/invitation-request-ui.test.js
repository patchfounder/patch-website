import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { transformWithEsbuild } from 'vite';

const source = new URL('../src/components/CoachPasswordGate.jsx', import.meta.url);
const { code } = await transformWithEsbuild(readFileSync(source, 'utf8'), source.pathname, {
  loader: 'jsx', format: 'cjs', jsx: 'transform', jsxFactory: 'element', sourcemap: false, tsconfigRaw: '{}',
});
function nodes(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  return [...(predicate(tree) ? [tree] : []), ...(tree.children || []).flatMap(node => nodes(node, predicate))];
}
const text = tree => tree == null ? '' : typeof tree !== 'object' ? String(tree) : (tree.children || []).map(text).join(' ');
function harness({ requestForm = false, gateState = 'locked', fetch = async () => assert.fail('Unexpected request') } = {}) {
  const slots = []; let cursor = 0;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, fetch, AbortController, setTimeout, clearTimeout,
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    require() { return {
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = !requestForm && i === 0 ? gateState : initial;
        return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
      useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
      useEffect() {},
    }; },
    element(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter(child => child !== false && child != null) }; },
  });
  return { render() { cursor = 0; return requestForm ? module.exports.InvitationCodeRequest({ gateState, onBack() {} }) : module.exports.default({}); } };
}

test('signed-out candidates can open the request form without entering a code, including closed/unavailable states', () => {
  for (const gateState of ['locked', 'closed', 'not_open', 'error', 'unavailable']) {
    const page = harness({ gateState }); let tree = page.render();
    assert.match(text(tree), /Don’t have an invitation code\?/);
    const link = nodes(tree, n => n.type === 'button' && text(n) === 'Request one here.')[0];
    assert.equal(link.props.type, 'button'); assert.equal(Boolean(link.props.disabled), false);
    link.props.onClick(); tree = page.render();
    assert.equal(nodes(tree, n => n.type?.name === 'InvitationCodeRequest').length, 1);
    assert.equal(nodes(tree, n => n.type === 'input' && n.props.name === 'password').length, 0);
  }
});

test('request form sends the review details/reference and shows the actual successful receipt', async () => {
  let sent;
  const page = harness({ requestForm: true, fetch: async (url, options) => {
    sent = { url, body: JSON.parse(options.body) };
    return { ok: true, json: async () => ({ ok: true, status: 'received', requestId: sent.body.requestId,
      message: 'Recruitment has received your request.' }) };
  } });
  let tree = page.render();
  nodes(tree, n => n.props.name === 'fullName')[0].props.onChange({ target: { value: 'Synthetic Candidate' } });
  nodes(tree, n => n.props.name === 'linkedinUrl')[0].props.onChange({ target: { value: 'https://www.linkedin.com/in/synthetic-candidate/' } });
  nodes(tree, n => n.props.name === 'email')[0].props.onChange({ target: { value: 'candidate@example.com' } });
  tree = page.render(); await tree.props.onSubmit({ preventDefault() {} }); tree = page.render();
  assert.deepEqual(Object.keys(sent.body).sort(), ['email', 'fullName', 'linkedinUrl', 'requestId']);
  assert.equal(sent.url, '/api/recruitment/invitation-requests');
  assert.match(text(tree), /Request received/); assert.match(text(tree), /Recruitment has received your request/);
  assert.equal(nodes(tree, n => n.type === 'input').length, 0);
});

test('closed-state form clearly registers next-intake interest and failed sends never show success', async () => {
  const page = harness({ requestForm: true, gateState: 'closed', fetch: async () => ({ ok: false, status: 503,
    json: async () => ({ ok: false, message: 'Notification not confirmed.' }) }) });
  let tree = page.render(); assert.match(text(tree), /next intake/); assert.match(text(tree), /Register interest/);
  nodes(tree, n => n.props.name === 'fullName')[0].props.onChange({ target: { value: 'Synthetic Candidate' } });
  nodes(tree, n => n.props.name === 'linkedinUrl')[0].props.onChange({ target: { value: 'https://www.linkedin.com/in/synthetic-candidate/' } });
  nodes(tree, n => n.props.name === 'email')[0].props.onChange({ target: { value: 'candidate@example.com' } });
  tree = page.render(); await tree.props.onSubmit({ preventDefault() {} }); tree = page.render();
  assert.doesNotMatch(text(tree), /Request received/); assert.match(text(tree), /Notification not confirmed/);
  assert.ok(nodes(tree, n => n.type === 'input').every(n => n.props.disabled));
});
