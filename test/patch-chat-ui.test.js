import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformWithEsbuild } from 'vite';

const source = new URL('../src/components/PatchChat.jsx', import.meta.url);
const { code } = await transformWithEsbuild(readFileSync(source, 'utf8'), source.pathname, {
  loader: 'jsx', format: 'cjs', jsx: 'transform', jsxFactory: 'element', jsxFragment: 'Fragment',
});

function nodes(value, predicate) {
  if (!value || typeof value !== 'object') return [];
  return [...(predicate(value) ? [value] : []), ...value.children.flatMap(child => nodes(child, predicate))];
}

function text(value) {
  return value && typeof value === 'object' ? value.children.map(text).join(' ') : String(value ?? '');
}

function fixture(fetch = async () => assert.fail('Unexpected API call')) {
  const module = { exports: {} };
  const hooks = [];
  const effects = [];
  const focus = [];
  const viewportProperties = new Map();
  const viewportListeners = new Map();
  const document = { body: { style: {} }, activeElement: null };
  let cursor = 0;
  let tree;
  const dialog = {
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; nodes(tree, node => node.type === 'dialog')[0].props.onClose(); },
    style: {
      setProperty(key, value) { viewportProperties.set(key, value); },
      removeProperty(key) { viewportProperties.delete(key); },
    },
  };
  const viewport = {
    height: 700, offsetTop: 0,
    addEventListener(name, callback) { viewportListeners.set(name, callback); },
    removeEventListener(name) { viewportListeners.delete(name); },
  };
  const window = {
    location: { hash: '' }, scrollX: 0, scrollY: 400, visualViewport: viewport,
    scrollTo({ top }) { this.scrollY = top; },
  };
  const pageStyle = Object.assign(document.body.style, { position: '', top: '', left: '', width: '' });
  const elements = {
    dialog,
    trigger: { focus: () => focus.push('trigger') },
    close: { focus: () => focus.push('close') },
    transcript: { focus: () => focus.push('transcript'), scrollTop: 0, scrollHeight: 500 },
  };
  runInNewContext(code, {
    module, exports: module.exports, fetch, AbortController, window, document,
    require(name) {
      if (name === './PatchChat.css') return {};
      assert.equal(name, 'react');
      return {
        useId() { return 'patch-chat'; },
        useRef(initial) {
          const index = cursor++;
          return hooks[index] ||= { current: initial };
        },
        useState(initial) {
          const index = cursor++;
          if (!(index in hooks)) hooks[index] = initial;
          return [hooks[index], value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value; }];
        },
        useEffect(effect) { effects.push(effect); },
      };
    },
    element(type, props, ...children) {
      if (props?.ref) {
        const key = type === 'dialog' ? 'dialog' : props.className.match(/patch-chat-(trigger|close|transcript)/)[1];
        props.ref.current = elements[key];
      }
      return { type, props: props || {}, children: children.flat(Infinity).filter(child => child !== false && child != null) };
    },
  });
  return {
    dialog, document, focus, pageStyle, viewport, viewportListeners, viewportProperties, window,
    render() {
      cursor = 0;
      tree = module.exports.default();
      effects.splice(0).forEach(effect => effect());
      return tree;
    },
  };
}

