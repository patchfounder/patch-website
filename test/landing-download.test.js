import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformWithEsbuild } from 'vite';

const readSource = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('landing download links use the published App Store listing without a popup', () => {
  const appStoreSource = readSource('src/app-store.js');
  const appSource = readSource('src/App.jsx');
  const stylesSource = readSource('src/styles.css');
  const linkSources = [
    'src/components/Header.jsx',
    'src/components/Hero.jsx',
    'src/components/Pricing.jsx',
    'src/components/Footer.jsx',
  ].map(readSource).join('\n');

  assert.match(appStoreSource, /https:\/\/apps\.apple\.com\/app\/id6806283919/);
  assert.equal((linkSources.match(/href=\{APP_STORE_URL\}/g) || []).length, 5);
  assert.doesNotMatch(`${appSource}\n${linkSources}`, /onDownloadClick|href="#download"/);
  assert.doesNotMatch(appSource, /download-modal|openDownloadModal|isDownloadModalOpen/);
  assert.doesNotMatch(stylesSource, /\.download-modal|\.download-phone-/);
});

test('footer Website links always return to the canonical Patch domain', () => {
  const footerSource = readSource('src/components/Footer.jsx');
  const expectedLinks = [
    'https://www.patch.app/#top',
    'https://www.patch.app/#product',
    'https://www.patch.app/#pricing',
    'https://www.patch.app/#testimonials',
    'https://www.patch.app/#firms',
  ];

  for (const href of expectedLinks) {
    assert.ok(footerSource.includes(`href="${href}"`));
  }
  assert.equal(
    (footerSource.match(/href="https:\/\/www\.patch\.app\/legal\/"/g) || []).length,
    2,
  );
  assert.doesNotMatch(footerSource, /href="(?:#(?:top|product|pricing|testimonials|firms)|\/legal)"/);
});

test('landing page scrolls to a linked section after it mounts', async () => {
  const source = new URL('../src/App.jsx', import.meta.url);
  const { code } = await transformWithEsbuild(readSource('src/App.jsx'), source.pathname, {
    loader: 'jsx', format: 'cjs', jsx: 'transform', jsxFactory: 'element', jsxFragment: 'Fragment',
  });
  const sections = ['top', 'product', 'pricing', 'testimonials', 'firms'];

  for (const hash of [...sections.map(id => `#${id}`), '', '#missing']) {
    const effects = [];
    const scrolls = [];
    const module = { exports: {} };
    runInNewContext(code, {
      module, exports: module.exports, element() {}, Fragment: 'fragment',
      require: name => (name === 'react' ? { useEffect: effect => effects.push(effect) } : () => {}),
      window: { location: { hash } },
      document: {
        getElementById: id => sections.includes(id)
          ? { scrollIntoView: ({ behavior }) => scrolls.push([id, behavior]) }
          : null,
      },
    });

    module.exports.default();
    assert.deepEqual(scrolls, []);
    effects.forEach(effect => effect());
    const id = hash.slice(1);
    assert.deepEqual(scrolls, sections.includes(id) ? [[id, 'instant']] : []);
  }
});
