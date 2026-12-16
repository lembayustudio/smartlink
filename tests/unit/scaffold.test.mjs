import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('runtime pins agree',()=>{const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8').trim();assert.equal(read('.nvmrc'),read('.node-version'));assert.equal(read('.nvmrc'),JSON.parse(read('package.json')).engines.node);});
