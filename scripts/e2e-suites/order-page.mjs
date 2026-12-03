import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  suite, db, one, admin, adminCookie, get, html, visibleText, makeBook, placeOrder, SITE, ORIGIN,
} from '../lib/e2e-helpers.mjs';
import { managed } from '../lib/managed-process.mjs';

export const name = 'order-page';

// Opt in with the path to a Chromium executable. The HTTP suite also runs in CI
// environments without a browser. The profile lives in the disposable checkout.
async function checkBrowser(t, chrome, orderPath, inboxPath, expectedReply) {
  const profile = `${process.cwd()}/order-page-chrome`;
  const browser = managed(chrome, [
    '--headless', '--disable-background-networking', '--no-first-run',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  let socket;
  try {
    const portFile = `${profile}/DevToolsActivePort`;
    const port = await Promise.race([
      browser.exited.then((code) => { throw new Error(`Chrome exited (${code})`); }),
      (async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          try { return (await readFile(portFile, 'utf8')).split('\n')[0]; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          await delay(100);
        }
        throw new Error('Chrome DevTools did not become ready');
      })(),
    ]);
    const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json());
    socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Chrome DevTools connection timed out')), 5000);
      socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Chrome DevTools connection failed')); }, { once: true });
    });
    let id = 0;
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const requestId = ++id;
      const onMessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== requestId) return;
        clearTimeout(timeout);
        socket.removeEventListener('message', onMessage);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      };
      const timeout = setTimeout(() => {
        socket.removeEventListener('message', onMessage);
        reject(new Error(`${method} timed out`));
      }, 5000);
      socket.addEventListener('message', onMessage);
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });

    const evaluate = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    const visit = async (path, selector) => {
      await call('Page.navigate', { url: SITE + path });
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await evaluate(`document.readyState === 'complete' && !!document.querySelector(${JSON.stringify(selector)})`)) return;
        await delay(100);
      }
      throw new Error(`No ${selector} on ${path}`);
    };
    await call('Network.setCookie', { name: 'asb_admin', value: adminCookie().slice('asb_admin='.length), url: SITE });
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await visit(orderPath, '[data-next-step]');
    const phone = await evaluate(`(() => {
      const card = document.querySelector('[data-next-step]');
      const button = card.querySelector('button');
      const tabs = document.querySelector('.portal-tabbar');
      const style = getComputedStyle(card);
      return {
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        position: style.position,
        bottom: style.bottom,
        buttonHeight: button.getBoundingClientRect().height,
        aboveTabs: button.getBoundingClientRect().bottom <= tabs.getBoundingClientRect().top,
        visible: button.getBoundingClientRect().top > 0,
      };
    })()`);
    t.ok(phone.width === 390 && phone.scrollWidth === 390, 'the order page fits the phone viewport', JSON.stringify(phone));
    t.ok(phone.position === 'sticky' && phone.bottom === '0px' && phone.buttonHeight >= 44 && phone.aboveTabs && phone.visible,
      'the next step is within reach above the phone tabs before scrolling', JSON.stringify(phone));

    const draft = await evaluate(`(() => {
      document.querySelector('[data-next-options="confirm-options"]').click();
      if (!document.querySelector('#confirm-options').open) return null;
      document.querySelector('[data-part-pick="account_2"]').click();
      return new FormData(document.querySelector('[data-next-step] button').form).get('payment_message');
    })()`);
    t.ok(draft === 'Use the second saved draft.', 'a saved payment draft fills the form attached to the primary action');

    await visit(inboxPath, '[data-quick-reply]');
    const stacked = await evaluate(`document.querySelector('#conversation').getBoundingClientRect().top >=
      document.querySelector('[aria-labelledby="inbox-title"]').getBoundingClientRect().bottom`);
    t.ok(stacked, 'the inbox puts the list first on a phone');
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    const sideBySide = await evaluate(`document.querySelector('#conversation').getBoundingClientRect().left >=
      document.querySelector('[aria-labelledby="inbox-title"]').getBoundingClientRect().right`);
    t.ok(sideBySide, 'the desktop inbox shows list and conversation side by side');
    const filled = await evaluate(`(() => {
      document.querySelector('[data-quick-reply]').click();
      return document.querySelector('#thread-body').value;
    })()`);
    t.ok(filled === expectedReply, 'a saved reply fills the reply box without sending');
  } finally {
    socket?.close();
    await browser.stop();
  }
}