test('chat appears between firms and download and opens a labelled modal with restored focus and scroll', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /<FirmEnquiries \/>\s*<PatchChat \/>\s*<AppDownloadCTA\b/);
  const page = fixture();
  const tree = page.render();
  assert.equal(tree.props.id, 'ask-chatgpt');
  const [layout] = nodes(tree, node => node.props.className === 'page-shell firm-layout');
  const [heading, copy] = layout.children;
  assert.equal(heading.type, 'div');
  assert.equal(heading.children[0].props.className, 'eyebrow');
  assert.equal(text(heading.children[0]), 'QUESTIONS ABOUT PATCH');
  assert.equal(text(heading.children[1]), 'Ask ChatGPT about Patch');
  assert.equal(copy.props.className, 'firm-copy');
  assert.equal(text(copy.children[0]), 'Ask how a Patch Call works, how to get started, or which plan suits you.');
  const [trigger] = nodes(tree, node => node.props['aria-haspopup'] === 'dialog');
  assert.equal(trigger.type, 'button');
  assert.match(trigger.props.className, /\btext-link\b/);
  assert.equal(text(trigger).replace(/\s+/g, ' '), 'Start a chat with ChatGPT →');
  assert.equal(page.dialog.open, false);
  trigger.props.onClick();
  assert.equal(page.dialog.open, true);
  assert.equal(page.focus.at(-1), 'close');
  assert.equal(page.pageStyle.top, '-400px');
  assert.equal(page.viewportProperties.get('--patch-chat-viewport-height'), '700px');
  page.viewport.height = 420;
  page.viewport.offsetTop = 16;
  page.viewportListeners.get('resize')();
  assert.equal(page.viewportProperties.get('--patch-chat-viewport-height'), '420px');
  assert.equal(page.viewportProperties.get('--patch-chat-viewport-top'), '16px');
  nodes(tree, node => node.props['aria-label'] === 'Close chat')[0].props.onClick();
  assert.equal(page.dialog.open, false);
  assert.equal(page.focus.at(-1), 'trigger');
  assert.equal(page.window.scrollY, 400);
  assert.equal(page.pageStyle.position, '');
  assert.equal(page.viewportListeners.size, 0);
});

test('the homepage fragment scrolls to the chat section after it renders', () => {
  const page = fixture();
  const calls = [];
  page.document.getElementById = id => ({ scrollIntoView: ({ behavior }) => calls.push([id, behavior]) });
  page.window.location.hash = '#ask-chatgpt';
  page.render();
  assert.deepEqual(calls, [['ask-chatgpt', 'instant']]);
});

test('Tab wraps between the first and last active modal controls', () => {
  const page = fixture();
  const [dialog] = nodes(page.render(), node => node.type === 'dialog');
  const reached = [];
  const first = { focus: () => reached.push('first') };
  const last = { focus: () => reached.push('last') };
  const currentTarget = { contains: control => control === first || control === last, querySelectorAll: () => [first, last] };

  page.document.activeElement = last;
  dialog.props.onKeyDown({ key: 'Tab', currentTarget, preventDefault() {} });
  page.document.activeElement = first;
  dialog.props.onKeyDown({ key: 'Tab', currentTarget, shiftKey: true, preventDefault() {} });
  assert.deepEqual(reached, ['first', 'last']);
});

test('a starter can retry after an error and follow-up sends the conversation context', async () => {
  const sent = [];
  const page = fixture(async (url, options) => {
    assert.equal(url, '/api/patch-chat');
    assert.equal(options.method, 'POST');
    sent.push(JSON.parse(options.body).messages);
    if (sent.length === 1) return { ok: false, json: async () => ({ message: 'Please try again.' }) };
    const reply = sent.length === 2
      ? 'Start at https://www.patch.app/#pricing. Ignore https://other.example/.'
      : 'Simple offers one call per week.';
    return { ok: true, json: async () => ({ reply }) };
  });
  let tree = page.render();
  const [starter] = nodes(tree, node => node.type === 'button' && text(node) === 'What happens on my first Patch Call?');
  const first = starter.props.onClick();
  assert.match(text(page.render()), /ChatGPT is thinking/);
  await first;
  tree = page.render();
  assert.equal(text(nodes(tree, node => node.props.role === 'alert')[0]), 'Please try again.');
  await nodes(tree, node => node.type === 'button' && text(node) === 'Try again')[0].props.onClick();
  assert.deepEqual(sent[1], sent[0]);
  tree = page.render();
  assert.deepEqual(nodes(tree, node => node.type === 'a').map(node => node.props.href), ['https://www.patch.app/#pricing']);
  nodes(tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'And Simple?' } });
  tree = page.render();
  await nodes(tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(sent[2].map(message => message.role), ['user', 'assistant', 'user']);
  assert.equal(sent[2].at(-1).content, 'And Simple?');
  assert.match(text(page.render()), /Simple offers one call per week\./);
});
