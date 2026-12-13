import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';

const listing = 'https://apps.apple.com/gb/app/patch/id6806283919';

// Render the actual component tree, including every mapped pricing card.
// Inspect anchor props too, since server HTML omits click handlers.
async function renderPage(file) {
  const links = [];
  function element(type, props, ...children) {
    if (type === 'a') links.push(props);
    return React.createElement(type, props, ...children);
  }

  async function load(url) {
    const source = readFileSync(url, 'utf8');
    const { code } = await transformWithEsbuild(source, url.pathname, {
      loader: 'jsx', format: 'cjs', jsx: 'transform', jsxFactory: 'element', jsxFragment: 'Fragment',
    });
    const modules = new Map([['react', React]]);
    for (const [, path] of source.matchAll(/from ['"](.+?\.jsx)['"]/g)) {
      modules.set(path, await load(new URL(path, url)));
    }
    const module = { exports: {} };
    runInNewContext(code, {
      module, exports: module.exports, element, Fragment: React.Fragment,
      require(path) {
        if (path.endsWith('.css')) return {};
        assert.ok(modules.has(path), 'Unexpected dependency ' + path);
        return modules.get(path);
      },
    });
    return module.exports;
  }

  const page = await load(new URL('../src/' + file, import.meta.url));
  const html = renderToStaticMarkup(React.createElement(page.default));
  return { html, links };
}

test('all seven homepage download links open the UK App Store listing directly', async () => {
  const { html, links } = await renderPage('App.jsx');
  const downloads = links.filter(link => link.href === listing);
  assert.deepEqual(downloads.map(link => link.className || '').sort(), [
    '', 'button button-primary', 'nav-cta', 'nav-cta hero-download-cta',
    'pricing-cta', 'pricing-cta', 'pricing-cta',
  ]);
  assert.equal(html.split('href="' + listing + '"').length - 1, 7);
  assert.doesNotMatch(html, /href="#download"|download-modal/);
  for (const link of downloads) assert.equal(link.onClick, undefined);
});

test('shared navigation does not introduce store links on application or legal pages', async () => {
  for (const file of ['components/Application.jsx', 'components/Legal.jsx']) {
    const { links } = await renderPage(file);
    assert.ok(!links.some(link => link.href === listing));
    if (file.includes('Legal')) assert.ok(links.some(link => link.href === '#download'));
  }
});
