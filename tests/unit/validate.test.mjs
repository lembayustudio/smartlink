import { deflateSync } from 'node:zlib';
import { fixtureConfig } from '../fixtures/config.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunk, makePng } from '../fixtures/png.mjs';
import { loadConfig, resolveConfig } from '../../scripts/config.mjs';
import { loadValidatedConfig, validateConfig, validateResolved } from '../../scripts/validate.mjs';

const root = new URL('../../', import.meta.url);
const fixture = new URL('../fixtures/invalid-links.json', import.meta.url);
const approved = new URL('src/assets/images/og/', root);

async function temporaryDir(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'smartlink-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('current configuration resolves without errors', async () => {
  const raw = await loadConfig();
  const { config, errors } = await validateConfig(raw);
  assert.deepEqual(errors, []);
  assert.deepEqual(config, resolveConfig(raw));
  assert.deepEqual(await loadValidatedConfig(), resolveConfig(raw));
});

test('collects independent errors, including inactive overrides, before resolution', async () => {
  const raw = await fixtureConfig();
  raw.links = JSON.parse(await readFile(fixture, 'utf8'));
  const { config, errors } = await validateConfig(raw);
  assert.equal(config, undefined);
  for (const problem of ['destination.type', 'destination.phone', 'destination.message',
    'og.image:', 'og.imageAlt', 'duplicate slug', 'reserved slug', 'unknown field "html"',
    'unknown field "unexpected"', 'page.title', 'page.description', 'expected active or inactive']) {
    assert.ok(errors.some(error => error.includes(problem)), problem);
  }
});

test('invalid containers and nested properties are rejected without exceptions', async () => {
  for (const value of [null, false, [], {}, { site: [], links: {} }, { links: [null] }]) {
    assert.ok((await validateConfig(value)).errors.length);
  }
  const raw = await fixtureConfig();
  raw.site.defaults.og.extra = true;
  raw.site.inactive.page.description = ' ';
  raw.site.defaults.destination.constructor = 1;
  raw.links[0].og = JSON.parse('{"__proto__":{}}');
  raw.links[1].destination = null;
  raw.links[2].page = [];
  assert.equal((await validateConfig(raw)).errors.length, 6);
});

test('rejects unsafe, non-canonical and reserved slugs', async () => {
  const raw = await fixtureConfig();
  const invalid = ['assets', '404', 'index', 'cdn-cgi', 'a/b', 'a%2fb', 'A', '-abc', 'a-', 'x?y',
    '', ' ', '..', 'file.html', 'é', null, 1];
  raw.links = invalid.map(slug => ({ ...raw.links[0], slug }));
  assert.equal((await validateConfig(raw)).errors.length, invalid.length);
  raw.links = [{ ...raw.links[0], slug: 'web-2026' }];
  assert.deepEqual((await validateConfig(raw)).errors, []);
});

test('only approved HTTPS origins and English UI are accepted', async () => {
  const raw = await fixtureConfig();
  for (const value of ['http://lembayu.com', 'https://lembayu.com@evil.invalid', '//lembayu.com',
    'https://lembayu.com.evil.invalid', 'https://lembayu.com/path', 'https://lembayu.com?url=a',
    'https://lembayu.com#test', 'https://lembayu.com:444', 1]) {
    raw.site.websiteUrl = value;
    assert.match((await validateConfig(raw)).errors[0], /websiteUrl/);
  }
  raw.site.websiteUrl = 'https://lembayu.com/';
  raw.site.baseUrl = 'https://lembayu.com';
  raw.site.language = 'ms';
  assert.equal((await validateConfig(raw)).errors.length, 2);
});

test('WhatsApp values must be well-formed and invalid overrides cannot inherit', async () => {
  const raw = await fixtureConfig();
  const invalid = [null, 60123456, '', '+60123', '01234', ' 60123', '601 234', '60123\n',
    '1'.repeat(16), '１２３', '60?text=x'];
  raw.links = invalid.map((phone, i) => ({ ...raw.links[0], slug: 'link-' + i, destination: { phone } }));
  assert.equal((await validateConfig(raw)).errors.length, invalid.length);
  raw.links = [];
  raw.site.defaults.destination = { type: 'whatsapp', phone: '1'.repeat(15), message: 'Hi & 👋\n#1' };
  assert.deepEqual((await validateConfig(raw)).errors, []);
  raw.site.defaults.destination.message = '\ud800';
  assert.match((await validateConfig(raw)).errors[0], /message/);
});

test('resolved records must be complete, including inherited fields', async () => {
  const result = resolveConfig(await fixtureConfig());
  delete result.links[0].destination.type;
  delete result.links[1].og.imageAlt;
  result.generalEnquiry.phone = '';
  assert.equal(validateResolved(result).length, 3);
});

