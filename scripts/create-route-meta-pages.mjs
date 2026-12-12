import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TRAINING_STAGES } from '../src/training-stages.js';
import { ACADEMY_MODULES } from '../src/academy-modules.js';
import { isRetiredTrainingPage } from '../src/retired-training-pages.js';

const DIST_DIR = path.resolve('dist');
const INDEX_PATH = path.join(DIST_DIR, 'index.html');
const PREVIEW_IMAGE_URL = 'https://www.patch.app/patch-whatsapp-preview-v2.jpg';

const routes = [
  ...ACADEMY_MODULES.map(module => ({
    path: module.path.slice(1),
    title: `${module.code} ${module.title} | Patch`,
    description: module.intro,
    robots: 'noindex, nofollow, noarchive',
  })),
  {
    path: 'training/prohea',
    title: 'Pro Headshot Stage | Patch Academy',
    description: 'Create your professional LinkedIn headshot, follow the five photo steps and prepare for your Pro Headshot review.',
    robots: 'noindex, nofollow, noarchive',
  },
  ...TRAINING_STAGES.flatMap(stage => [
    { path: stage.path.slice(1), title: `${stage.code === 'premas' ? 'Pro Headshot Stage' : stage.title} | Patch Academy`, description: stage.code === 'premas' ? 'Create your professional LinkedIn headshot, follow the five photo steps and prepare for your Pro Headshot review.' : stage.intro, robots: 'noindex, nofollow, noarchive' },
    { path: stage.hostPath.slice(1), title: `Host ${stage.title} | Patch Academy`, description: `Host the ${stage.title} check-in on Patch Academy.`, robots: 'noindex, nofollow, noarchive' },
  ]),
  {
    path: 'activation',
    title: 'Activation Call | Patch',
    description: 'A 30-minute call to activate your Patch account and show you how to deliver a Patch Call in 7 Steps.',
  },
  {
    path: 'meeting',
    title: 'Patch Meeting',
    description: 'Your Patch meeting link.',
  },
  {
    path: 'coaching',
    title: 'Patch Coaching',
    description: 'Your Patch coaching link.',
  },
  {
    path: 'training',
    title: 'Patch Coach Training | Patch',
    description: 'Watch the Patch Coach training video and download the Patch Call Process script.',
    robots: 'noindex, nofollow',
  },
  {
    path: 'training/activation',
    title: 'Activation | Patch Academy',
    description: 'Prepare for your Activation check-in: watch the training video, download your call script and join your private video session.',
    robots: 'noindex, nofollow, noarchive',
  },
  {
    path: 'training/activation/host',
    title: 'Host Activation | Patch Academy',
    description: 'Private host access for scheduled Patch Academy Activation sessions.',
    robots: 'noindex, nofollow, noarchive',
  },
  {
    path: 'pre',
    title: 'Patch Pre-Masterclass',
    description: 'Prepare for your Patch pre-masterclass session.',
  },
  {
    path: 'masterclass',
    title: 'Patch Masterclass',
    description: 'Your Patch masterclass session link.',
  },
  {
    path: 'activity',
    title: 'Patch LinkedIn Activity',
    description: 'Your Patch LinkedIn activity link.',
  },
  {
    path: 'kc',
    title: 'Know Your Coach',
    description: 'Meet your Patch coach before your session.',
  },
  {
    path: 'certified',
    title: 'Patch Certificate',
    description: 'Your Patch certificate link.',
  },
  {
    path: 'reactivate',
    title: 'Reactivate Patch',
    description: 'Restart your Patch coaching sessions.',
  },
  {
    path: 'cancel',
    title: 'Cancel Patch',
    description: 'Manage or cancel your Patch sessions.',
  },
  {
    path: 'legal',
    title: 'Legal | Patch',
    description: 'Legal information for Patch, including privacy, terms, and account deletion.',
  },
  {
    path: 'application',
    title: 'Legal Speaking Coach Application | Patch',
    description: 'Apply to become a Legal Speaking Coach at Patch.',
    robots: 'noindex, nofollow, noarchive',
  },
  {
    path: 'administration',
    title: 'Administration | Patch',
    description: 'Private Patch recruitment administration sign in.',
    robots: 'noindex, nofollow, noarchive',
  },
  {
    path: 'assessment',
    title: 'Recruitment Assessment | Patch',
    description: 'Private Patch recruitment assessment.',
    robots: 'noindex, nofollow, noarchive',
  },
].filter(route => !isRetiredTrainingPage('/' + route.path));

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function createMetaBlock(route) {
  const title = escapeHtml(route.title);
  const description = escapeHtml(route.description);
  const url = `https://www.patch.app/${route.path}`;
  const robots = route.robots
    ? `\n    <meta name="robots" content="${escapeHtml(route.robots)}" />`
    : '';

  return `    <title>${title}</title>
    <meta name="description" content="${description}" />${robots}
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Patch" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${PREVIEW_IMAGE_URL}" />
    <meta property="og:image:secure_url" content="${PREVIEW_IMAGE_URL}" />
    <meta property="og:image:type" content="image/jpeg" />
    <meta property="og:image:width" content="640" />
    <meta property="og:image:height" content="641" />
    <meta property="og:image:alt" content="Patch preview image" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${PREVIEW_IMAGE_URL}" />
    <link rel="image_src" href="${PREVIEW_IMAGE_URL}" />`;
}

function removeExistingMeta(headContent) {
  return headContent.replace(
    /\s*(<title>[\s\S]*?<\/title>|<meta\b[\s\S]*?\/>|<link\b[\s\S]*?\/>)/gi,
    (match, tag) => {
      if (
        /^<title>/i.test(tag) ||
        /\bname="description"/.test(tag) ||
        /\bname="robots"/.test(tag) ||
        /\bproperty="og:[^"]+"/.test(tag) ||
        /\bname="twitter:[^"]+"/.test(tag) ||
        (/\brel="image_src"/.test(tag) && /^<link\b/i.test(tag))
      ) {
        return '';
      }

      return match;
    },
  );
}

function createRouteHtml(html, route) {
  const headMatch = html.match(/<head>([\s\S]*?)<\/head>/);

  if (!headMatch) {
    throw new Error('Could not find <head> in dist/index.html');
  }

  // Keep homepage identity and verification metadata out of generated route pages.
  const headContent = headMatch[1]
    .replace(/\s*<meta\s+name="business-profile-verification"[^>]*>/gi, '')
    .replace(/\s*<script\b[^>]*\bid="patch-founder-identity"[^>]*>[\s\S]*?<\/script>/gi, '');
  const cleanHead = removeExistingMeta(headContent);
  const viewportTag =
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />';
  const metaBlock = createMetaBlock(route);

  let nextHead;
  if (cleanHead.includes(viewportTag)) {
    nextHead = cleanHead.replace(viewportTag, `${viewportTag}\n${metaBlock}`);
  } else {
    nextHead = `\n${metaBlock}${cleanHead}`;
  }

  return html.replace(headMatch[0], `<head>${nextHead}</head>`);
}

const indexHtml = await readFile(INDEX_PATH, 'utf8');

await Promise.all(
  routes.map(async (route) => {
    const outputDir = path.join(DIST_DIR, route.path);
    const outputPath = path.join(outputDir, 'index.html');
    await mkdir(outputDir, { recursive: true });
    await writeFile(outputPath, createRouteHtml(indexHtml, route));
  }),
);

console.log(`Created ${routes.length} route metadata pages.`);
