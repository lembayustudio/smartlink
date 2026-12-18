// Linux verification only. The archive contains dist/ and no release metadata.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha256 = /^[a-f0-9]{64}$/;
const members = ['SHA256SUMS', 'dist.tar', 'source.json'];
const run = (cmd, args, cwd) => execFileSync(cmd, args, {
  cwd, env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' },
  maxBuffer: 128 * 1024 * 1024,
});

export function manifest(root) {
  const names = [];
  function walk(dir) {
    const path = join(root, dir);
    assert.ok(lstatSync(path).isDirectory(), 'Invalid directory: ' + dir);
    const items = readdirSync(path);
    assert.ok(items.length, 'Empty directory: ' + dir);
    for (const item of items) {
      assert.match(item, /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/);
      const name = dir + '/' + item;
      const stat = lstatSync(join(root, name));
      if (stat.isDirectory()) walk(name);
      else {
        assert.ok(stat.isFile() && stat.nlink === 1 && stat.size > 0 && !(stat.mode & 0o111),
          'Invalid file: ' + name);
        names.push(name);
      }
    }
  }
  walk('dist');
  for (const name of ['dist/index.html', 'dist/404.html', 'dist/_headers']) {
    assert.ok(names.includes(name), 'Missing file: ' + name);
  }
  return names.sort().map(name => digest(readFileSync(join(root, name))) + '  ' + name + '\n').join('');
}

export function archive(root) {
  return run('tar', ['--format=ustar', '--sort=name', '--mtime=@0', '--owner=0',
    '--group=0', '--numeric-owner', '--mode=u=rwX,go=rX', '-cf', '-', 'dist'], root);
}

function source(metadata, hashes) {
  return JSON.stringify({ ...metadata, ...hashes }, null, 2) + '\n';
}

// Check the independent digests before parsing the tar. Accept only canonical
// regular files and directories, and never execute anything in the payload.
export function verify(bundle, metadata, hashes, onVerified) {
  assert.deepEqual(readdirSync(bundle).sort(), members);
  for (const name of members) {
    const stat = lstatSync(join(bundle, name));
    assert.ok(stat.isFile() && stat.nlink === 1, 'Invalid bundle member');
  }
  const tar = resolve(bundle, 'dist.tar');
  const sums = readFileSync(join(bundle, 'SHA256SUMS'));
  assert.equal(digest(sums), hashes.manifest, 'Manifest digest mismatch');
  assert.equal(digest(readFileSync(tar)), hashes.archive, 'Archive digest mismatch');
  assert.equal(readFileSync(join(bundle, 'source.json'), 'utf8'), source(metadata, hashes),
    'Build identity mismatch');
  const temp = mkdtempSync(join(tmpdir(), 'smartlink-check-'));
  try {
    const listing = run('tar', ['--quoting-style=escape', '-tvf', tar], temp).toString();
    for (const line of listing.trimEnd().split('\n')) {
      assert.match(line, /^[-d][rwx-]{9}\s+\S+\s+\d+\s+\S+\s+\S+\s+dist\/(?:[\w-][\w.-]*\/)*(?:[\w-][\w.-]*)?$/);
    }
    run('tar', ['--no-same-owner', '--no-same-permissions', '-xf', tar], temp);
    assert.equal(digest(manifest(temp)), hashes.manifest, 'File inventory mismatch');
    assert.equal(digest(archive(temp)), hashes.archive, 'Non-canonical archive');
    if (onVerified) onVerified(join(temp, 'dist'));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function pack(root, bundle, metadata, expected) {
  const sums = manifest(root);
  assert.equal(digest(sums), expected, 'dist changed after build');
  const bytes = archive(root);
  const hashes = { archive: digest(bytes), manifest: expected };
  mkdirSync(bundle);
  writeFileSync(join(bundle, 'dist.tar'), bytes);
  writeFileSync(join(bundle, 'SHA256SUMS'), sums);
  writeFileSync(join(bundle, 'source.json'), source(metadata, hashes));
  verify(bundle, metadata, hashes);
  return hashes;
}

// The CI job supplies independent inner digests. Cross-run checks instead
// anchor the whole ZIP to GitHub's immutable artifact ID and API digest.
export function verifyDownload(directory, metadata, hashes, expectedZip) {
  assert.match(hashes.archive, sha256);
  assert.match(hashes.manifest, sha256);
  inspectDownload(directory, metadata, expectedZip, undefined, hashes);
}

export function inspectDownload(directory, metadata, expectedZip, onVerified, expectedHashes) {
  assert.match(expectedZip, sha256);
  const entries = readdirSync(directory);
  assert.equal(entries.length, 1, 'Expected one downloaded artifact');
  const zip = resolve(directory, entries[0]);
  assert.ok(lstatSync(zip).isFile());
  assert.equal(digest(readFileSync(zip)), expectedZip, 'GitHub artifact digest mismatch');
  const temp = mkdtempSync(join(tmpdir(), 'smartlink-zip-'));
  try {
    assert.deepEqual(run('unzip', ['-Z1', zip], temp).toString().trimEnd().split('\n').sort(), members);
    for (const name of members) {
      writeFileSync(join(temp, name), run('unzip', ['-p', zip, name], temp));
    }
    const hashes = {
      archive: digest(readFileSync(join(temp, 'dist.tar'))),
      manifest: digest(readFileSync(join(temp, 'SHA256SUMS'))),
    };
    if (expectedHashes) assert.deepEqual(hashes, expectedHashes, 'Producer hashes differ');
    verify(temp, metadata, hashes, onVerified);
    return hashes;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const env = process.env;
  const git = ref => run('git', ['rev-parse', ref], '.').toString().trim();
  const output = (key, value) => appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
  const metadata = {
    repository: env.GITHUB_REPOSITORY, commit: git('HEAD'), tree: git('HEAD^{tree}'),
    run: env.GITHUB_RUN_ID, attempt: env.BUILD_ATTEMPT || env.GITHUB_RUN_ATTEMPT,
  };
  assert.equal(metadata.commit, env.GITHUB_SHA);
  assert.match(metadata.run, /^\d+$/);
  assert.match(metadata.attempt, /^\d+$/);
  const [mode, dir] = process.argv.slice(2);
  if (mode === 'snapshot') {
    output('manifest', digest(manifest('.')));
  } else if (mode === 'pack') {
    const hashes = pack('.', dir, metadata, env.MANIFEST_SHA);
    output('archive', hashes.archive);
    output('attempt', metadata.attempt);
  } else if (mode === 'verify') {
    const hashes = { archive: env.ARCHIVE_SHA, manifest: env.MANIFEST_SHA };
    const zip = env.ARTIFACT_DIGEST.replace(/^sha256:/, '');
    assert.match(env.ARTIFACT_ID, /^\d+$/);
    verifyDownload(dir, metadata, hashes, zip);
    const receipt = { ...metadata, ...hashes, artifactId: env.ARTIFACT_ID, zip };
    console.log('Artifact verified', receipt);
    appendFileSync(env.GITHUB_STEP_SUMMARY, '### Verified Pages artifact\n\n' +
      Object.entries(receipt).map(([k, v]) => '- ' + k + ' `' + v + '`').join('\n') + '\n');
  } else throw new Error('Expected snapshot, pack or verify');
}
