import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../../src/assets/css/main.css', import.meta.url), 'utf8');

// Static source contracts only. Reflow, interaction and assistive technology
// still need verification in the target browsers.
test('shared stylesheet stays within budget and has no motion or external imports', () => {
  assert.ok(Buffer.byteLength(css) <= 10_000);
  assert.doesNotMatch(css, /@import|@font-face|@keyframes|url\(|\b(?:animation|transition)(?:-[\w-]+)?\s*:/i);
  const tokens = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
  for (const [, token] of css.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(tokens.has(token), token);
  }
});

test('shared components retain responsive and interaction rules', () => {
  for (const name of ['page-shell', 'brand-logo', 'page-content', 'status-indicator',
    'action-group', 'action-primary', 'action-secondary']) {
    assert.ok(css.includes('.' + name), name);
  }
  assert.match(css, /@media \(min-width: 48rem\)/);
  assert.match(css, /min-block-size: 100vh;\s*min-block-size: 100dvh;/);
  assert.match(css, /overflow-wrap: anywhere/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)/);
  assert.match(css, /outline: 2px solid var\(--color-focus\);\s*outline-offset: 3px/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*LinkText[\s\S]*:focus-visible[\s\S]*Highlight/);
});

test('approved normal text and action colour pairs meet 4.5:1', () => {
  const colours = new Map([...css.matchAll(/--color-([\w-]+): #(\w{6});/g)].map(m => [m[1], m[2]]));
  function luminance(name) {
    const [r, g, b] = colours.get(name).match(/../g).map(hex => {
      const c = parseInt(hex, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const name of ['heading', 'text', 'muted', 'link', 'link-hover', 'primary', 'primary-hover', 'primary-active']) {
    const light = name.startsWith('primary') ? 'on-primary' : 'bg';
    assert.ok((luminance(light) + 0.05) / (luminance(name) + 0.05) >= 4.5, name);
  }
});
