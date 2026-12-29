import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';
import * as invitationCode from '../src/recruitment-invitation-code.js';

async function compile(name) {
  const source = new URL(`../src/components/${name}.jsx`, import.meta.url);
  const { code } = await transformWithEsbuild(readFileSync(source, 'utf8'), source.pathname, {
    loader: 'jsx', format: 'cjs', jsx: 'transform', jsxFactory: 'element', jsxFragment: 'Fragment',
  });
  return code;
}

function AudioPlayer() { return null; }
function VoiceRecorder() { return null; }

function component(code, bindings = {}) {
  const module = { exports: {} };
  runInNewContext(code, {
    module, exports: module.exports, URL, FormData,
    element: React.createElement, Fragment: React.Fragment,
    require(name) {
      if (name === 'react') return bindings.react || React;
      if (name === './PatchAudioPlayer.jsx') return { __esModule: true, default: AudioPlayer };
      if (name === './PatchVoiceRecorder.jsx') return { __esModule: true, default: VoiceRecorder };
      if (name === '../recruitment-invitation-code.js') return invitationCode;
      throw new Error(`Unexpected import: ${name}`);
    },
    ...bindings,
  });
  return module.exports.default;
}

function nodes(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.children, predicate)];
}

async function applicationForm() {
  const slots = [];
  const uploads = [];
  const success = [];
  let index;
  class SyntheticRequest extends EventTarget {
    upload = new EventTarget();
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send(body) { uploads.push({ request: this, body }); }
  }
  const renderForm = component(await compile('CoachSubmissionSection'), {
    react: {
      useState(initial) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = initial;
        return [slots[slot], next => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
      },
      useRef(initial) {
        const slot = index++;
        return slots[slot] ||= { current: initial };
      },
      useEffect() {},
    },
    element: (type, props, ...children) => ({ type, props: props || {}, children }),
    XMLHttpRequest: SyntheticRequest,
    window: { requestAnimationFrame() {} },
  });
  const render = () => {
    index = 0;
    return renderForm({ onSuccess: value => success.push(value) });
  };
  const setField = (name, value) => {
    nodes(render(), node => node.props?.name === name)[0].props.onChange({ target: { value } });
  };
  setField('fullName', 'Synthetic Applicant');
  setField('email', 'synthetic@example.test');
  setField('linkedin', 'linkedin.com/in/synthetic');
  nodes(render(), node => node.type === VoiceRecorder)[0].props.onRecordingChange({
    blob: new Blob(['synthetic audio'], { type: 'audio/webm' }),
    fileName: 'synthetic.webm', durationMs: 1500,
  });
  return {
    render, setField, uploads, success,
    review() {
      nodes(render(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    },
    confirm() {
      nodes(render(), node => node.props?.type === 'checkbox')[0].props.onChange({ target: { checked: true } });
    },
    submit() {
      const button = nodes(render(), node => node.type === 'button' && node.children.includes('Submit application'))[0];
      assert.equal(button.props.disabled, false);
      button.props.onClick();
    },
  };
}

test('application review corrects an invalid code and keeps the canonical code on an upload retry', async () => {
  const form = await applicationForm();
  form.setField('invitationCode', 'not a code');
  form.review();
  const invalidInput = nodes(form.render(), node => node.props?.name === 'invitationCode')[0];
  assert.equal(invalidInput.props['aria-invalid'], true);
  assert.equal(form.uploads.length, 0);

  form.setField('invitationCode', ' c o45 ');
  form.review();
  assert.equal(
    nodes(form.render(), node => node.type === 'dd' && node.children.includes('C045')).length,
    1,
  );
  form.confirm();
  form.submit();
  form.uploads[0].request.dispatchEvent(new Event('error'));
  form.submit();

  assert.equal(form.uploads.length, 2);
  for (const { request, body } of form.uploads) {
    assert.equal(request.url, '/api/recruitment/applications');
    assert.equal(request.method, 'POST');
    assert.equal(request.withCredentials, true);
    assert.equal(body.get('invitationCode'), 'C045');
    assert.equal(body.get('audio').name, 'synthetic.webm');
  }
  form.uploads[1].request.status = 201;
  form.uploads[1].request.responseText = '{"application":{"applicationId":"synthetic-application"}}';
  form.uploads[1].request.dispatchEvent(new Event('load'));
  assert.equal(form.success[0].applicationId, 'synthetic-application');
});

test('application submission without an invitation code keeps the current request shape', async () => {
  const form = await applicationForm();
  const input = nodes(form.render(), node => node.props?.name === 'invitationCode')[0];
  assert.equal(input.props.required, undefined);
  form.review();
  assert.equal(nodes(form.render(), node => node.type === 'dt' && node.children.includes('Invitation code')).length, 0);
  form.confirm();
  form.submit();
  assert.deepEqual(
    [...form.uploads[0].body.keys()],
    ['fullName', 'email', 'linkedin', 'audio', 'audioDurationMs'],
  );
});

test('authenticated pending and processed review views display the stored code when present', async () => {
  const [queue, history] = await Promise.all(['AssessmentQueue', 'AssessmentHistory'].map(compile));
  const Queue = component(queue);
  const History = component(history);
  const record = {
    applicationId: 'synthetic-application', fullName: 'Synthetic Applicant',
    email: 'synthetic@example.test', decision: 'pass', invitationCode: 'C045',
  };
  for (const [View, recordProps] of [
    [Queue, application => ({ application })],
    [History, application => ({ currentItems: [application] })],
  ]) {
    const render = application => renderToStaticMarkup(React.createElement(View, recordProps(application)));
    assert.match(render(record), /<dt>Invitation code<\/dt><dd>C045<\/dd>/);
    assert.doesNotMatch(render({ ...record, invitationCode: '' }), /<dt>Invitation code<\/dt>/);
  }
  const historyMarkup = renderToStaticMarkup(React.createElement(History, { currentItems: [record] }));
  assert.match(historyMarkup, /<dt>Application ID<\/dt>/);
  assert.ok(historyMarkup.includes(record.applicationId));
});
