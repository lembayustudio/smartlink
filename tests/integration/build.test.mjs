import { checkOutput } from '../../scripts/budget.mjs';
import { fixtureLinks } from '../fixtures/config.mjs';
import { makePng } from '../fixtures/png.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function project(t, { production = false } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['config', 'src', 'scripts']) {
    await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true });
  }
  const dist = join(root, 'dist');
  const links = join(root, 'config', 'links.json');
  if (!production) await copyFile(fixtureLinks, links);
  function run(failure) {
    const result = spawnSync(process.execPath, [join(root, 'scripts/build.mjs')], {
      cwd: tmpdir(), encoding: 'utf8',
    });
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) assert.match(result.stderr, failure);
    return result.stdout;
  }
  async function snapshot() {
    const contents = {};
    for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      contents[path.slice(dist.length + 1).split(sep).join('/')] = sha256(await readFile(path));
    }
    return contents;
  }
  return { root, dist, links, run, snapshot };
}

test('build is byte-stable, excludes private inputs and versions approved images', async t => {
  const { root, dist, run, snapshot } = await project(t);
  await writeFile(join(root, 'src/assets/images/og/private.png'), 'excluded');
  run();
  const first = await snapshot();
  const expected = ['index.html', '404.html', '_headers', 'contact/index.html',
    'web/index.html', 'ecommerce/index.html'];
  const cssHash = sha256(await readFile(join(root, 'src/assets/css/main.css')));
  const stylesheet = 'assets/css/main.' + cssHash + '.css';
  assert.equal(first[stylesheet], cssHash);
  expected.push(stylesheet);
  const scriptHash = sha256(await readFile(join(root, 'src/assets/js/redirect.js')));
  const script = 'assets/js/redirect.' + scriptHash + '.js';
  assert.equal(first[script], scriptHash);
  expected.push(script);
  const approvedAssets = {
    "assets/images/lembayu-logo.svg": "05432d5fbe1550438ee90e2d3bd8a49b25c5e47180d3b987ba292bcf0505451b",
    "licenses/LUCIDE-LICENSE.txt": "b495047bd93a9b06913511076f504daba17d5bbeb3e0650f3bb53a4220329c57",
    "favicon.ico": "a9fb181cfb22488c93265105908445724a46ac0b6f7e3f30d2c76cd0221d98fb",
    "favicon.svg": "965ce1966bd8e08cb03a8f902537ca5132f30bc8d75a7d68d20e186197679db9",
    "apple-touch-icon.png": "f1fc59d948d28c372476bf5e177fc981118c8670d24b65b3bab5e312057d7f3f"
  };
  for (const [file, hash] of Object.entries(approvedAssets)) {
    assert.equal(first[file], hash);
    expected.push(file);
  }
  for (const variant of ['default', 'inactive']) {
    const base = 'og-' + variant + '-final';
    const hash = sha256(await readFile(join(root, 'src/assets/images/og', base + '.jpg')));
    const name = 'assets/og/' + base + '.' + hash + '.jpg';
    assert.equal(first[name], hash);
    expected.push(name);
  }
  assert.deepEqual(Object.keys(first).sort(), expected.sort());
  for (const file of expected.filter(name => name.endsWith('.html'))) {
    const html = await readFile(join(dist, file), 'utf8');
    assert.ok(html.includes(`<link rel="stylesheet" href="/${stylesheet}">`));
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html, /{{|Placeholder:/);
    const tags = html.match(/<script\b[^>]*><\/script>/gi) || [];
    assert.deepEqual(tags, file.includes('/') ? [`<script defer src="/${script}"></script>`] : []);
  }
  await writeFile(join(dist, 'stale.html'), 'stale');
  run();
  assert.deepEqual(await snapshot(), first);
});

test('changing lifecycle preserves paths, escapes text and restores the initial build', async t => {
  const { root, dist, links, run, snapshot } = await project(t);
  const source = await readFile(links, 'utf8');
  run();
  const before = await snapshot();
  const raw = JSON.parse(source);
  raw[0].status = 'inactive';
  const og = join(root, 'src/assets/images/og');
  await cp(join(og, 'og-default-final.jpg'), join(og, 'dormant.jpg'));
  raw[0].og = { image: 'dormant.jpg', imageAlt: 'Inactive custom artwork' };
  raw[1].page.description = '"<tag> & {{token}}';
  await writeFile(links, JSON.stringify(raw));
  run();
  assert.ok(!Object.keys(await snapshot()).some(file => file.includes('dormant')));
  assert.match(await readFile(join(dist, 'contact/index.html'), 'utf8'), /This link is unavailable/);
  const web = await readFile(join(dist, 'web/index.html'), 'utf8');
  assert.match(web, /&quot;&lt;tag&gt; &amp; &#123;/);
  assert.doesNotMatch(web, /<tag>|{{token}}/);
  await writeFile(links, source);
  run();
  assert.deepEqual(await snapshot(), before);
});

test('invalid config, bad image, incomplete document and missing input preserve dist', async t => {
  const { root, links, run, snapshot } = await project(t);
  run();
  const original = await snapshot();
  for (const [path, invalid, error] of [
    [join(root, 'src/assets/css/main.css'), 'x'.repeat(10_001), /Invalid CSS size/],
    [join(root, 'src/assets/css/main.css'), '', /Invalid CSS size/],
    [links, '[{}]', /slug: required/],
    [join(root, 'src/assets/images/og/og-default-final.jpg'), 'invalid', /invalid or mismatched/],
    [join(root, 'src/templates/document.html'), '{{unknown}}', /Missing template value/],
    [join(root, 'src/templates/partials/head.html'), '', /Incomplete document/],
    [join(root, 'src/_headers'), '', /Expected global/],
  ]) {
    const saved = await readFile(path);
    await writeFile(path, invalid);
    run(error);
    assert.deepEqual(await snapshot(), original);
    await writeFile(path, saved);
  }
  await rm(links);
  run(/ENOENT/);
  assert.deepEqual(await snapshot(), original);
});

test('each page has one heading, native same-tab actions in order and no footer', async t => {
  const { dist, run, links } = await project(t);
  const raw = JSON.parse(await readFile(links, 'utf8'));
  raw[2].status = 'inactive';
  await writeFile(links, JSON.stringify(raw));
  run();
  for (const [file, heading, primary, status] of [
    ['index.html', 'Welcome to Lembayu Studio.', 'Visit our website', false],
    ['contact/index.html', "Let's get in touch.", 'Open WhatsApp', false],
    ['web/index.html', "Let's get in touch.", 'Open WhatsApp', false],
    ['ecommerce/index.html', 'This link is unavailable.', 'Visit our website', true],
    ['404.html', 'Link not found.', 'Visit our website', true],
  ]) {
    const html = await readFile(join(dist, file), 'utf8');
    assert.equal(html.match(/<main>/g)?.length, 1);
    assert.equal(html.match(/<h1>/g)?.length, 1);
    assert.ok(html.includes('<h1>' + heading + '</h1>'));
    assert.equal(html.includes('class="status-indicator" aria-hidden="true"'), status);
    assert.match(html, /<header>[\s\S]+<main>[\s\S]+<h1>[\s\S]+<p>[\s\S]+class="action-group"/);
    assert.doesNotMatch(html, /<footer| target=| autofocus| tabindex=/);
    assert.match(html, /class="brand-logo" src="\/assets\/images\/lembayu-logo.svg" width="1750" height="650" alt="Lembayu Studio"/);
    for (const icon of ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png']) {
      assert.ok(html.includes('href="/' + icon + '"'));
    }
    const icons = html.match(/<svg aria-hidden="true" focusable="false"/g);
    assert.equal(icons.length, file === 'ecommerce/index.html' ? 2 : 1);
    assert.match(html, /class="action-primary" href="[^"]+"><svg/);
    assert.doesNotMatch(html, /class="action-secondary" href="[^"]+"><svg/);
    const actions = [...html.matchAll(/<a class="action-(\w+)" href="([^"]+)">(?:<svg[^>]*>[\s\S]*?<\/svg>)?([^<]+)<\/a>/g)];
    assert.deepEqual(actions.map(m => m[1]), ['primary', 'secondary']);
    assert.equal(actions[0][3], primary);
    assert.notEqual(actions[0][3], actions[1][3]);
    for (const [, , url, label] of actions) {
      assert.equal(new URL(url).origin, label === 'Open WhatsApp' ? 'https://wa.me' : 'https://lembayu.com');
    }
  }
});

test('recovery uses independent general enquiry even with contact disabled', async t => {
  const { dist, links, root, run } = await project(t);
  const site = JSON.parse(await readFile(join(root, 'config/site.json'), 'utf8'));
  const raw = JSON.parse(await readFile(links, 'utf8'));
  raw[0].status = 'inactive';
  raw[0].destination = { message: 'Disabled campaign' };
  raw[1].destination = { phone: '60123456789', message: "A & B? #1 + 50% 👋\nLet's talk" };
  await writeFile(links, JSON.stringify(raw));
  run();
  for (const file of ['index.html', 'contact/index.html', '404.html', 'web/index.html']) {
    const html = await readFile(join(dist, file), 'utf8');
    const expected = file === 'web/index.html' ? raw[1].destination : site.defaults.destination;
    const url = new URL(html.match(/href="(https:\/\/wa\.me\/[^"]+)"/)[1].replaceAll('&#39;', "'"));
    assert.equal(url.pathname, '/' + expected.phone);
    assert.deepEqual([...url.searchParams], [['text', expected.message]]);
  }
});

test('changing CSS versions all four templates and removes the prior stylesheet', async t => {
  const { root, dist, links, run, snapshot } = await project(t);
  const raw = JSON.parse(await readFile(links, 'utf8'));
  raw[0].status = 'inactive';
  await writeFile(links, JSON.stringify(raw));
  run();
  const before = await snapshot();
  const source = join(root, 'src/assets/css/main.css');
  const changed = (await readFile(source, 'utf8')).padEnd(10_000, ' ');
  await writeFile(source, changed);
  run();
  const after = await snapshot();
  const name = 'assets/css/main.' + sha256(changed) + '.css';
  assert.equal(before[name], undefined);
  assert.deepEqual(Object.keys(after).filter(key => key.endsWith('.css')), [name]);
  for (const file of Object.keys(after).filter(key => key.endsWith('.html'))) {
    const html = await readFile(join(dist, file), 'utf8');
    assert.notEqual(before[file], after[file]);
    assert.equal(html.match(/rel="stylesheet"/g)?.length, 1);
    assert.ok(html.includes('href="/' + name + '"'));
  }
});

test('canonical, same-tab and fallback links follow the effective route at every status', async t => {
  const { root, dist, links, run } = await project(t);
  const site = JSON.parse(await readFile(join(root, 'config/site.json'), 'utf8'));
  const raw = JSON.parse(await readFile(links, 'utf8'));
  const general = site.defaults.destination;
  raw.push({ ...raw[1], slug: 'test-2026', destination: {
    phone: '60123456789', message: 'A&B? 50% + #1\n👋',
  } });
  for (const status of ['active', 'inactive', 'active']) {
    for (const link of raw) link.status = status;
    await writeFile(links, JSON.stringify(raw));
    run();
    for (const link of [null, ...raw, { error: true }]) {
      const route = link?.slug ? '/' + link.slug + '/' : '/';
      const file = link?.error ? '404.html' : route.slice(1) + 'index.html';
      const html = await readFile(join(dist, file), 'utf8');
      const canonical = [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]);
      assert.deepEqual(canonical, link?.error ? [] : ['https://go.lembayu.com' + route]);
      assert.doesNotMatch(html, /<base\b|\starget=|\sonclick=|http-equiv="refresh"/i);
      const active = link?.status === 'active';
      assert.equal(html.match(/<script\b/gi)?.length || 0, active ? 1 : 0);
      const expected = active ? { ...general, ...link.destination } : general;
      const whatsapp = 'https://wa.me/' + expected.phone + '?text=' + encodeURIComponent(expected.message);
      const hrefs = [...html.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map(m => m[1].replaceAll('&#39;', "'"));
      assert.deepEqual(hrefs, active ? [whatsapp, site.websiteUrl] : [site.websiteUrl, whatsapp]);
    }
  }
});

test('static hosting config keeps directory routing and the custom error page', async () => {
  const settings = JSON.parse(await readFile(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(settings.assets.directory, './dist');
  assert.equal(settings.assets.html_handling, 'auto-trailing-slash');
  assert.equal(settings.assets.not_found_handling, '404-page');
  assert.equal(settings.main, undefined);
});

test('real inventory builds with the configured canonical URLs and effective destinations', async t => {
  const { root, dist, links, run, snapshot } = await project(t, { production: true });
  const site = JSON.parse(await readFile(join(root, 'config/site.json'), 'utf8'));
  const inventory = JSON.parse(await readFile(links, 'utf8'));
  run();
  const outputs = await snapshot();
  const routes = inventory.map(item => item.slug + '/index.html');
  assert.deepEqual(Object.keys(outputs).filter(name => name.endsWith('.html')).sort(),
    ['404.html', 'index.html', ...routes].sort());
  for (const item of inventory) {
    const html = await readFile(join(dist, item.slug, 'index.html'), 'utf8');
    const active = item.status === 'active';
    const target = { ...site.defaults.destination, ...(active ? item.destination : {}) };
    const url = new URL(html.match(/href="(https:\/\/wa\.me\/[^"]+)"/)[1].replaceAll('&#39;', "'"));
    assert.equal(url.pathname, '/' + target.phone);
    assert.deepEqual([...url.searchParams], [['text', target.message]]);
    assert.ok(html.includes(`href="https://go.lembayu.com/${item.slug}/"`));
    assert.equal(html.includes('<h1>This link is unavailable.</h1>'), !active);
    const script = html.match(/<script defer src="(\/assets\/js\/redirect\.[a-f0-9]{64}\.js)"><\/script>/);
    assert.equal(Boolean(script), active);
    if (active) {
      const href = html.match(/<a class="action-primary" href="([^"]+)"/)[1].replaceAll('&#39;', "'");
      const calls = [];
      runInNewContext(await readFile(join(dist, script[1]), 'utf8'), {
        document: { querySelector: () => ({ getAttribute: () => href }) },
        window: { location: { replace: value => calls.push(value) } },
      });
      assert.deepEqual(calls, ['https://wa.me/' + target.phone + '?text=' + encodeURIComponent(target.message)]);
    }
  }
});

test('a valid inventory can be reordered, extended or entirely inactive', async t => {
  const { links, run, snapshot, dist } = await project(t);
  const items = JSON.parse(await readFile(links, 'utf8'));
  items.push({ ...items[0], slug: 'offer-4' });
  await writeFile(links, JSON.stringify(items));
  run();
  const initial = await snapshot();
  await writeFile(links, JSON.stringify(items.reverse()));
  run();
  assert.deepEqual(await snapshot(), initial);
  for (const item of items) item.status = 'inactive';
  await writeFile(links, JSON.stringify(items));
  run();
  assert.deepEqual(Object.keys(await snapshot()).sort(), Object.keys(initial).filter(file => !file.endsWith('.js')).sort());
  for (const item of items) {
    assert.match(await readFile(join(dist, item.slug, 'index.html'), 'utf8'), /This link is unavailable/);
  }
});

test('encoded HTML and logo byte budgets block promotion without losing dist', async t => {
  const { root, links, run, snapshot } = await project(t);
  const raw = JSON.parse(await readFile(links, 'utf8'));
  run();
  const previous = await snapshot();
  const logo = join(root, 'src/assets/images/lembayu-logo.svg');
  const original = await readFile(logo);
  await writeFile(logo, Buffer.alloc(15_001, 32));
  run(/Logo exceeds 15000 bytes/);
  assert.deepEqual(await snapshot(), previous);
  await writeFile(logo, original);
  raw[0].destination = { message: '👋'.repeat(900) };
  await writeFile(links, JSON.stringify(raw));
  run(/exceeds 10000 HTML bytes/);
  assert.deepEqual(await snapshot(), previous);
});

test('linked non-OG inputs cannot be copied into a build', async t => {
  const { root, run, snapshot } = await project(t);
  run();
  const previous = await snapshot();
  for (const file of ['assets/images/favicon.ico', 'templates/home.html', 'assets/css/main.css', 'assets/js/redirect.js']) {
    const path = join(root, 'src', file);
    const bytes = await readFile(path);
    await rm(path);
    await symlink(join(root, 'config/site.json'), path);
    run(/regular local source without symlinks/);
    assert.deepEqual(await snapshot(), previous);
    await rm(path);
    await writeFile(path, bytes);
  }
});

test('initial HTML contains one complete OG preview per known route and none on 404', async t => {
  const { root, dist, links, run } = await project(t);
  const raw = JSON.parse(await readFile(links, 'utf8'));
  raw[0].og.title = 'A & B "<tag>" {{ogUrl}}';
  raw[1].status = 'inactive';
  raw[1].og = { title: 'Dormant title' };
  await writeFile(links, JSON.stringify(raw));
  run();
  const site = JSON.parse(await readFile(join(root, 'config/site.json'), 'utf8'));
  const origin = 'https://go.lembayu.com';
  for (const link of [null, ...raw]) {
    const route = link ? '/' + link.slug + '/' : '/';
    const html = await readFile(join(dist, route.slice(1), 'index.html'), 'utf8');
    const [head, rest] = html.split('</head>');
    assert.doesNotMatch(rest, /property="og:/);
    const tags = [...head.matchAll(/<meta property="(og:[^"]+)" content="([^"]*)">/g)];
    assert.equal(tags.length, 10);
    const og = link?.status === 'inactive' ? site.inactive.og : site.defaults.og;
    const hash = sha256(await readFile(join(root, 'src/assets/images/og', og.image)));
    const image = '/assets/og/' + og.image.replace('.jpg', '.' + hash + '.jpg');
    assert.equal(sha256(await readFile(join(dist, image))), hash);
    assert.deepEqual(Object.fromEntries(tags.map(([, key, value]) => [key, value])), {
      'og:title': link === raw[0] ? 'A &amp; B &quot;&lt;tag&gt;&quot; &#123;&#123;ogUrl&#125;&#125;' : og.title,
      'og:description': og.description,
      'og:type': 'website',
      'og:site_name': site.name,
      'og:url': origin + route,
      'og:image': origin + image,
      'og:image:width': '1200',
      'og:image:height': '630',
      'og:image:type': 'image/jpeg',
      'og:image:alt': og.imageAlt,
    });
    assert.doesNotMatch(html, /Dormant title|<tag>/);
  }
  assert.doesNotMatch(await readFile(join(dist, '404.html'), 'utf8'), /og:|rel="canonical"/);
});

test('incorrect metadata blocks promotion and preserves the previous output', async t => {
  const { root, run, snapshot } = await project(t);
  run();
  const previous = await snapshot();
  const templates = join(root, 'src/templates');
  const partial = 'partials/metadata.html';
  for (const [file, change] of [
    [partial, () => ''],
    [partial, s => s + '\n<meta property="og:type" content="website">'],
    [partial, s => s.replace('{{ogUrl}}', '{{ogImage}}')],
    [partial, s => s.replace('og:image:alt', 'og:image:type')],
    [partial, s => s.replace('{{ogDescription}}', '{{description}}')],
    [partial, s => s.replace('{{ogImage}}', '{{canonicalUrl}}')],
    [partial, s => s.replace('href="{{canonicalUrl}}"', 'href="/"')],
    [partial, s => '<!--' + s + '-->'],
    ['document.html', s => s.replace('{{>metadata}}', '').replace('<body>', '<body>{{>metadata}}')],
    ['home.html', s => s + '<meta property="og:title" content="Duplicate">'],
    ['404.html', s => s + '<link rel="canonical" href="/">'],
    ['404.html', s => s + '<meta property="og:image" content="unexpected">'],
  ]) {
    const path = join(templates, file);
    const original = await readFile(path, 'utf8');
    await writeFile(path, change(original));
    run(/Invalid metadata/);
    assert.deepEqual(await snapshot(), previous);
    await writeFile(path, original);
  }
});

test('invalid OG overrides cannot fall back or replace dist, even when inactive', async t => {
  const { links, run, snapshot } = await project(t);
  const raw = JSON.parse(await readFile(links, 'utf8'));
  run();
  const previous = await snapshot();
  for (const [og, error] of [
    [{ title: ' ' }, /og.title: expected/],
    [{ description: null }, /og.description: expected/],
    [{ image: 'og-default-final.jpg' }, /imageAlt: required/],
    [{ image: 'card.svg', imageAlt: 'Card' }, /local JPEG or PNG/],
    [{ image: 'absent.jpg', imageAlt: 'Card' }, /ENOENT/],
    [{ imageAlt: '' }, /imageAlt: expected/],
    [{ title: '&'.repeat(1800) }, /exceeds 10000 HTML bytes/],
  ]) {
    raw[0].og = og;
    raw[0].status = 'active';
    await writeFile(links, JSON.stringify(raw));
    run(error);
    assert.deepEqual(await snapshot(), previous);
    if (og.image) {
      raw[0].status = 'inactive';
      await writeFile(links, JSON.stringify(raw));
      run(error);
      assert.deepEqual(await snapshot(), previous);
    }
  }
});

test('custom artwork is versioned, removed when dormant and restored on reactivation', async t => {
  const { root, dist, links, run, snapshot } = await project(t);
  const raw = JSON.parse(await readFile(links, 'utf8'));
  const card = join(root, 'src/assets/images/og/offer.png');
  const png = makePng();
  const path = bytes => 'assets/og/offer.' + sha256(bytes) + '.png';
  const page = () => readFile(join(dist, 'web/index.html'), 'utf8');
  raw[1].og = { description: 'Order "A" & <B>', image: 'offer.png', imageAlt: "Today's offer" };
  await writeFile(card, png);
  await writeFile(links, JSON.stringify(raw));
  run();
  const before = await snapshot();
  const html = await page();
  assert.equal(before[path(png)], sha256(png));
  assert.ok(html.includes('property="og:title" content="Lembayu Studio"'));
  assert.ok(html.includes('property="og:description" content="Order &quot;A&quot; &amp; &lt;B&gt;"'));
  assert.ok(html.includes('property="og:image:alt" content="Today&#39;s offer"'));
  assert.ok(html.includes('property="og:image:type" content="image/png"'));
  assert.ok(html.includes('property="og:image" content="https://go.lembayu.com/' + path(png) + '"'));

  raw[1].status = 'inactive';
  await writeFile(links, JSON.stringify(raw));
  run();
  const inactive = await page();
  assert.match(inactive, /og-inactive-final\.[a-f0-9]{64}\.jpg/);
  assert.match(inactive, /property="og:image:type" content="image\/jpeg"/);
  assert.doesNotMatch(inactive, /offer|Order &quot;/);
  assert.equal((await snapshot())[path(png)], undefined);

  raw[1].status = 'active';
  await writeFile(links, JSON.stringify(raw));
  run();
  assert.deepEqual(await snapshot(), before);

  const changed = makePng(1200, png.length + 100);
  await writeFile(card, changed);
  run();
  const after = await snapshot();
  assert.equal(after[path(png)], undefined);
  assert.equal(after[path(changed)], sha256(changed));
  assert.equal(await page(), html.replace(path(png), path(changed)));
  assert.equal(after['index.html'], before['index.html']);
});

test('exact uncompressed limits pass for active and recovery pages, one extra byte fails', async t => {
  const { root, dist, links, run, snapshot } = await project(t);
  const [active, inactive] = JSON.parse(await readFile(links, 'utf8'));
  inactive.status = 'inactive';
  await writeFile(links, JSON.stringify([active, inactive]));
  run();
  const initial = await snapshot();
  for (const [source, limit] of [
    ['assets/css/main.css', 10_000], ['assets/images/lembayu-logo.svg', 15_000],
    ['assets/js/redirect.js', 2_000],
  ]) {
    const path = join(root, 'src', source);
    const bytes = await readFile(path);
    await writeFile(path, Buffer.concat([bytes, Buffer.alloc(limit - bytes.length, 32)]));
  }
  for (const [template, output] of [['home', 'index.html'], ['404', '404.html'],
    ['link', 'contact/index.html'], ['inactive', 'web/index.html']]) {
    const path = join(root, 'src/templates', template + '.html');
    const padding = 10_000 - (await readFile(join(dist, output))).length;
    await writeFile(path, ' '.repeat(padding) + await readFile(path, 'utf8'));
  }
  const report = run();
  assert.match(report, /contact[/\\]index.html: 37000\/37000 bytes \(JS 2000\)/);
  assert.equal(report.match(/35000\/35000 bytes \(JS 0\)/g)?.length, 3);
  const atLimit = await snapshot();
  const script = files => Object.keys(files).filter(path => path.endsWith('.js'));
  assert.equal(script(atLimit).length, 1);
  assert.notDeepEqual(script(initial), script(atLimit));

  const path = join(root, 'src/assets/js/redirect.js');
  const bytes = await readFile(path);
  for (const invalid of [Buffer.alloc(0), Buffer.alloc(2000, 32), Buffer.concat([bytes, Buffer.from(' ')])]) {
    await writeFile(path, invalid);
    run(/Invalid redirect script size/);
    assert.deepEqual(await snapshot(), atLimit);
  }
  await writeFile(path, bytes);
  const page = join(root, 'src/templates/link.html');
  await writeFile(page, ' ' + await readFile(page, 'utf8'));
  run(/exceeds 10000 HTML bytes/);
  assert.deepEqual(await snapshot(), atLimit);
});

test('unbudgeted loads and executable recovery markup cannot replace dist', async t => {
  const { root, run, snapshot } = await project(t);
  run();
  const before = await snapshot();
  for (const [file, extra, error] of [
    ['templates/partials/head.html', '<link rel="preload" href="/assets/og/card.jpg" as="image">', /page resource/],
    ['templates/home.html', '<img src="/extra.png">', /page resource/],
    ['templates/404.html', '<svg onload="foo()"></svg>', /page resource/],
    ['templates/home.html', '<script>foo()</script>', /redirect markup/],
    ['templates/link.html', '<script src="/extra.js"></script>', /redirect markup/],
    ['_headers', '/*\n  Link: </extra.css>; rel=preload\n', /Unexpected or duplicate header: Link/],
    ['assets/css/main.css', '@import "extra.css";', /CSS resource/],
    ['assets/css/main.css', 'body { background: url(extra.png) }', /CSS resource/],
  ]) {
    const path = join(root, 'src', file);
    const source = await readFile(path, 'utf8');
    await writeFile(path, extra + source);
    run(error);
    assert.deepEqual(await snapshot(), before);
    await writeFile(path, source);
  }
});

test('private and stale files cannot be included even in a proposed build manifest', async t => {
  const { dist, links, run, snapshot } = await project(t);
  run();
  const paths = Object.keys(await snapshot());
  const files = new Map();
  for (const path of paths) files.set(join(path), await readFile(join(dist, path)));
  const inputs = {
    links: JSON.parse(await readFile(links, 'utf8')),
    assets: paths.filter(path => path.startsWith('assets/og/')).map(path => ({ path })),
    stylesheetUrl: '/' + paths.find(path => path.endsWith('.css')),
    redirectUrl: '/' + paths.find(path => path.endsWith('.js')),
  };
  checkOutput(files, inputs);
  for (const extra of ['config/links.json', 'assets/js/redirect.js.map', 'assets/og/og-custom-master.svg',
    'assets/js/redirect.old.js', 'unknown/index.html']) {
    files.set(join(extra), Buffer.from('unexpected'));
    assert.throws(() => checkOutput(files, inputs), /Unexpected public file/);
    files.delete(join(extra));
  }
  files.delete('404.html');
  assert.throws(() => checkOutput(files, inputs), /Missing public files/);
});

test('native actions must be unique, inside main and match both validated destinations', async t => {
  const { root, run, snapshot } = await project(t);
  const dir = join(root, 'src/templates/partials');
  run();
  const previous = await snapshot();
  for (const [file, change] of [
    ['contact-actions', s => '<a class="action-primary" href="https://wa.me/123?text=Test">Extra</a>' + s],
    ['contact-actions', s => s.replace('{{websiteUrl}}', '{{whatsappUrl}}')],
    ['website-actions', s => s.replace('{{whatsappUrl}}', '{{websiteUrl}}')],
    ['website-actions', s => '<!--' + s + '-->'],
    ['website-actions', s => s.replace('class="action-primary"', 'target="_blank" class="action-primary"')],
  ]) {
    const path = join(dir, file + '.html');
    const source = await readFile(path, 'utf8');
    await writeFile(path, change(source));
    run(/Invalid native actions/);
    assert.deepEqual(await snapshot(), previous);
    await writeFile(path, source);
  }
});

test('noindex must be effective in the head and the global header block', async t => {
  const { root, run, snapshot } = await project(t);
  run();
  const previous = await snapshot();
  const head = join(root, 'src/templates/partials/head.html');
  const original = await readFile(head, 'utf8');
  const robots = '<meta name="robots" content="noindex">';
  for (const replacement of ['<!--' + robots + '-->', robots + '<meta name="robots" content="index">']) {
    await writeFile(head, original.replace(robots, replacement));
    run(/Invalid metadata/);
    assert.deepEqual(await snapshot(), previous);
  }
  await writeFile(head, original);
  await writeFile(join(root, 'src/_headers'), '/*\n  X-Content-Type-Options: nosniff\n/web/\n  X-Robots-Tag: noindex\n');
  run(/Unexpected rule or malformed field/);
  assert.deepEqual(await snapshot(), previous);
});

test('only the approved global header policy can replace the previous build', async t => {
  const { root, dist, run, snapshot } = await project(t);
  const path = join(root, 'src/_headers');
  const source = await readFile(path, 'utf8');
  run();
  const previous = await snapshot();
  assert.equal(await readFile(join(dist, '_headers'), 'utf8'), source);

  for (const [invalid, error] of [
    [source.replace('/*', '/contact/*'), /Expected global/],
    [source.replace("frame-ancestors 'none'", "frame-ancestors 'self'"), /Incorrect header value: Content-Security-Policy/],
    [source.replace('no-referrer', 'origin'), /Incorrect header value: Referrer-Policy/],
    [source.replace('  X-Frame-Options: DENY', ''), /Missing headers: X-Frame-Options/],
    [source + '\n  X-Frame-Options: DENY', /duplicate header: X-Frame-Options/],
    [source + '\n/web/\n  ! X-Frame-Options', /Unexpected rule/],
    [source + '\n  Refresh: 0', /Unexpected or duplicate header: Refresh/],
  ]) {
    assert.notEqual(invalid, source);
    await writeFile(path, invalid);
    run(error);
    assert.deepEqual(await snapshot(), previous);
  }
});
