import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';

test('training renders a printable download backed by the original PDF asset', async () => {
  const component = new URL('../src/components/Training.jsx', import.meta.url);
  const { code } = await transformWithEsbuild(readFileSync(component, 'utf8'), component.pathname, {
    loader: 'jsx', format: 'cjs', jsx: 'transform', jsxFactory: 'React.createElement',
  });
  const module = { exports: {} };
  runInNewContext(code, {
    React, module, exports: module.exports,
    require(path) {
      if (path === 'react') return React;
      if (path.endsWith('.css')) return {};
      throw new Error('Unexpected Training dependency ' + path);
    },
  });
  const html = renderToStaticMarkup(React.createElement(module.exports.default));
  const href = html.match(/<a[^>]+href="([^"]+)"[^>]+download=/)?.[1];
  assert.ok(href, 'Training must expose a download link');
  const url = new URL(href);
  assert.equal(url.origin, 'https://www.patch.app');
  assert.ok(html.includes('>' + href + '</span>'), 'The complete download URL is visible');
  const pdf = readFileSync(new URL('../public' + url.pathname, import.meta.url));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(createHash('sha256').update(pdf).digest('hex'),
    'aceac39df93fa169182477603e5806f151c8526c6974e72dd03513be79570224');
  assert.match(html, /Print this one-page guide/);
  assert.match(html, /youtube-nocookie\.com\/embed\/KLXFHB4zVMI/);
});
