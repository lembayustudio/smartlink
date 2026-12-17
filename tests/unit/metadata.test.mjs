import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePages } from '../../scripts/build.mjs';
import { mapOgAssets } from '../../scripts/images.mjs';
import { loadValidatedConfig, validateConfig } from '../../scripts/validate.mjs';
import { fixtureConfig } from '../fixtures/config.mjs';
import { makePng } from '../fixtures/png.mjs';

const origin = 'https://go.lembayu.com';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('known routes use ten OG fields, the canonical URL and the exact packaged image', async () => {
  const images = new Map();
  const config = await loadValidatedConfig(undefined, undefined, images);
  const assets = mapOgAssets(images, config.baseUrl);
  const pages = resolvePages(config, assets);
  const expected = new Map([['/', config.homeOg], ...config.links.map(link => ['/' + link.slug + '/', link.og])]);
  assert.deepEqual(pages.map(page => page.path), [...expected.keys(), null]);
  for (const page of pages.slice(0, -1)) {
    const og = expected.get(page.path);
    const asset = assets.get(og.image);
    assert.equal(page.canonicalUrl, origin + page.path);
    assert.equal(asset.bytes, images.get(og.image));
    assert.ok(asset.path.includes('.' + sha256(asset.bytes) + '.'));
    const fields = Object.fromEntries(Object.entries(page).filter(([key]) => key.startsWith('og')));
    assert.deepEqual(fields, {
      ogTitle: og.title, ogDescription: og.description, ogType: 'website',
      ogSiteName: 'Lembayu Studio', ogUrl: page.canonicalUrl,
      ogImage: origin + '/' + asset.path, ogImageWidth: '1200', ogImageHeight: '630',
      ogImageType: /\.png$/i.test(og.image) ? 'image/png' : 'image/jpeg', ogImageAlt: og.imageAlt,
    });
  }
  const error = pages.at(-1);
  assert.equal(error.template, '404');
  assert.equal(error.canonicalUrl, null);
  assert.ok(!Object.keys(error).some(key => key.startsWith('og')));
});

test('a missing asset mapping fails the build instead of falling back', async () => {
  const config = await loadValidatedConfig();
  assert.throws(() => resolvePages(config, new Map()), /Missing OG asset for \//);
});

test('custom PNG inherits description, switches to inactive JPEG and restores exactly', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'metadata-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(new URL('../../src/assets/images/og/', import.meta.url), dir, { recursive: true });
  const raw = await fixtureConfig();
  raw.site.baseUrl = origin + '/';
  raw.links[0].og = { title: 'A & B', image: 'card.PNG', imageAlt: 'A & B artwork' };
  async function resolve() {
    const images = new Map();
    const { config, errors } = await validateConfig(raw, dir, images);
    assert.deepEqual(errors, []);
    return resolvePages(config, mapOgAssets(images, config.baseUrl));
  }
  const png = makePng();
  await writeFile(join(dir, 'card.PNG'), png);
  const [home, active, other] = await resolve();
  assert.equal(active.ogTitle, 'A & B');
  assert.equal(active.ogDescription, home.ogDescription);
  assert.equal(active.ogImageAlt, 'A & B artwork');
  assert.equal(active.ogImageType, 'image/png');
  assert.equal(active.ogImage, origin + '/assets/og/card.' + sha256(png) + '.PNG');
  assert.equal(other.ogImage, home.ogImage);
  assert.equal(other.ogImageAlt, home.ogImageAlt);

  raw.links[0].status = 'inactive';
  const inactive = (await resolve())[1];
  assert.equal(inactive.ogUrl, active.ogUrl);
  assert.equal(inactive.ogTitle, 'Link unavailable | Lembayu Studio');
  assert.equal(inactive.ogDescription, raw.site.inactive.og.description);
  assert.equal(inactive.ogImageAlt, 'Lembayu Studio — Link unavailable');
  assert.equal(inactive.ogImageType, 'image/jpeg');
  assert.match(inactive.ogImage, /\/assets\/og\/og-inactive-final\.[a-f0-9]{64}\.jpg$/);
  raw.links[0].status = 'active';
  assert.deepEqual((await resolve())[1], active);

  const changed = makePng(1200, png.length + 100);
  await writeFile(join(dir, 'card.PNG'), changed);
  const updated = await resolve();
  assert.equal(updated[1].ogImage, origin + '/assets/og/card.' + sha256(changed) + '.PNG');
  assert.notEqual(updated[1].ogImage, active.ogImage);
  assert.deepEqual(updated[0], home);
});
