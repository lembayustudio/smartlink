import { fixtureConfig } from '../fixtures/config.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, resolveConfig } from '../../scripts/config.mjs';

test('active fixtures resolve three English pages with WhatsApp defaults', async () => {
  const result = resolveConfig(await fixtureConfig());
  assert.equal(result.language, 'en');
  assert.deepEqual(result.links.map(link => link.slug), ['contact', 'web', 'ecommerce']);
  for (const link of result.links) {
    assert.equal(link.status, 'active');
    assert.equal(link.destination.type, 'whatsapp');
    assert.equal(link.destination.phone, result.generalEnquiry.phone);
    assert.equal(link.og.image, result.homeOg.image);
    assert.equal(link.og.imageAlt, result.homeOg.imageAlt);
  }
  assert.deepEqual(result.links[0].destination, result.generalEnquiry);
  assert.equal(new Set(result.links.map(link => link.destination.message)).size, 3);
});

test('partial overrides stay local and preserve special characters', async () => {
  const raw = await fixtureConfig();
  const message = 'A & B + 50%? #1 — 👋';
  raw.links[0].destination = { phone: '60123456789', message };
  raw.links[0].og = { image: 'custom.jpg', imageAlt: 'Custom card' };
  const result = resolveConfig(raw);
  assert.deepEqual(result.links[0].destination, { type: 'whatsapp', phone: '60123456789', message });
  assert.deepEqual(result.generalEnquiry, raw.site.defaults.destination);
  assert.equal(result.links[0].og.title, result.homeOg.title);
  assert.equal(result.links[0].og.imageAlt, 'Custom card');
  assert.equal(result.links[1].og.image, result.homeOg.image);
});

test('inactive links use recovery values and reactivate without losing config', async () => {
  const raw = await fixtureConfig();
  raw.links[0].destination = { message: 'Contact only' };
  const active = resolveConfig(raw);
  for (const link of raw.links) link.status = 'inactive';
  const before = structuredClone(raw);
  const recovery = resolveConfig(raw);
  assert.deepEqual(recovery.generalEnquiry, active.generalEnquiry);
  for (const [i, link] of recovery.links.entries()) {
    assert.equal(link.slug, active.links[i].slug);
    assert.equal(link.status, 'inactive');
    assert.deepEqual(link.page, raw.site.inactive.page);
    assert.deepEqual(link.og, raw.site.inactive.og);
    assert.deepEqual(link.destination, active.generalEnquiry);
    link.destination.message = 'changed';
  }
  assert.deepEqual(raw, before);
  assert.deepEqual(recovery.generalEnquiry, active.generalEnquiry);
  for (const link of raw.links) link.status = 'active';
  assert.deepEqual(resolveConfig(raw), active);
});

test('general enquiry is independent of the contact route', async () => {
  const raw = await fixtureConfig();
  raw.links = [];
  assert.deepEqual(resolveConfig(raw).generalEnquiry, raw.site.defaults.destination);
});

test('explicit invalid values never silently inherit', async () => {
  const raw = await fixtureConfig();
  for (const phone of ['', null, false, 0]) {
    raw.links[0].destination = { phone };
    assert.equal(resolveConfig(raw).links[0].destination.phone, phone);
  }
  for (const destination of [null, [], '']) {
    raw.links[0].destination = destination;
    assert.throws(() => resolveConfig(raw), /override object/);
  }
});

test('unknown status and unmatched custom image fail closed', async () => {
  const raw = await fixtureConfig();
  raw.links[0].og = { image: 'custom.jpg' };
  assert.throws(() => resolveConfig(raw), /imageAlt/);
  raw.links[0].status = 'draft';
  assert.throws(() => resolveConfig(raw), /status/);
});

test('loader identifies malformed JSON and missing input', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'smartlink-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = pathToFileURL(dir + sep);
  await writeFile(join(dir, 'site.json'), '{}');
  await assert.rejects(loadConfig(url), { code: 'ENOENT' });
  await writeFile(join(dir, 'links.json'), '[');
  await assert.rejects(loadConfig(url), /Invalid JSON in .*links.json/);
});
