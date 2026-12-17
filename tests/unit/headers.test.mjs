import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { verifyHeaders } from '../../scripts/headers.mjs';

const source = readFileSync(new URL('../../src/_headers', import.meta.url), 'utf8');
const fields = source.trimEnd().split(/\r?\n/).slice(1);

test('all six response headers are mandatory, unique and pinned to their values', () => {
  assert.equal(fields.length, 6);
  for (const field of fields) {
    const name = field.split(':')[0].trim();
    assert.throws(() => verifyHeaders(source.replace(field, '')), /Missing headers/, name);
    assert.throws(() => verifyHeaders(source.replace(field, field + ' extra')), /Incorrect header value/, name);
    assert.throws(() => verifyHeaders(source + '\n' + field), /duplicate header/, name);
  }
});

test('the single global rule accepts CRLF and reordered fields but no overrides', () => {
  verifyHeaders(['/*', ...fields.toReversed()].join('\r\n'));
  for (const extra of ['/*', '/404.html\n  X-Frame-Options: SAMEORIGIN',
    '  ! Content-Security-Policy', '  x-robots-tag: index', '  Link: </style.css>',
    'X-Frame-Options: DENY', '  Referrer-Policy: no-referrer\r  Other: value']) {
    assert.throws(() => verifyHeaders(source + '\n' + extra), /Unexpected/);
  }
});
