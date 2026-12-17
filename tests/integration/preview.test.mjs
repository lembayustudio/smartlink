import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { openTab, response, until, waitForPage } from '../fixtures/chrome.mjs';
import { fixtureConfig } from '../fixtures/config.mjs';
import { makePng } from '../fixtures/png.mjs';

const chrome = process.env.CHROME_BIN || (process.env.GITHUB_ACTIONS === 'true' && 'google-chrome');
const origin = 'https://smartlink.test';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Derive expectations from raw inputs, independently of the renderer and resolver.
async function expectedPreview(root, site, path, og) {
  const source = await readFile(join(root, 'src/assets/images/og', og.image));
  const name = og.image.replace(/\.[^.]+$/, ext => '.' + hash(source) + ext);
  const asset = 'assets/og/' + name;
  assert.ok(source.equals(await readFile(join(root, 'dist', asset))), 'OG bytes: ' + path);
  const png = source.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (!png) assert.equal(source.readUInt16BE(0), 0xffd8);
  const canonical = new URL(path, site.baseUrl).href;
  const fields = {
    'og:title': og.title, 'og:description': og.description, 'og:type': 'website',
    'og:site_name': site.name, 'og:url': canonical, 'og:image': new URL('/' + asset, site.baseUrl).href,
    'og:image:type': png ? 'image/png' : 'image/jpeg', 'og:image:alt': og.imageAlt,
    'og:image:width': '1200', 'og:image:height': '630',
  };
  return { source, canonical, fields };
}

async function inspect(tab) {
  // DevTools reads the parsed document even when page JavaScript is disabled.
  const { result } = await tab('Runtime.evaluate', {
    returnByValue: true,
    expression: `({
      canonical: [...document.head.querySelectorAll('link[rel=canonical]')].map(el => el.href),
      tags: [...document.head.querySelectorAll('meta[property^="og:"]')].map(el => [el.getAttribute('property'), el.content]),
      actions: [...document.querySelectorAll('main a')].map(el => el.href),
      robots: document.head.querySelector('meta[name=robots]').content,
      scripts: document.scripts.length
    })`,
  });
  return result.value;
}

test('OG-QA09: static previews and intercepted Chrome navigation agree across builds', {
  skip: chrome ? false : 'Set CHROME_BIN locally. Required in GitHub Actions.',
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'preview-'));
  try {
    for (const dir of ['config', 'src', 'scripts']) {
      await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true });
    }
    const site = JSON.parse(await readFile(join(root, 'config/site.json'), 'utf8'));
    const linksFile = join(root, 'config/links.json');
    const routes = new Map();
    const attempts = [];
    const decoded = new Set();
    const tab = await openTab(t, chrome, join(root, 'profile'), (url, type) => {
      const request = new URL(url);
      if (type === 'Document' && request.origin !== origin) {
        attempts.push(url);
        return { responseCode: 204 }; // record the attempt without leaving the test page
      }
      return routes.get(request.pathname) || response('', 'text/plain', 404);
    });

    async function verifyBuild() {
      const links = JSON.parse(await readFile(linksFile, 'utf8'));
      await promisify(execFile)(process.execPath, [join(root, 'scripts/build.mjs')]);
      const dist = join(root, 'dist');
      routes.clear();
      for (const file of await readdir(dist, { recursive: true })) {
        const type = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', html: 'text/html' }[file.split('.').pop()];
        if (!type) continue;
        const path = '/' + file.split(sep).join('/').replace(/index\.html$/, '');
        routes.set(path, response(await readFile(join(dist, file)), type, path === '/404.html' ? 404 : 200));
      }
      const pages = new Map([['/', null], ...links.map(link => ['/' + link.slug + '/', link]), ['/404.html', null]]);
      for (const [path, link] of pages) {
        const active = link?.status === 'active';
        const target = { ...site.defaults.destination, ...(active ? link.destination : {}) };
        const wa = new URL('https://wa.me/' + target.phone + '?text=' + encodeURIComponent(target.message)).href;
        const website = new URL(site.websiteUrl).href;
        attempts.length = 0;
        await tab('Emulation.setScriptExecutionDisabled', { value: true });
        const url = origin + path;
        await tab('Page.navigate', { url });
        await waitForPage(tab, url);
        const page = await inspect(tab);
        assert.equal(page.robots, 'noindex');
        assert.deepEqual(page.actions, active ? [wa, website] : [website, wa]);
        assert.equal(page.scripts, Number(active));
        assert.deepEqual(attempts, []);
        await tab('Emulation.setScriptExecutionDisabled', { value: false });

        if (path === '/404.html') {
          assert.deepEqual(page.canonical, []);
          assert.deepEqual(page.tags, []);
        } else {
          const og = link?.status === 'inactive' ? site.inactive.og : { ...site.defaults.og, ...link?.og };
          const { source, canonical, fields } = await expectedPreview(root, site, path, og);
          assert.deepEqual(page.canonical, [canonical]);
          assert.equal(page.tags.length, 10);
          assert.deepEqual(Object.fromEntries(page.tags), fields);
          if (!decoded.has(fields['og:image'])) {
            const { result } = await tab('Runtime.evaluate', {
              expression: `(async () => {
                const image = new Image();
                image.src = 'data:${fields['og:image:type']};base64,${source.toString('base64')}';
                await image.decode();
                return [image.naturalWidth, image.naturalHeight];
              })()`,
              awaitPromise: true, returnByValue: true,
            });
            assert.deepEqual(result.value, [1200, 630]);
            decoded.add(fields['og:image']);
          }
        }

        const visit = url + '?text=ignored&phone=123#ignored';
        await tab('Page.navigate', { url: visit });
        await waitForPage(tab, visit);
        if (active) await until('one automatic navigation', () => attempts.length);
        assert.deepEqual(attempts, active ? [wa] : []);
        assert.deepEqual(await inspect(tab), page);
      }
    }

    await t.test('OG-QA09 configured inventory, home and 404', verifyBuild);
    const { links } = await fixtureConfig();
    links[0].status = 'inactive';
    links[1].og = { image: 'preview.png', imageAlt: "Studio's <offer>", title: 'A & B' };
    await writeFile(join(root, 'src/assets/images/og/preview.png'), makePng());
    await writeFile(linksFile, JSON.stringify(links));
    await t.test('OG-QA09 inactive recovery, inherited fields and custom PNG', verifyBuild);
  } finally {
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  }
});
