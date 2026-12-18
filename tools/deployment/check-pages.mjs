// Linux CI, run from the repository root after npm run verify.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyHeaders } from '../../scripts/headers.mjs';
import './check-lock.mjs';

const read = path => readFileSync(path, 'utf8');
const cli = 'tools/deployment/node_modules/.bin/wrangler';
const version = read('.wrangler-version').trim();
const headers = read('dist/_headers');
verifyHeaders(headers);
const fields = headers.trimEnd().split('\n').slice(1).map(line => line.trim().split(': '));
const origin = 'http://127.0.0.1:8877';
const get = path => fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
assert.ok(!existsSync('functions'), 'Unexpected Pages Functions');
const files = readdirSync('dist', { recursive: true, withFileTypes: true });
for (const file of files) {
  assert.ok(file.isFile() || file.isDirectory(), file.name);
  assert.doesNotMatch(file.name, /^(?:_worker\.js|_routes\.json|_redirects|functions|\..*)$/i);
}

async function probe(path, status, file, location) {
  const response = await get(path);
  assert.equal(response.status, status, path);
  for (const [name, value] of fields) {
    assert.equal(response.headers.get(name), value, path + ' ' + name);
  }
  if (location) assert.equal(response.headers.get('location'), location);
  const body = Buffer.from(await response.arrayBuffer());
  if (file) assert.ok(body.equals(readFileSync(file)), 'Byte mismatch: ' + path);
  console.log(status, path);
}

async function smoke() {
  await probe('/', 200, 'dist/index.html');
  for (const { slug } of JSON.parse(read('config/links.json'))) {
    await probe('/' + slug, 308, null, '/' + slug + '/');
    await probe('/' + slug + '/', 200, 'dist/' + slug + '/index.html');
  }
  for (const file of files) {
    if (!file.isFile() || file.name.endsWith('.html') || file.name === '_headers') continue;
    const path = join(file.parentPath, file.name);
    await probe(path.slice('dist'.length), 200, path);
  }
  for (const path of ['/missing/dep04', '/config/site.json', '/config/links.json']) {
    await probe(path, 404, 'dist/404.html');
  }

  // DEP04-F01: distinguish a specific emulator diagnostic from a served
  // control file. Never apply this exception to staging or production.
  const control = await get('/_headers');
  const body = await control.text();
  if (control.status === 502 && version === '4.176.0') {
    assert.equal(body, "[wrangler] Could not serve static asset: Error: ENOTDIR: not a directory, lstat '" +
      process.cwd() + "/dist/_headers/index.html'");
    console.warn('::warning::DEP04-F01 confirmed in Pages dev only. Require 404 on live /_headers.');
  } else {
    assert.equal(control.status, 404, '/_headers');
    assert.equal(body, read('dist/404.html'));
    console.log('404 /_headers');
  }
}

const home = mkdtempSync(join(tmpdir(), 'pages-verify-'));
const env = { HOME: home, PATH: process.env.PATH, CI: 'true', WRANGLER_SEND_METRICS: 'false' };
let server;
try {
  const inspect = args => execFileSync(cli, args, { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(inspect(['--version']).trim(), version);
  // Help only. There is no Pages deploy dry-run flag.
  const help = inspect(['pages', 'deploy', '--help']);
  for (const flag of ['--project-name', '--branch', '--commit-hash']) assert.ok(help.includes(flag));
  server = spawn(cli, ['pages', 'dev', 'dist', '--ip', '127.0.0.1', '--port', '8877'],
    { env, detached: true, stdio: 'inherit' });
  const deadline = Date.now() + 45000;
  while (true) {
    assert.equal(server.exitCode, null, 'Pages dev stopped during startup');
    try {
      const response = await get('/');
      await response.body?.cancel();
      if (response.status === 200) break;
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
    }
    assert.ok(Date.now() < deadline, 'Pages dev startup timeout');
    await delay(250);
  }
  await smoke();
} finally {
  if (server?.pid && server.exitCode === null) process.kill(-server.pid, 'SIGTERM');
  rmSync(home, { recursive: true, force: true });
}
