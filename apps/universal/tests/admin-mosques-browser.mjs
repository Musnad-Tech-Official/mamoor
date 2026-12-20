/* global fetch:readonly, WebSocket:readonly, URL:readonly, AbortSignal:readonly, process:readonly, document:readonly, window:readonly, Event:readonly */
// Export the app with admin-mosques-ui-probe.tsx.txt as the disposable index
// route, then run this check with its web export directory and Chromium path.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(process.argv[2] ?? '');
const executable = process.argv[3];
assert.ok(
  process.argv[2] && executable,
  'Supply a disposable export and Chromium path',
);
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
};
const server = createServer(async (request, reply) => {
  const route = new URL(request.url, 'http://localhost').pathname;
  const path = resolve(root, '.' + (route === '/' ? '/index.html' : route));
  try {
    if (!path.startsWith(root + sep)) throw new Error('Invalid path');
    const content = await readFile(path);
    reply.writeHead(200, {
      'Content-Type': mime[extname(path)] ?? 'application/octet-stream',
    });
    reply.end(content);
  } catch {
    reply.writeHead(404);
    reply.end();
  }
});
const profile = await mkdtemp(join(tmpdir(), 'mamoor-mosques-browser-'));
let chrome;
let socket;

async function until(label, fn) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + label);
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  chrome = spawn(
    executable,
    [
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const port = await until('browser port', async () => {
    const file = await readFile(
      join(profile, 'DevToolsActivePort'),
      'utf8',
    ).catch(() => '');
    return Number(file.split('\n')[0]);
  });
  const pages = await (
    await fetch('http://127.0.0.1:' + port + '/json/list', {
      signal: AbortSignal.timeout(5000),
    })
  ).json();
  const endpoint = new URL(
    pages.find((page) => page.url === 'about:blank').webSocketDebuggerUrl,
  );
  assert.equal(endpoint.host, '127.0.0.1:' + port);
  socket = new WebSocket(endpoint);
  await once(socket, 'open');
  let id = 0;
  const callbacks = new Map();
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data);
    callbacks.get(response.id)?.(response);
  });
  async function cdp(method, params = {}) {
    const seq = ++id;
    const response = await Promise.race([
      new Promise((done) => {
        callbacks.set(seq, done);
        socket.send(JSON.stringify({ id: seq, method, params }));
      }),
      delay(5000, null, { ref: false }),
    ]);
    callbacks.delete(seq);
    assert.ok(response && !response.error, method);
    return response.result;
  }
  async function evaluate(fn, ...args) {
    const result = await cdp('Runtime.evaluate', {
      expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')',
      returnByValue: true,
    });
    assert.equal(result.exceptionDetails, undefined);
    return result.result.value;
  }
  const visible = (text) =>
    until(text, () =>
      evaluate((text) => document.body?.innerText.includes(text), text),
    );
  const click = (label) =>
    until(label, () =>
      evaluate((label) => {
        const scope = document.querySelector('dialog[open]') ?? document;
        const item = [...scope.querySelectorAll('button,[role=button]')].find(
          (button) =>
            (button.getAttribute('aria-label') || button.textContent.trim()) ===
              label &&
            button.getClientRects().length > 0 &&
            !button.disabled &&
            button.getAttribute('aria-disabled') !== 'true',
        );
        if (!item) return false;
        item.click();
        return true;
      }, label),
    );
  const blocked = (label) =>
    until(label + ' disabled', () =>
      evaluate(
        (label) =>
          [...document.querySelectorAll('button,[role=button]')].some(
            (button) =>
              button.getAttribute('aria-label') === label &&
              (button.disabled ||
                button.getAttribute('aria-disabled') === 'true'),
          ),
        label,
      ),
    );
  const absent = async (label) =>
    assert.ok(
      await evaluate(
        (label) =>
          ![...document.querySelectorAll('button,[role=button]')].some(
            (button) => button.getAttribute('aria-label') === label,
          ),
        label,
      ),
      label,
    );
  const fill = async (label, value) => {
    await until(label, () =>
      evaluate((label) => {
        const control = [...document.querySelectorAll('input,textarea')].find(
          (field) => field.getAttribute('aria-label') === label,
        );
        if (!control) return false;
        control.focus();
        control.select();
        return true;
      }, label),
    );
    await cdp('Input.insertText', { text: value });
  };
  const pick = (label) =>
    until(label, () =>
      evaluate((label) => {
        for (const control of document.querySelectorAll('select')) {
          const option = [...control.options].find(
            (option) => option.textContent === label,
          );
          if (option) {
            control.value = option.value;
            control.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          }
        }
        return false;
      }, label),
    );
  const confirm = async (reason) => {
    await fill('Reason', reason);
    await click('Review action');
    await click('Confirm');
  };
  const viewport = (width) =>
    cdp('Emulation.setDeviceMetricsOverride', {
      width,
      height: 850,
      deviceScaleFactor: 1,
      mobile: false,
    });

  await viewport(1280);
  await cdp('Page.navigate', {
    url: 'http://127.0.0.1:' + server.address().port,
  });
  await visible('عمليات المنصة');
  assert.equal(
    await evaluate(() => document.querySelector('[lang=ar]').dir),
    'rtl',
  );
  await click('English');
  await click('Scoped context');
  await visible('Your current access does not allow this operation.');
  await absent('Manage mosques');
  await click('Platform context');
  await click('Manage mosques');
  await visible('The service is unavailable. Try again.');
  await click('Try again');
  await visible('No mosques match these filters.');
  await click('Create mosque');
  await click('Create mosque');
  await visible('This field is required.');
  await fill('Mosque name', 'Sample Mosque');
  await fill('Country', 'Saudi Arabia');
  await fill('City', 'Riyadh');
  await fill('Time zone', 'Tomorrow/Somewhere');
  await click('Create mosque');
  await visible('Enter a valid IANA time zone.');
  await fill('Time zone', 'Asia/Riyadh');
  await click('Create mosque');
  await visible('Mosque created.');
  await blocked('Activate mosque');

  await click('Invite first administrator');
  await fill('Administrator email', ' ADMIN@EXAMPLE.TEST ');
  await confirm('First administrator');
  await visible('The outcome is unconfirmed.');
  await click('Retry the same request');
  await visible('Invitation delivered. Waiting for secure account activation.');
  await blocked('Activate mosque');
  await absent('Assign administrator');
  await click('Refresh invitation status');
  await visible('The account completed secure activation');
  await blocked('Activate mosque');
  await click('Assign administrator');
  await fill('Reason', 'Confirm nomination');
  await click('Review action');
  await visible('This field is required.');
  await pick('admin@example.test');
  await click('Review action');
  await click('Confirm');
  await visible('Administrator assignment confirmed.');
  await click('Activate mosque');
  await fill('Reason', 'Open mosque');
  await click('Review action');
  await until('confirmation dialog', () =>
    evaluate(() => Boolean(document.querySelector('dialog[open]'))),
  );
  await click('Cancel');
  await click('Review action');
  await click('Confirm');
  await visible('en ltr 2');

  await click('Scoped context');
  await visible('Selected mosque');
  await absent('Suspend mosque');
  await absent('Invite first administrator');
  await click('Mosque settings');
  await fill('Time zone', 'Asia/Dubai');
  await click('Save changes');
  await visible('The record changed or a prerequisite');
  await blocked('Save changes');
  await click('Reload latest record');
  await visible('The latest record is loaded.');
  assert.equal(
    await evaluate(
      () =>
        [...document.querySelectorAll('input')].find(
          (input) => input.getAttribute('aria-label') === 'Time zone',
        ).value,
    ),
    'Asia/Dubai',
  );
  await click('Save changes');
  await visible('Changes saved.');
  await visible('Asia/Dubai');

  await click('Platform context');
  await click('Manage mosques');
  // Cross the compact breakpoint in both directions while keeping the list.
  for (const width of [1280, 600, 767, 768, 375]) {
    await viewport(width);
    await until('mosque results at ' + width, () =>
      evaluate((width) => {
        const table = document.querySelector('[role=table]');
        const list = document.querySelector('[role=list]');
        return (
          window.innerWidth === width &&
          (width < 768 ? Boolean(list) && !table : Boolean(table)) &&
          document.documentElement.scrollWidth <= width
        );
      }, width),
    );
  }
  await fill('Search by mosque name', 'no match');
  await click('Search');
  await visible('No mosques match these filters.');
  await click('Clear filters');
  await click('View details — Sample Mosque');
  await click('Suspend mosque');
  await confirm('Temporary closure');
  await visible('Suspended');
  await click('Scoped context');
  await visible('Your current access does not allow this operation.');
  await click('Platform context');
  await click('Manage mosques');
  await click('View details — Sample Mosque');
  await click('Reactivate mosque');
  await confirm('Reopen');
  await visible('en ltr 4');
  await visible('Temporary closure');
  await click('العربية');
  await visible('إجراءات حالة المسجد');
  assert.equal(
    await evaluate(() => document.querySelector('[lang=ar]').dir),
    'rtl',
  );
  assert.ok(
    await evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  process.stdout.write(
    'TASK-045 Chromium onboarding, retry, conflict, scoped denial, lifecycle and responsive RTL passed\n',
  );
} finally {
  socket?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill('SIGTERM');
    await once(chrome, 'exit');
  }
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
