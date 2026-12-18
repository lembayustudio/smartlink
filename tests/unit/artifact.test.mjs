import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archive, digest, manifest, pack, verify, verifyDownload } from '../../tools/deployment/artifact.mjs';

const metadata = { commit: 'fixture', tree: 'tree', run: '15', attempt: '1' };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'artifact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  const bundle = join(root, 'bundle');
  mkdirSync(dist);
  for (const file of ['index.html', '404.html', '_headers']) writeFileSync(join(dist, file), file);
  const expected = digest(manifest(root));
  return { root, dist, bundle, expected, build: () => pack(root, bundle, metadata, expected) };
}

for (const [name, change] of [
  ['altered content', dir => writeFileSync(join(dir, 'index.html'), 'changed')],
  ['missing file', dir => rmSync(join(dir, '404.html'))],
  ['extra file', dir => writeFileSync(join(dir, 'extra.txt'), 'extra')],
  ['hidden file', dir => writeFileSync(join(dir, '.env'), 'fixture')],
  ['symlink', dir => symlinkSync('index.html', join(dir, 'extra'))],
  ['hard link', dir => linkSync(join(dir, 'index.html'), join(dir, 'extra'))],
]) {
  test('reject post-build ' + name, t => {
    const { dist, build } = fixture(t);
    change(dist);
    assert.throws(build, /dist changed|Invalid file|Missing file|did not match/);
  });
}

// The CI packaging commands require GNU tar, zip and unzip.
const linux = { skip: process.platform !== 'linux' };
test('normalized tar reproduces across mtimes and binds the original run', linux, t => {
  const { root, dist, bundle, build } = fixture(t);
  const hashes = build();
  utimesSync(join(dist, '_headers'), 1, 1);
  assert.equal(digest(archive(root)), hashes.archive);
  for (const field of ['commit', 'tree', 'run', 'attempt']) {
    assert.throws(() => verify(bundle, { ...metadata, [field]: 'other' }, hashes), /identity/);
  }
  writeFileSync(join(bundle, 'extra'), 'unexpected');
  assert.throws(() => verify(bundle, metadata, hashes), assert.AssertionError);
});

test('reject tar or manifest substitution even when local metadata is present', linux, t => {
  const { bundle, build } = fixture(t);
  const hashes = build();
  for (const file of ['dist.tar', 'SHA256SUMS']) {
    const path = join(bundle, file);
    const bytes = readFileSync(path);
    writeFileSync(path, 'modified');
    assert.throws(() => verify(bundle, metadata, hashes), /digest mismatch/);
    writeFileSync(path, bytes);
  }
});

test('reject changed payload even if the tar digest is recomputed', linux, t => {
  const { root, dist, bundle, build } = fixture(t);
  const hashes = build();
  writeFileSync(join(dist, 'index.html'), 'different');
  const tar = archive(root);
  writeFileSync(join(bundle, 'dist.tar'), tar);
  hashes.archive = digest(tar);
  writeFileSync(join(bundle, 'source.json'), JSON.stringify({ ...metadata, ...hashes }, null, 2) + '\n');
  assert.throws(() => verify(bundle, metadata, hashes), /inventory mismatch/);
});

test('round-trip raw ZIP and reject a different outer digest', linux, t => {
  const { root, bundle, build } = fixture(t);
  const hashes = build();
  const downloaded = join(root, 'downloaded');
  mkdirSync(downloaded);
  const zip = join(downloaded, 'artifact.zip');
  execFileSync('zip', ['-q', zip, 'dist.tar', 'SHA256SUMS', 'source.json'], { cwd: bundle });
  verifyDownload(downloaded, metadata, hashes, digest(readFileSync(zip)));
  assert.throws(() => verifyDownload(downloaded, metadata, hashes, '0'.repeat(64)), /digest mismatch/);
});