export default async function () {
  const t = suite('38. Order page and Messages inbox');
  const book = await makeBook({ stock: '12' });
  const customer = { email: 'returning-order-page@example.invalid', name: 'Yusuf Ahmad' };
  await placeOrder(book.id, 'collection', { ...customer, email: customer.email.toUpperCase() });
  await placeOrder(book.id, 'delivery', customer);
  const order = await placeOrder(book.id, 'delivery', { ...customer, items: [{ bookId: book.id, qty: 2 }] });
  const other = await placeOrder(book.id, 'collection', { email: 'other-order-page@example.invalid' });
  const orderPath = `/admin/orders/${order.ref}`;
  const inboxPath = `/admin/messages?open=${order.ref}`;
  const api = `/api/admin/orders/${order.ref}`;
  const savedReply = 'Checking the shelf for you, Yusuf.';
  const oldSettings = await db("SELECT key, value FROM settings WHERE key IN ('quick_replies', 'payment_part_account_2', 'payment_part_account_2_label')");
  const setting = (key) => oldSettings.find((entry) => entry.key === key)?.value ?? '';
  await admin('/api/admin/settings', {
    quick_replies: 'Shelf check|Checking the shelf for you, {name}.',
    payment_part_account_2: 'Use the second saved draft.',
    payment_part_account_2_label: 'Test second account',
  });

  const write = (fixture, body) => fetch(`${SITE}/api/orders/message`, {
    method: 'POST',
    headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ref: fixture.ref, t: fixture.token, body }),
    redirect: 'manual',
  });
  const last = () => one(`SELECT last_message_id, owner_dismissed_at, unread_for_owner FROM orders WHERE ref = '${order.ref}'`);
  const count = (page) => Number(page.match(/data-waiting-count="(\d+)"/)?.[1]);
  const hasThread = (page, fixture) => page.includes(`open=${fixture.ref}#conversation`);
  const primary = (page) => page.match(/<section\b[^>]*data-next-step[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';

  try {
    await db(`UPDATE orders SET pay_by = unixepoch() + 86400 WHERE ref = '${order.ref}'`);
    const orderPage = await html(orderPath);
    const step = primary(orderPage);
    t.ok((step.match(/btn-primary/g) ?? []).length === 1 && step.includes('Confirm and send'),
      'a request has one primary action in the Next step card');
    t.ok(/data-step="request" data-state="current"/.test(orderPage), 'Request is the current milestone');
    const changes = orderPage.slice(orderPage.indexOf('id="change-order"'), orderPage.indexOf('data-next-step'));
    t.ok(changes.includes('Change this order') && ['Add books', 'Take books off', 'Give them another week', 'Cancel order', 'Delete this order'].every((label) => changes.includes(label)),
      'all available order edits are inside Change this order');
    t.ok(orderPage.includes('Returning · 3rd order'), 'a returning customer shows their third order');
    t.ok(orderPage.includes('Test second account') && orderPage.includes('Use the second saved draft.'),
      'payment choices come from the saved drafts');
    const collection = await html(`/admin/orders/${other.ref}`);
    t.ok(collection.includes('>Ready</span>') && collection.includes('>Collected</span>') && collection.includes('Collecting in person.'),
      'collection shows its own milestones and customer details');

    t.ok((await write(order, 'Is this the hardback edition?')).status === 302, 'the customer can start a conversation');
    await write(other, 'Can I collect on Saturday?');
    const inboxPage = await html(inboxPath);
    t.ok(hasThread(inboxPage, order) && hasThread(inboxPage, other) && inboxPage.includes('Open the order'),
      'opening a conversation keeps the list alongside the selected order');
    t.ok(inboxPage.includes('Is this the hardback edition?') && inboxPage.includes(`data-quick-reply="${savedReply}"`),
      'the conversation shows the customer message and the saved reply');
    t.ok(/data-message-id="\d+"[\s\S]*?<\/li>\s*<li[^>]*data-dismiss-last[\s\S]*?No reply needed/.test(inboxPage)
      && inboxPage.includes(`action="${api}/no-reply"`),
      'the owner can dismiss the conversation from right under its last message');
    const orderThread = await html(orderPath);
    t.ok(orderThread.includes('data-dismiss-last') && orderThread.includes('name="from" value="order"'),
      'and from the order page as well');

    if (process.env.ASSUBKI_E2E_CHROME) {
      await checkBrowser(t, process.env.ASSUBKI_E2E_CHROME, orderPath, inboxPath, savedReply);
    } else {
      t.note('Set ASSUBKI_E2E_CHROME to check the actual 390px layout and saved-reply click.');
    }

    const original = await last();
    const anon = await get(`${api}/no-reply`, {
      method: 'POST',
      headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ through: String(original.last_message_id) }),
    });
    t.ok(anon.status >= 300 && anon.status < 400 && !anon.headers.get('location')?.startsWith('/admin/messages')
      && !(await last()).owner_dismissed_at, 'the dismiss endpoint requires an owner session');

    // A message arriving after the page rendered must survive an old button press.
    await write(order, 'The cover is green in the photo.');
    const stale = await admin(`${api}/no-reply`, { through: original.last_message_id });
    const current = await last();
    t.ok(stale.status === 303 && stale.location.includes('stale=1') && !current.owner_dismissed_at && current.unread_for_owner === 1,
      'a stale dismissal leaves a newer unread message alone');

    const waiting = await html('/admin/messages');
    const dismissed = await admin(`${api}/no-reply`, { through: current.last_message_id });
    const after = await html(dismissed.location);
    const record = await last();
    t.ok(dismissed.status === 303 && record.owner_dismissed_at > 0 && record.unread_for_owner === 0,
      'dismissing stores a timestamp and clears the unread message');
    t.ok(!hasThread(after, order) && hasThread(after, other) && count(after) === count(waiting) - 1,
      'the conversation leaves Your turn and its count drops by one');
    t.ok(hasThread(await html('/admin/messages?view=open'), order) && hasThread(await html('/admin/messages?view=all'), order),
      'the conversation still appears in Open orders and Everything kept');

    const repeated = await admin(`${api}/no-reply`, { through: current.last_message_id });
    t.ok(repeated.location === dismissed.location && (await last()).owner_dismissed_at === record.owner_dismissed_at,
      'a second press leaves the same message dismissed');

    await write(order, 'One more question about the binding.');
    const returned = await html('/admin/messages');
    t.ok(hasThread(returned, order) && count(returned) === count(waiting) && (await last()).owner_dismissed_at === null,
      'another customer message restores the conversation and count');
    const delayed = await admin(`${api}/no-reply`, { through: current.last_message_id });
    t.ok(delayed.location.includes('stale=1') && !(await last()).owner_dismissed_at,
      'replaying the old dismissal leaves the returned conversation in the queue');

    /* From the order page: back to the order, off the list, and the button gone. */
    const fromOrder = await admin(`${api}/no-reply`, { through: (await last()).last_message_id, from: 'order' });
    const orderAfter = await html(fromOrder.location);
    t.ok(fromOrder.status === 303 && fromOrder.location.startsWith(`/admin/orders/${order.ref}?noreply=1`)
      && (await last()).owner_dismissed_at > 0, 'dismissing on the order page takes it off the list and stays on the order');
    t.ok(visibleText(orderAfter).includes('Taken off your list') && !orderAfter.includes('data-dismiss-last'),
      'saying so, with the button gone');
    await write(order, 'Actually, one last thing.');
    t.ok((await html(orderPath)).includes('data-dismiss-last') && !(await last()).owner_dismissed_at,
      'and a new message brings it back');

    await admin(`${api}/confirm`, { postage: '3.95' });
    const confirmed = primary(await html(orderPath));
    t.ok(confirmed.includes('Payment received and posted') && !confirmed.includes('Payment received, not posted yet'),
      'a confirmed delivery promotes just one status action');
    t.ok(confirmed.includes('name="tracking"') && confirmed.includes('form="step-dispatched"'),
      'the tracking fields sit in the Next step card with the button that sends them');
    await admin(`${api}/status`, { status: 'paid' });
    const paidPage = await html(orderPath);
    const paid = primary(paidPage);
    t.ok(paid.includes('Mark as posted'), 'a paid delivery promotes posting');
    t.ok(paid.indexOf('name="postage_provider"') > -1 && paid.indexOf('name="postage_provider"') < paid.indexOf('Mark as posted'),
      'with the carrier above "Mark as posted"');
    t.ok((paidPage.match(/name="tracking"/g) ?? []).length === 1 && !paidPage.includes('id="posting-options"'),
      'and nowhere else on the page');
    await admin(`${api}/status`, { status: 'dispatched' });
    t.ok(primary(await html(orderPath)).includes('Confirm delivered'), 'a posted delivery promotes delivery confirmation');
  } finally {
    await admin('/api/admin/settings', {
      quick_replies: setting('quick_replies'),
      payment_part_account_2: setting('payment_part_account_2'),
      payment_part_account_2_label: setting('payment_part_account_2_label'),
    });
  }
}
