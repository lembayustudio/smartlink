import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureLinks } from '../fixtures/config.mjs';

const exec = promisify(execFile);
const chrome = process.env.CHROME_BIN || (process.env.GITHUB_ACTIONS === 'true' && 'google-chrome');

// This harness exists only on the test server. Generated pages are unmodified.
const harness = `<!doctype html><title>Layout smoke</title>
<body><script>
for (const width of [320, 1024]) {
  for (const path of ['/', '/web/', '/contact/', '/404.html']) {
    const frame = document.createElement('iframe');
    frame.width = width;
    frame.height = 568;
    frame.src = path;
    frame.onload = () => {
      const doc = frame.contentDocument;
      const logo = doc.querySelector('.brand-logo');
      const actions = doc.querySelectorAll('.action-group a');
      const fits = doc.documentElement.scrollWidth <= doc.documentElement.clientWidth;
      const loaded = logo?.naturalWidth > 0 && logo.getBoundingClientRect().width === 220;
      const sized = actions.length === 2 && actions[0].offsetHeight >= 52 && actions[1].offsetHeight >= 44;
      const visible = doc.querySelector('h1')?.offsetHeight > 0 && actions.length === 2 &&
        [...actions].every(a => a.offsetWidth > 0 && a.getBoundingClientRect().left >= 0);
      frame.dataset.result = fits && loaded && sized && visible ? 'ok' :
        JSON.stringify({width, path, fits, loaded, sized, visible});
    };
    document.body.append(frame);
  }
}
</script></body>`;

test('Chrome renders four templates at 320 and 1024 CSS pixels', {
  skip: chrome ? false : 'Set CHROME_BIN locally. Required in GitHub Actions.',
  timeout: 60_000,
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['config', 'src', 'scripts']) {
    await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true });
  }
  const links = JSON.parse(await readFile(fixtureLinks, 'utf8'));
  links[0].status = 'inactive';
  await writeFile(join(root, 'config/links.json'), JSON.stringify(links));
  await exec(process.execPath, [join(root, 'scripts/build.mjs')]);
  const dist = join(root, 'dist');
  const routes = new Map([['/smoke', ['text/html', harness]]]);
  for (const path of ['/', '/web/', '/contact/', '/404.html']) {
    const file = path.endsWith('/') ? path + 'index.html' : path;
    const html = await readFile(join(dist, file), 'utf8');
    routes.set(path, ['text/html', html]);
    const css = html.match(/href="(\/assets\/css\/main\.[a-f0-9]+\.css)"/)[1];
    routes.set(css, ['text/css', await readFile(join(dist, css))]);
  }
  const logo = '/assets/images/lembayu-logo.svg';
  routes.set(logo, ['image/svg+xml', await readFile(join(dist, logo))]);
  const server = createServer((req, res) => {
    const route = routes.get(req.url);
    if (!route) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': route[0] }).end(route[1]);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const { stdout } = await exec(chrome, [
      '--headless', '--disable-background-networking', '--no-first-run', '--dump-dom',
      '--user-data-dir=' + join(root, 'profile'),
      'http://127.0.0.1:' + server.address().port + '/smoke',
    ], { timeout: 45_000 });
    const frames = stdout.match(/<iframe [^>]+>/g) || [];
    assert.equal(frames.length, 8);
    for (const frame of frames) assert.match(frame, /data-result="ok"/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
