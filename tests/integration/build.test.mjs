import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function project(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['config', 'src', 'scripts']) {
    await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true });
  }
  const dist = join(root, 'dist');
  const links = join(root, 'config', 'links.json');
  function run(failure) {
    const result = spawnSync(process.execPath, [join(root, 'scripts/build.mjs')], {
      cwd: tmpdir(), encoding: 'utf8',
    });
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) assert.match(result.stderr, failure);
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
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html, /{{|Placeholder:|<script/);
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
    [links, '[{}]', /slug: required/],
    [join(root, 'src/assets/images/og/og-default-final.jpg'), 'invalid', /invalid or mismatched/],
    [join(root, 'src/templates/document.html'), '{{unknown}}', /Missing template value/],
    [join(root, 'src/templates/partials/head.html'), '', /Incomplete document/],
    [join(root, 'src/_headers'), '', /Missing noindex/],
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
