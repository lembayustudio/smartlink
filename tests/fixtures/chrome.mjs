import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// A private DevTools pipe keeps the test browser off the network and needs no driver.
export async function openTab(t, executable, profile, respond) {
  const child = spawn(executable, [
    '--headless', '--no-first-run', '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--remote-debugging-pipe',
    '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const pending = new Map();
  let id = 0;
  let buffered = '';
  let failure;
  function fail(error) {
    failure = error;
    for (const item of pending.values()) item.reject(error);
    pending.clear();
  }
  child.on('error', fail);
  child.stdio[3].on('error', fail);
  child.on('exit', code => fail(new Error('Chrome exited: ' + code)));
  function send(method, params = {}, sessionId) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject, method });
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  child.stdio[4].setEncoding('utf8').on('data', data => {
    const messages = (buffered + data).split('\0');
    buffered = messages.pop();
    for (const raw of messages) {
      const message = JSON.parse(raw);
      if (message.method === 'Fetch.requestPaused') {
        const { requestId, request } = message.params;
        send('Fetch.fulfillRequest', { requestId, ...respond(request.url, message.params.resourceType) }, message.sessionId)
          .catch(error => {
            // Chrome may cancel a subresource when the next navigation commits.
            if (message.params.resourceType === 'Document' || !error.message.includes('Invalid InterceptionId')) {
              fail(error);
            }
          });
      }
      const item = pending.get(message.id);
      if (!item) continue;
      pending.delete(message.id);
      if (message.error) item.reject(new Error(item.method + ': ' + message.error.message));
      else item.resolve(message.result);
    }
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode && child.pid) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const tab = (method, params) => send(method, params, sessionId);
  await send('Target.activateTarget', { targetId });
  await tab('Page.enable');
  await tab('Runtime.enable');
  await tab('DOM.enable');
  await tab('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await tab('Network.enable');
  await tab('Network.setCacheDisabled', { cacheDisabled: true });
  return tab;
}

export async function until(label, check) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + label);
}

// Use real input events so this works with JavaScript disabled.
export async function click(tab, selector) {
  const { root } = await tab('DOM.getDocument');
  const { nodeId } = await tab('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error('Missing ' + selector);
  await tab('DOM.scrollIntoViewIfNeeded', { nodeId });
  const { model } = await tab('DOM.getBoxModel', { nodeId });
  const [left, top, , , right, bottom] = model.border;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await tab('Input.dispatchMouseEvent', {
      type, x: (left + right) / 2, y: (top + bottom) / 2, button: 'left', clickCount: 1,
    });
  }
}

export function response(body, type = 'text/html', responseCode = 200) {
  return {
    responseCode, body: Buffer.from(body).toString('base64'),
    responseHeaders: [{ name: 'Content-Type', value: type + '; charset=utf-8' }],
  };
}

export async function waitForPage(tab, url) {
  // A cross-origin commit briefly detaches the old renderer. Wait for the
  // new document before reading browser history or dispatching input.
  await until('loaded ' + new URL(url).pathname, async () => {
    try {
      const { result } = await tab('Runtime.evaluate', {
        expression: 'document.readyState === "complete" && location.href === ' + JSON.stringify(url),
      });
      return result.value === true;
    } catch (error) {
      if (/target navigated or closed|context was destroyed|Cannot find context|Not attached to an active page/i.test(error.message)) return false;
      throw error;
    }
  });
}
