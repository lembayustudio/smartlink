import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { click, openTab, response, until, waitForPage } from '../fixtures/chrome.mjs';
import { fixtureConfig } from '../fixtures/config.mjs';

const chrome = process.env.CHROME_BIN || (process.env.GITHUB_ACTIONS === 'true' && 'google-chrome');
const origin = 'https://smartlink.test';

test('Chrome navigation with intercepted destinations', {
  skip: chrome ? false : 'Set CHROME_BIN locally. Required in GitHub Actions.',
  timeout: 90_000,
}, async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'navigation-'));
  try {
    for (const dir of ['config', 'src', 'scripts']) {
      await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true });
    }
    const { site, links } = await fixtureConfig();
    links[0].status = 'inactive';
    links[1].destination = { phone: '60123456789', message: "Let's go & + ? # 👋" };
    await writeFile(join(root, 'config/links.json'), JSON.stringify(links));
    await promisify(execFile)(process.execPath, [join(root, 'scripts/build.mjs')]);

    const routes = new Map();
    const icons = new Map();
    for (const [name, type] of [['favicon.svg', 'image/svg+xml'], ['favicon.ico', 'image/x-icon'],
      ['apple-touch-icon.png', 'image/png']]) {
      const bytes = await readFile(join(root, 'dist', name));
      routes.set('/' + name, response(bytes, type));
      icons.set('/' + name, bytes.length);
    }
    const iconRequests = [];
    const unexpected = new Set();
    const path = '/web/?phone=123&text=injected&url=https://other.test/#ignore';
    routes.set('/start', response(`<a id="start" href="${path}">Start</a>`));
    for (const route of ['/', '/web/', '/contact/', '/missing/']) {
      const missing = route === '/missing/';
      const file = missing ? '404.html' : route.slice(1) + 'index.html';
      const html = await readFile(join(root, 'dist', file), 'utf8');
      routes.set(route, response(html, 'text/html', missing ? 404 : 200));
      for (const [, asset, ext] of html.matchAll(/(?:href|src)="(\/assets\/[^"]+\.(js|css|svg))"/g)) {
        const type = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[ext];
        routes.set(asset, response(await readFile(join(root, 'dist', asset)), type));
      }
    }
    const target = d => new URL('https://wa.me/' + d.phone + '?text=' + encodeURIComponent(d.message)).href;
    const active = target(links[1].destination);
    const general = target(site.defaults.destination);

    // Apply the built policy to top-level pages and their assets. The local
    // start page is outside the application, and the layout iframe harness
    // intentionally runs separately from this frame-denying policy.
    const headers = (await readFile(join(root, 'dist', '_headers'), 'utf8'))
      .split(/\r?\n/).slice(1).filter(Boolean).map(line => {
        const colon = line.indexOf(':');
        return { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() };
      });
    assert.equal(headers.length, 6);
    for (const [path, route] of routes) {
      if (path !== '/start') route.responseHeaders.push(...headers);
    }

    const attempts = [];
    const scripts = [];
    let mode;
    // Fulfil every request inside Chrome, including WhatsApp and the studio website.
    const tab = await openTab(t, chrome, join(root, 'profile'), (url, type) => {
      const request = new URL(url);
      if (request.origin !== origin) {
        if (type !== 'Document') {
          // Chrome may request a favicon for the synthetic destination page.
          if (request.pathname !== '/favicon.ico') unexpected.add(request.origin + request.pathname);
          return response('', 'text/plain', 404);
        }
        attempts.push(url);
        if (mode === 'blocked') return { responseCode: 204 };
        return response('<title>Intercepted</title>');
      }
      if (icons.has(request.pathname)) iconRequests.push(request.pathname);
      if (!routes.has(request.pathname)) unexpected.add(request.pathname);
      if (request.pathname.endsWith('.js')) {
        scripts.push(request.pathname);
        if (mode === 'missing') return response('', 'text/javascript', 404);
      }
      return routes.get(request.pathname) || response('', 'text/plain', 404);
    });
    const history = () => tab('Page.getNavigationHistory');
    async function checkReferrer() {
      const { result } = await tab('Runtime.evaluate', { expression: 'document.referrer' });
      assert.equal(result.value, '', 'external destination should not receive a referrer');
    }
    async function visit(route) {
      attempts.length = scripts.length = 0;
      const url = origin + route;
      const navigation = await tab('Page.navigate', { url });
      assert.equal(navigation.errorText, undefined);
      await waitForPage(tab, url);
    }

    await t.test('one automatic replacement ignores URL input and Back returns to the source', async () => {
      await visit('/start');
      await click(tab, '#start');
      await waitForPage(tab, active);
      await checkReferrer();
      const { entries, currentIndex } = await history();
      const prior = entries[currentIndex - 1];
      assert.equal(prior.url, origin + '/start');
      await tab('Page.navigateToHistoryEntry', { entryId: prior.id });
      await waitForPage(tab, prior.url);
      assert.deepEqual(attempts, [active]);
      assert.equal(scripts.length, 1);
    });

    for (const scenario of ['disabled', 'missing', 'blocked']) {
      await t.test('manual CTA works with redirect ' + scenario, async () => {
        mode = scenario;
        await tab('Emulation.setScriptExecutionDisabled', { value: mode === 'disabled' });
        await visit(path.replace('injected', scenario));
        if (mode === 'blocked') await until('blocked attempt', () => attempts.length);
        assert.deepEqual(attempts, mode === 'blocked' ? [active] : []);
        if (mode !== 'disabled') assert.equal(scripts.length, 1);
        attempts.length = 0;
        mode = 'manual';
        await click(tab, 'main a.action-primary');
        await waitForPage(tab, active);
        await checkReferrer();
        assert.deepEqual(attempts, [active]);
      });
    }
    mode = 'manual';
    for (const route of ['/', '/contact/', '/missing/']) {
      await t.test(route + ' stays put and offers website and general enquiry', async () => {
        for (const [action, expected] of [['primary', new URL(site.websiteUrl).href], ['secondary', general]]) {
          await visit(route);
          assert.deepEqual(scripts, []);
          assert.deepEqual(attempts, []);
          await click(tab, 'main a.action-' + action);
          await waitForPage(tab, expected);
          await checkReferrer();
          assert.deepEqual(attempts, [expected]);
        }
      });
    }
    await t.test('the response policy allows local styles and logo on all four templates', async () => {
      await tab('Emulation.setScriptExecutionDisabled', { value: true });
      try {
        for (const route of ['/', '/web/', '/contact/', '/missing/']) {
          await visit(route);
          const { result } = await tab('Runtime.evaluate', {
            expression: `document.querySelector('.brand-logo').naturalWidth > 0 &&
              getComputedStyle(document.querySelector('.action-primary')).display === 'flex'`,
          });
          assert.equal(result.value, true, route);
        }
      } finally {
        await tab('Emulation.setScriptExecutionDisabled', { value: false });
      }
    });
    await t.test('keyboard focus rings stay visible in short viewports', async () => {
      async function tabTo(page, action, reverse = false) {
        for (const type of ['rawKeyDown', 'keyUp']) {
          await tab('Input.dispatchKeyEvent', {
            type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: reverse ? 8 : 0,
          });
        }
        const label = `${page} ${reverse ? 'Shift+Tab' : 'Tab'} to ${action}`;
        await until(label, async () => {
          const { result } = await tab('Runtime.evaluate', {
            expression: `(() => {
              const link = document.activeElement;
              const rect = link.getBoundingClientRect();
              const style = getComputedStyle(link);
              return link.matches('.action-${action}:focus-visible') &&
                style.outlineWidth === '2px' && style.outlineOffset === '3px' &&
                rect.top >= 5 && rect.bottom <= innerHeight - 5 &&
                rect.left >= 5 && rect.right <= innerWidth - 5;
            })()`,
          });
          return result.value === true;
        });
      }

      // Keep the active page available for manual navigation. Let Chrome
      // scroll on keyboard input without moving the viewport ourselves.
      await tab('Emulation.setScriptExecutionDisabled', { value: true });
      try {
        for (const [width, height] of [[390, 320], [667, 375], [320, 200], [360, 360]]) {
          await tab('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
          for (const route of ['/', '/web/', '/contact/', '/missing/']) {
            await visit(route);
            const page = `${route} ${width}x${height}`;
            await tabTo(page, 'primary');
            await tabTo(page, 'secondary');
            await tabTo(page, 'primary', true);
          }
        }
      } finally {
        await tab('Emulation.clearDeviceMetricsOverride');
        await tab('Emulation.setScriptExecutionDisabled', { value: false });
      }
    });
    await t.test('no undeclared resource loads, favicon requests counted separately', () => {
      assert.deepEqual([...unexpected], []);
      for (const [path, size] of icons) {
        const count = iconRequests.filter(name => name === path).length;
        t.diagnostic(`${path}: ${count} requests across scenarios, ${size} bytes per file`);
      }
    });
  } finally {
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  }
});