test('only safe local image names are accepted', async () => {
  const raw = await fixtureConfig();
  const invalid = ['../file.jpg', '/file.png', 'dir/file.jpg', 'dir\\file.png', 'url.svg', 'a%2fb.jpg',
    'https://example.org/file.jpg', 'a.jpg?x=1', 'a.jpg#fragment', 'a\0.jpg'];
  raw.links = invalid.map((image, i) => ({
    ...raw.links[0], slug: 'link-' + i, og: { image, imageAlt: 'Example' },
  }));
  const { errors } = await validateConfig(raw);
  assert.equal(errors.length, invalid.length);
  assert.ok(errors.every(error => error.includes('filename')));
});

test('CLI exits nonzero for invalid files, uses module paths and never writes dist', async t => {
  const dir = await temporaryDir(t);
  await cp(new URL('scripts/', root), join(dir, 'scripts'), { recursive: true });
  await cp(new URL('config/', root), join(dir, 'config'), { recursive: true });
  const script = join(dir, 'scripts/validate.mjs');
  const run = () => spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ENOENT/);
  await cp(approved, join(dir, 'src/assets/images/og'), { recursive: true });
  assert.match(execFileSync(process.execPath, [script], { encoding: 'utf8' }), /Validated/);
  await copyFile(fixture, join(dir, 'config/links.json'));
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /duplicate slug/);
  assert.match(invalid.stderr, /reserved slug/);
  await writeFile(join(dir, 'config/site.json'), '{');
  assert.match(run().stderr, /Invalid JSON/);
  await mkdir(join(dir, 'dist')); // Fails if validation created an output directory.
});

async function imageFixture(t) {
  const raw = await fixtureConfig();
  const dir = await temporaryDir(t);
  await cp(approved, dir, { recursive: true });
  raw.links[0].status = 'inactive';
  raw.links[0].og = { image: 'sample.png', imageAlt: 'Test card' };
  return async (bytes, name = 'sample.png') => {
    raw.links[0].og.image = name;
    await writeFile(join(dir, name), bytes);
    return validateConfig(raw, dir);
  };
}

test('PNG size target warns above 300 KB and hard limit rejects above 1 MB', async t => {
  const check = await imageFixture(t);
  for (const size of [300_000, 300_001, 1_000_000]) {
    const result = await check(makePng(1200, size));
    assert.deepEqual(result.errors, []);
    assert.equal(result.warnings.length, Number(size > 300_000));
  }
  assert.match((await check(makePng(1200, 1_000_001))).errors[0], /1 MB/);
});

test('rejects mismatched formats, truncation, bad CRC and wrong PNG/JPEG dimensions', async t => {
  const check = await imageFixture(t);
  const png = makePng();
  const jpg = await readFile(new URL('og-default-final.jpg', approved));
  assert.match((await check(makePng(1199))).errors[0], /1200x630/);
  assert.match((await check(png, 'sample.jpg')).errors[0], /mismatched/);
  assert.match((await check(jpg)).errors[0], /mismatched/);
  assert.match((await check(jpg.subarray(0, -2), 'sample.jpeg')).errors[0], /invalid/);
  png[31] ^= 1;
  assert.match((await check(png)).errors[0], /invalid/);
  const frame = jpg.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frame > 0);
  jpg.writeUInt16BE(631, frame + 5);
  assert.match((await check(jpg, 'sample.jpg')).errors[0], /1200x630/);
});

test('a symlink cannot supply a referenced image', async t => {
  const dir = await temporaryDir(t);
  const raw = await fixtureConfig();
  await cp(approved, dir, { recursive: true });
  await symlink(new URL('og-default-final.jpg', approved), join(dir, 'alias.jpg'));
  raw.site.defaults.og.image = 'alias.jpg';
  assert.match((await validateConfig(raw, dir)).errors[0], /symlinks/);
});

test('dormant OG artwork needs valid compressed PNG rows and JPEG scan headers', async t => {
  const check = await imageFixture(t);
  const png = makePng();
  const header = png.subarray(16, 29);
  const card = data => Buffer.concat([
    png.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', data.subarray(0, 5)),
    chunk('IDAT', data.subarray(5)), chunk('IEND', Buffer.alloc(0)),
  ]);
  const bytes = (1200 * 3 + 1) * 630;
  const rows = Buffer.alloc(bytes);
  assert.deepEqual((await check(card(deflateSync(rows)))).errors, []);
  rows[3601] = 5;
  for (const data of [Buffer.from('not zlib'), deflateSync(rows), deflateSync(Buffer.alloc(bytes - 1)),
    deflateSync(Buffer.alloc(bytes + 1))]) {
    assert.match((await check(card(data))).errors[0], /invalid or mismatched/);
  }
  // 16-bit RGBA with 1,182 filter bytes across seven Adam7 passes.
  header[8] = 16;
  header[9] = 6;
  header[12] = 1;
  assert.deepEqual((await check(card(deflateSync(Buffer.alloc(1200 * 630 * 8 + 1182))))).errors, []);
  const jpeg = await readFile(new URL('og-default-final.jpg', approved));
  const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(scan > 0);
  jpeg[scan + 4] = 0;
  assert.match((await check(jpeg, 'sample.jpg')).errors[0], /invalid or mismatched/);
});
