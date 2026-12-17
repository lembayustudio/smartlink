import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render } from '../../scripts/render.mjs';
import { promote, verifyFiles, writeOutput } from '../../scripts/output.mjs';

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const files = new Map([['index.html', Buffer.from('ok')]]);

test('render escapes text and quoted attributes in a single pass', () => {
  assert.equal(render('<p title="{{text}}">{{text}}</p>', { text: '<"&\'>' }),
    '<p title="&lt;&quot;&amp;&#39;&gt;">&lt;&quot;&amp;&#39;&gt;</p>');
  assert.equal(render('{{text}}', { text: '{{other}} $&' }), '&#123;&#123;other&#125;&#125; $&amp;');
  assert.throws(() => render('{{constructor}}', {}), /Missing/);
  assert.throws(() => render('{{>missing}}', {}), /Unresolved/);
  assert.throws(() => render('{{broken', {}), /Unresolved/);
});

test('verification rejects missing, modified, unexpected and symlinked files', async t => {
  const dir = await workspace(t);
  const path = join(dir, 'index.html');
  await assert.rejects(verifyFiles(dir, files), /Missing/);
  await writeFile(path, 'no');
  await assert.rejects(verifyFiles(dir, files), /Invalid/);
  await writeFile(path, 'ok');
  await verifyFiles(dir, files);
  await symlink(path, join(dir, 'extra'));
  await assert.rejects(verifyFiles(dir, files), /Unexpected/);
  await rm(join(dir, 'extra'));
  await writeFile(join(dir, 'config.json'), '{}');
  await assert.rejects(verifyFiles(dir, files), /Unexpected/);
});

test('an empty or unsafe manifest never creates staging or replaces output', async t => {
  const root = await workspace(t);
  await assert.rejects(writeOutput(root, new Map()), /Empty/);
  for (const name of ['../bad', '/bad', 'nested/../bad', 'a\\..\\b', 'C:/bad']) {
    await assert.rejects(writeOutput(root, new Map([[name, 'bad']])), /Invalid output path/);
  }
  assert.deepEqual(await readdir(root), []);
});

test('verification failure preserves the previous output and removes staging', async t => {
  const root = await workspace(t);
  await writeOutput(root, files);
  await assert.rejects(writeOutput(root, new Map([['index.html', Buffer.alloc(0)]])), /Invalid output/);
  await verifyFiles(join(root, 'dist'), files);
  assert.deepEqual(await readdir(root), ['dist']);
});

test('promotion rolls back if the second rename fails', async t => {
  const root = await workspace(t);
  await writeOutput(root, files);
  const dist = join(root, 'dist');
  await assert.rejects(promote(join(root, 'missing'), dist, join(root, 'previous')), { code: 'ENOENT' });
  await verifyFiles(dist, files);
  assert.deepEqual(await readdir(root), ['dist']);
});

test('an existing build lock and recovery directory are left untouched', async t => {
  const root = await workspace(t);
  const previous = join(root, '.smartlink-build', 'previous');
  await mkdir(previous, { recursive: true });
  await writeFile(join(previous, 'index.html'), 'saved');
  await assert.rejects(writeOutput(root, files), { code: 'EEXIST' });
  assert.equal(await readFile(join(previous, 'index.html'), 'utf8'), 'saved');
});

test('dist cannot be a symlink', async t => {
  const root = await workspace(t);
  await symlink(root, join(root, 'dist'), 'dir');
  await assert.rejects(writeOutput(root, files), /regular directory/);
  assert.deepEqual(await readdir(root), ['dist']);
});
