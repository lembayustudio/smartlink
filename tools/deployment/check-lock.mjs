// Run before npm ci. Only the isolated tools directory gets dependencies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const version = read('../../.wrangler-version').trim();
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(process.versions.node, read('../../.nvmrc').trim());
const manifest = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
assert.equal(manifest.private, true);
assert.deepEqual(manifest.dependencies, { wrangler: version });
assert.equal(lock.lockfileVersion, 3);
assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
const cli = lock.packages['node_modules/wrangler'];
assert.equal(cli.version, version);
assert.equal(cli.resolved, 'https://registry.npmjs.org/wrangler/-/wrangler-' + version + '.tgz');
assert.equal(cli.integrity, 'sha512-dqkn9gfTwHyv5e+H2QgCWJu4/LmY4YSQWPJkAOXqbpinOWr5fknltH9xJt6/FidaV32DtgK7yR0J6dlMQFI0KQ==');
for (const [name, entry] of Object.entries(lock.packages)) {
  if (!name) continue;
  assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, name);
  assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
}
console.log('Verified Wrangler pin and lockfile sources:', version);
