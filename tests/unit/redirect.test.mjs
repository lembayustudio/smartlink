import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = await readFile(new URL('../../src/assets/js/redirect.js', import.meta.url), 'utf8');
const target = 'https://wa.me/60123456789?text=' + encodeURIComponent("Let's chat! & + ? # 👋");

function attempt(href, blocked = false) {
  const calls = [];
  const document = {
    querySelector(selector) {
      assert.equal(selector, 'main a.action-primary');
      if (href === undefined) return null;
      return { getAttribute(name) { assert.equal(name, 'href'); return href; } };
    },
  };
  const location = {
    search: '?text=changed&phone=1234',
    hash: '#other',
    replace(url) {
      calls.push(url);
      if (blocked) throw new Error('Navigation blocked');
    },
  };
  runInNewContext(script, { document, window: { location }, location });
  return calls;
}

test('immediately replaces once with the unchanged native href, ignoring page inputs', () => {
  assert.deepEqual(attempt(target), [target]);
});

test('blocked navigation stops without retrying or changing the CTA', () => {
  assert.deepEqual(attempt(target, true), [target]);
});

test('missing and unexpected CTA destinations never trigger navigation', () => {
  for (const href of [undefined, null, '', '/web/', 'javascript:void(0)', target.replace('https:', 'http:'),
    target.replace('wa.me', 'wa.me.example'), target.replace('wa.me', 'wa.me@other.example'),
    target + '&extra=1', target + '#other', 'https://wa.me/012?text=Hello', 'https://wa.me/123?text=']) {
    assert.deepEqual(attempt(href), []);
  }
});
