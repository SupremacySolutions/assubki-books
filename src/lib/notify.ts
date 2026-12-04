/**
 * Order notifications.
 *
 * Two moments matter:
 *
 *   1. **Request placed** - the owner needs everything needed to fulfil it in
 *      one email: who, where, what, how many. The customer gets an
 *      acknowledgement and, prominently, the one-tap link that lets the bot
 *      reach them.
 *
 *   2. **Owner confirms** - the first time a real total exists, because postage
 *      is only known once someone looks at the address. This is the message
 *      carrying payment instructions, and it goes by Telegram if the customer
 *      linked their chat, by email otherwise.
 *
 * Every channel fails soft and independently. The order is already committed
 * and the stock already held before any of this runs.
 */

import { lineTotal } from './multibuy';
import { env } from 'cloudflare:workers';
import { pushToOwner, telegramMutedFor } from './owner-push';
import type { CreatedOrder } from './orders';
import { price, SITE } from './format';
import {
  deliver,
  ownerAddress,
  shell,
  button,
  textLink,
  itemRows,
  escapeHtml,
  noReply,
  noReplyText,
  contactFooter,
  contactFooterText,
} from './email';
import { sendMessage, sendMessageId, optInLink, esc, botConfigured, mdLink } from './telegram';
import {
  statusMessage,
  amendmentMessage,
  additionMessage,
  cashMoment,
  BACK_IN_STOCK,
} from './order-status';
import { lineSummary } from './amend';
import { getSetting } from './settings';
import { pushToOrder } from './push';

export interface PlacedInput {
  order: CreatedOrder;
  name: string;
  email: string;
  phone?: string | null;
  fulfilment: 'delivery' | 'collection';
  /** What the customer asked for at checkout, if they said. */
  paymentPreference?: string | null;
  address?: string | null;
  notes?: string | null;
  origin: string;
}

// ---------------------------------------------------------------------------
// 1. Request placed
// ---------------------------------------------------------------------------

function customerPlaced(input: PlacedInput) {
  const { order, name, origin } = input;
  const link = `${origin}/order?ref=${order.ref}&t=${order.token}`;
  const optIn = optInLink(order.ref, order.token);
  const expires = order.expiresAt
    ? new Date(order.expiresAt * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  /*
   * Three different things can have happened, and the standing wording is only
   * true for one of them.
   *
   * A reservation is not "held for 48 hours" - the books are not here to hold,
   * and there is no deadline to meet *yet*: one starts when the delivery lands,
   * and this message is sent long before that. A mixed order is neither
   * one nor the other: part of it is on the shelf and part of it is on a lorry,
   * and the only thing that matters is that it all travels together.
   */
  const waiting = order.items.filter((i) => i.fromIncoming);
  const onShelf = order.items.filter((i) => !i.fromIncoming);
  const kind: 'held' | 'mixed' | 'reserved' =
    waiting.length === 0 ? 'held' : onShelf.length === 0 ? 'reserved' : 'mixed';
  const due = order.waitingWhen ? ` expected ${order.waitingWhen}` : '';

  const opening = {
    held: 'Thank you - we have your request and these books are held for you.',
    reserved: `Thank you - we have your request and ${waiting.length === 1 ? 'this copy is' : 'these copies are'} reserved for you from our next delivery,${due || ' due shortly'}.`,
    mixed: `Thank you - we have your request. Some of it is on the shelf, and the rest is reserved for you from our next delivery,${due || ' due shortly'}.`,
  }[kind];

  const closing = {
    held: `We hold these copies until ${escapeHtml(expires ?? '')}. If we have not heard from you by then the hold lapses and the books return to the shelf - nothing is charged and there is nothing to cancel. No payment is taken on our website at any point.`,
    reserved: 'Your reservation does not run out while you wait - it stands until the delivery arrives, however long that takes. We will write the moment it is in, and then keep your copies set aside for you for seven days. No payment is taken on our website at any point.',
    mixed: 'Your whole order goes out in one parcel once everything has arrived, so nothing is sent before then. The reservation does not run out while you wait, and we will write the moment the delivery is in, and then keep your copies set aside for seven days. No payment is taken on our website at any point.',
  }[kind];

  // Offered to everyone, as on the order page: checkout no longer asks for a
  // username, and the deep link is the only way the bot is allowed to open a
  // chat at all. Someone already reachable does not need asking again.
  const telegramBlock = optIn && !order.telegramChatId
    ? `<div style="margin:22px 0 0;padding:16px;background:#f5f4f0;border:1px solid #ddd9d1;border-radius:3px">
         <p style="margin:0 0 4px;font-size:15px;font-weight:600">Get your payment details on Telegram</p>
         <p style="margin:0 0 12px;font-size:14px;color:#4a5568;line-height:1.55">
           Tap once to connect this order to your Telegram. We will send the total and how to pay
           straight to your chat.
         </p>
         <a href="${escapeHtml(optIn)}" style="background:#229ED9;color:#fff;padding:10px 18px;border-radius:2px;text-decoration:none;font-size:15px;display:inline-block">Connect Telegram</a>
       </div>`
    : '';

  const html = shell(
    'Request received',
    `Reference ${order.ref}`,
    `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(name)},</p>
     <p style="margin:0 0 18px;font-size:15px;line-height:1.6">
       ${escapeHtml(opening)}
       <strong>We will reply with the total including postage and how to pay.</strong>
     </p>
     ${itemRows(order.items, order.subtotalPence)}
     <p style="margin:18px 0 0;font-size:14px;color:#4a5568;line-height:1.6;white-space:pre-line">${
       input.fulfilment === 'collection'
         ? 'For collection.'
         : `To be posted to:\n${escapeHtml(input.address ?? '')}`
     }</p>
     ${input.notes ? `<p style="margin:12px 0 0;font-size:14px;color:#4a5568">Your note: ${escapeHtml(input.notes)}</p>` : ''}
     ${telegramBlock}
     ${button(link, 'View your request')}
     <p style="margin:20px 0 0;font-size:13.5px;color:#636b7a;line-height:1.6">
       ${closing}
     </p>
     ${noReply(link)}`,
  );

  const text =
    `Request received - ${order.ref}\n\nالسلام عليكم ${name},\n\n` +
    `${opening} We will reply with the total including postage and how to pay.\n\n` +
    order.items
      .map((i) => `  ${i.title}${i.qty > 1 ? ` x${i.qty}` : ''}  ${price(lineTotal(i))}`)
      .join('\n') +
    `\n  Subtotal: ${price(order.subtotalPence)}\n\n` +
    (input.fulfilment === 'collection'
      ? 'For collection.\n\n'
      : `To be posted to:\n${input.address ?? ''}\n\n`) +
    (optIn && !order.telegramChatId ? `Get payment details on Telegram: ${optIn}\n\n` : '') +
    `View your request: ${link}\n\n${closing}\n` +
    noReplyText(link);

  return {
    subject:
      kind === 'reserved'
        ? `Reserved for you ${order.ref} - ${SITE.name}`
        : `Your request ${order.ref} - ${SITE.name}`,
    html,
    text,
  };
}

function ownerPlaced(input: PlacedInput) {
  const { order, name, email, origin } = input;
  const ownerWaiting = order.items.filter((i) => i.fromIncoming);

  const contact = [
    `Email: ${escapeHtml(email)}`,
    input.phone ? `Phone: ${escapeHtml(input.phone)}` : null,
    // What they would rather do about paying. Only shown when they said, since
    // an absent answer is not a preference for either.
    input.paymentPreference
      ? `Would rather pay: ${input.paymentPreference === 'cash' ? 'cash in person' : 'bank transfer'}`
      : null,
  ]
    .filter(Boolean)
    .join('<br>');

  const html = shell(
    `New request ${order.ref}`,
    `${order.items.reduce((n, i) => n + i.qty, 0)} book(s) · ${price(order.subtotalPence)}`,
    `<p style="margin:0 0 6px;font-size:16px;font-weight:600">${escapeHtml(name)}</p>
     <p style="margin:0 0 18px;font-size:14px;color:#4a5568;line-height:1.6">${contact}</p>
     ${itemRows(order.items, order.subtotalPence)}
     <p style="margin:18px 0 0;font-size:14px;color:#4a5568;line-height:1.6;white-space:pre-line"><strong style="color:#101828">${
       input.fulfilment === 'collection' ? 'Collection' : 'Deliver to'
     }</strong>\n${
       input.fulfilment === 'collection'
         ? 'Customer is collecting in person.'
         : escapeHtml(input.address ?? '')
     }</p>
     ${input.notes ? `<p style="margin:12px 0 0;font-size:14px"><strong>Note:</strong> ${escapeHtml(input.notes)}</p>` : ''}
     ${
       ownerWaiting.length > 0
         ? `<p style="margin:14px 0 0;padding:12px 14px;background:#fbfaf7;border-left:3px solid #8a6714;font-size:14px;color:#4a5568;line-height:1.6">
              <strong style="color:#101828">Do not pack this yet.</strong><br>
              ${escapeHtml(ownerWaiting.map((i) => `${i.title}${i.qty > 1 ? ` x${i.qty}` : ''}`).join(', '))}
              ${ownerWaiting.length === 1 ? 'is' : 'are'} reserved from a delivery that has not arrived.
              The whole order goes out together once it is in.
            </p>`
         : ''
     }
     ${button(`${origin}/admin/orders/${order.ref}`, 'Confirm and send payment details')}
     <p style="margin:18px 0 0;font-size:13.5px;color:#636b7a">
       ${
         ownerWaiting.length > 0
           ? 'This order has no 48-hour hold - a reservation stands until the delivery lands, and its seven days start from then.'
           : 'Stock is held for 48 hours from now. After that the order is flagged for you, not cancelled - the copies stay held until you confirm, extend or cancel it.'
       }
     </p>`,
  );

  const text =
    `New request ${order.ref}\n${name}\n${email}` +
    (input.phone ? ` · ${input.phone}` : '') +
    (input.paymentPreference
      ? `\nWould rather pay: ${input.paymentPreference === 'cash' ? 'cash in person' : 'bank transfer'}`
      : '') +
    `\n\n` +
    order.items.map((i) => `  ${i.title} x${i.qty}  ${price(lineTotal(i))}`).join('\n') +
    `\n  Subtotal: ${price(order.subtotalPence)}\n\n` +
    (input.fulfilment === 'collection' ? 'Collection\n' : `Deliver to:\n${input.address ?? ''}\n`) +
    (input.notes ? `\nNote: ${input.notes}\n` : '') +
    `\nConfirm: ${origin}/admin/orders/${order.ref}\n`;

  return { subject: `New request ${order.ref} - ${name}`, html, text };
}

/*
 * Customer mail is sent from orders@assubkibooks.co.uk, an address on a domain
 * whose inbound mail still sits at IONOS. Rather than depend on a mailbox
 * existing there, every message to a customer replies to the address the shop
 * actually reads, so a reply cannot fall down a hole nobody is watching.
 */
export async function notifyOrderPlaced(input: PlacedInput): Promise<void> {
  const ownerChatId = await getSetting('owner_telegram_chat_id');

  /*
   * A customer whose chat is already linked hears about it here.
   *
   * There was never a placement message to the customer - only email - and a
   * first-time customer does not notice, because tapping the connect link
   * produces a welcome of its own. A returning customer, whose chat is carried
   * forward by email address in `createOrder`, got nothing at all until the
   * order was confirmed or cancelled: they had connected once, and Telegram
   * then stayed silent through the part where they were waiting.
   */
  const telegramCustomer =
    input.order.telegramChatId && botConfigured()
      ? sendMessage(
          input.order.telegramChatId,
          [
            esc(`السلام عليكم ${input.name.trim().split(/\s+/)[0]}`),
            '',
            `*${esc(`We have your request, ${input.order.ref}`)}*`,
            '',
            esc(input.order.items.map((i) => `• ${i.title}${i.qty > 1 ? ` ×${i.qty}` : ''}`).join('\n')),
            '',
            esc('The shop will confirm it shortly and send the total and how to pay here.'),
          ].join('\n'),
        )
      : Promise.resolve(false);
  /*
   * Remembered like a message notification, so replying to "New order" in
   * Telegram answers that customer - it is the alert the owner is most likely
   * to answer, and it used to bounce back as "I could not tell which order".
   */
  /*
   * The owner's phone, if they turned notifications on. While it is taking
   * them, they may ask for the Telegram new-order alert to be skipped so the
   * same order does not arrive twice; message alerts stay on Telegram, where
   * replying answers the customer.
   */
  const books = input.order.items.reduce((n, item) => n + item.qty, 0);
  const ownerPush = pushToOwner('new_order', {
    title: 'New order to confirm',
    body: `${input.name} · ${books} ${books === 1 ? 'book' : 'books'} · ${price(input.order.subtotalPence)} · ${input.fulfilment === 'collection' ? 'to collect' : 'to post'}`,
    url: `/admin/orders/${input.order.ref}`,
  });
  const telegramOwner = ownerChatId && botConfigured() && !(await telegramMutedFor('new_order'))
    ? sendMessageId(
        ownerChatId,
        [
          `*${esc(`New order ${input.order.ref}`)}*`,
          '',
          esc(`${input.name} · ${price(input.order.subtotalPence)}`),
          esc(input.order.items.map((item) => `${item.title} x${item.qty}`).join('\n')),
          '',
          mdLink(`Open order ${input.order.ref}`, `${input.origin}/admin/orders/${input.order.ref}`),
        ].join('\n'),
      ).then(async (sent) => {
        if (sent !== null && input.order.id) await rememberOwnerNotice(sent, input.order.id);
        return sent !== null;
      })
    : Promise.resolve(false);
  const results = await Promise.allSettled([
    deliver({ to: input.email, ...customerPlaced(input) }),
    deliver({ to: ownerAddress(), replyTo: input.email, ...ownerPlaced(input) }),
    telegramOwner,
    telegramCustomer,
    ownerPush,
  ]);
  for (const r of results) {
    if (r.status === 'rejected') console.error('[notify] placed channel failed', r.reason);
  }
}

// ---------------------------------------------------------------------------
// 2. Owner confirms - the message that carries payment instructions
// ---------------------------------------------------------------------------

export interface ConfirmedInput {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  items: { title: string; qty: number; pricePence: number; multibuyPence?: number }[];
  subtotalPence: number;
  postagePence: number;
  totalPence: number;
  fulfilment: string;
  paymentInstructions: string;
  /** Collection orders only: the money is handed over at the door. */
  cashPayment?: boolean;
  origin: string;
}

function confirmedEmail(input: ConfirmedInput) {
  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}`;

  // Nothing is owed yet on a cash order, so the message stops asking for money
  // and asks for a time instead. The figures still go, because the customer
  // wants to know what they are bringing. Cash is no longer collection-only,
  // so the moment the money changes hands has to be said per journey.
  const cash = Boolean(input.cashPayment);
  const moment = cashMoment(input.fulfilment);
  const totalLabel = cash ? `Total, payable ${moment}` : 'Total to pay';
  const quote = cash
    ? `Quote ${input.ref} ${moment}.`
    : `Please quote ${input.ref} with your payment.`;
  const heading = cash ? 'Paying in cash' : 'How to pay';

  const html = shell(
    'Your order is confirmed',
    `Reference ${input.ref} · ${price(input.totalPence)}${cash ? '' : ' to pay'}`,
    `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
     <p style="margin:0 0 18px;font-size:15px;line-height:1.6">
       ${
         cash
           ? `Your books are set aside. Here is what they come to - you can pay in cash ${moment}.`
           : 'Your books are set aside for you. Here is the total and how to pay.'
       }
     </p>
     ${itemRows(
       input.items,
       input.subtotalPence,
       input.fulfilment === 'collection' ? [] : [{ label: 'Postage', pence: input.postagePence }],
       totalLabel,
       input.totalPence,
     )}
     <div style="margin:22px 0 0;padding:16px;background:#f5f4f0;border:1px solid #ddd9d1;border-radius:3px">
       <p style="margin:0 0 8px;font-size:15px;font-weight:600">${heading}</p>
       <p style="margin:0;font-size:14.5px;color:#4a5568;line-height:1.65;white-space:pre-line">${escapeHtml(
         input.paymentInstructions,
       )}</p>
       <p style="margin:12px 0 0;font-size:14.5px">${
         cash
           ? `Quote <strong>${escapeHtml(input.ref)}</strong> ${escapeHtml(moment)}.`
           : `Please quote <strong>${escapeHtml(input.ref)}</strong> with your payment.`
       }</p>
     </div>
     ${button(link, 'View your order')}
     <p style="margin:20px 0 0;font-size:13.5px;color:#636b7a;line-height:1.6">
       ${
         cash
           ? 'No payment is taken on our website. Message us to agree a time and the books will be waiting.'
           : 'Your books stay held for you until your payment reaches us.'
       }
     </p>
     ${noReply(link)}`,
  );

  const text =
    `Your order ${input.ref} is confirmed\n\nالسلام عليكم ${input.name},\n\n` +
    input.items
      .map((i) => `  ${i.title}${i.qty > 1 ? ` x${i.qty}` : ''}  ${price(lineTotal(i))}`)
      .join('\n') +
    `\n  Subtotal: ${price(input.subtotalPence)}` +
    (input.fulfilment === 'collection' ? '' : `\n  Postage: ${price(input.postagePence)}`) +
    `\n  ${totalLabel.toUpperCase()}: ${price(input.totalPence)}\n\n` +
    `${heading}\n${input.paymentInstructions}\n\n` +
    `${quote}\n\n${link}\n` +
    noReplyText(link);

  const subject = cash
    ? `Order ${input.ref} confirmed - ${price(input.totalPence)} in cash`
    : `Order ${input.ref} confirmed - ${price(input.totalPence)} to pay`;
  return { subject, html, text };
}

export function confirmedTelegram(input: ConfirmedInput): string {
  const cash = Boolean(input.cashPayment);
  const moment = cashMoment(input.fulfilment);
  /*
   * Opens with the greeting and their first name.
   *
   * A customer whose chat carried over from a previous order never saw the
   * bot's connect message for this one, so without this the first thing they
   * get is a bare "Order ASB-XXXX confirmed" arriving unannounced.
   *
   * No full stop after the name: the greeting reads right to left and the
   * name ends it, so a stop lands at the left-hand edge and looks as though it
   * belongs to the next line.
   */
  const first = input.name.trim().split(/\s+/)[0];
  const lines = [
    ...(first ? [esc(`السلام عليكم ${first}`), ''] : []),
    `*${esc(`Order ${input.ref} confirmed`)}*`,
    '',
    ...input.items.map(
      // Every literal here goes through esc() too. A bare "-" is reserved in
      // MarkdownV2 and rejects the whole message, which is how this line
      // silently stopped delivering payment details once.
      (i) => `• ${esc(i.title)}${i.qty > 1 ? esc(` ×${i.qty}`) : ''}${esc(' - ')}${esc(price(lineTotal(i)))}`,
    ),
    '',
    `${esc('Subtotal')} ${esc(price(input.subtotalPence))}`,
  ];
  if (input.fulfilment !== 'collection') {
    lines.push(`${esc('Postage')} ${esc(price(input.postagePence))}`);
  }
  lines.push(
    `*${esc(
      cash
        ? `Total ${price(input.totalPence)}, payable ${moment}`
        : `Total to pay ${price(input.totalPence)}`,
    )}*`,
    '',
    `*${esc(cash ? 'Paying in cash' : 'How to pay')}*`,
    esc(input.paymentInstructions),
    '',
    esc(cash ? `Quote ${input.ref} ${moment}.` : `Please quote ${input.ref} with your payment.`),
  );

  // Only where there is a payment to prove. A cash order has nothing to send a
  // screenshot of - the money changes hands in person.
  if (!cash) {
    lines.push('', esc('When you have paid, send a screenshot here and it will reach the shop.'));
  }

  return lines.join('\n');
}

/**
 * Sends the confirmation. Telegram is preferred when the customer linked their
 * chat - most arrive from the channel, so that is where they actually read -
 * but the email always goes too, because a single channel is a single point of
 * failure for the one message that carries payment details.
 */
export async function notifyOrderConfirmed(
  input: ConfirmedInput,
): Promise<{ email: boolean; telegram: boolean }> {
  const [emailResult, telegramResult] = await Promise.allSettled([
    /* Not kept to resend: when neither email nor Telegram goes, confirm.ts
       puts the order back to be confirmed again, and a kept copy would later
       send the customer an old total (or one for a cancelled order). */
    deliver({ to: input.email, ...confirmedEmail(input) }, { retriesItself: true }),
    input.telegramChatId && botConfigured()
      ? sendMessage(input.telegramChatId, confirmedTelegram(input))
      : Promise.resolve(false),
    pushToOrder(input.ref, {
      title: `Your order is confirmed · ${input.ref}`,
      body: input.cashPayment
        ? `The total is ${price(input.totalPence)}, paid in cash. Tap to see what happens next.`
        : `The total is ${price(input.totalPence)}. Tap for how to pay.`,
      url: `${input.origin}/order?ref=${input.ref}&t=${input.token}`,
    }),
  ]);

  return {
    email: emailResult.status === 'fulfilled' && emailResult.value,
    telegram: telegramResult.status === 'fulfilled' && telegramResult.value,
  };
}

// ---------------------------------------------------------------------------
// 2b. Books came off an order
// ---------------------------------------------------------------------------

export interface AmendedInput {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  /** What came off, as the lines read before they went. */
  removed: { title: string; qty: number; pricePence: number; multibuyPence?: number; fromIncoming?: boolean }[];
  /** What is left, which is the list that now describes the order. */
  items: { title: string; qty: number; pricePence: number; multibuyPence?: number }[];
  subtotalPence: number;
  postagePence: number | null;
  /** Null on an order that has not been quoted a total yet. */
  totalPence: number | null;
  fulfilment: string;
  cashPayment?: boolean;
  /** The owner's own words about the change, if they wrote any. */
  note?: string | null;
  origin: string;
}

/**
 * Tells a customer their order is smaller than it was.
 *
 * Sent on both channels, like the confirmation and for the same reason: this
 * one changes what they owe, and a single channel is a single point of failure
 * for a message about money. What it must never do is fail loudly - the copies
 * are already back on the shelf and the order already says so by the time this
 * runs, so a Telegram outage cannot be allowed to undo a change that has
 * happened. The owner is told what did and did not go out instead, and can say
 * it themselves in the thread.
 */
export async function notifyOrderAmended(
  input: AmendedInput,
): Promise<{ email: boolean; telegram: boolean }> {
  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}`;
  const copy = amendmentMessage({
    ref: input.ref,
    removed: lineSummary(input.removed),
    count: input.removed.length,
    fulfilment: input.fulfilment,
    totalPence: input.totalPence,
    cashPayment: input.cashPayment,
    notArrived: input.removed.length > 0 && input.removed.every((r) => r.fromIncoming),
  });
  const note = (input.note ?? '').trim();
  // The whole point of the message is that the list has changed, so the list is
  // the one thing it always carries - even when nothing is left to pay yet.
  const totals: { label: string; pence: number }[] =
    input.fulfilment === 'collection' || input.totalPence === null
      ? []
      : [{ label: 'Postage', pence: input.postagePence ?? 0 }];

  const html = shell(
    'Your order has been amended',
    `Reference ${input.ref}`,
    `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
     <p style="margin:0 0 18px;font-size:15px;line-height:1.6">${escapeHtml(copy.line)}</p>
     ${
       note
         ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.6;white-space:pre-line">${escapeHtml(note)}</p>`
         : ''
     }
     <p style="margin:0 0 10px;font-size:13px;color:#636b7a;text-transform:uppercase;letter-spacing:.06em">What is on your order now</p>
     ${itemRows(
       input.items,
       input.subtotalPence,
       totals,
       input.totalPence === null ? undefined : input.cashPayment ? 'Total, payable in cash' : 'Total to pay',
       input.totalPence === null ? undefined : input.totalPence,
     )}
     ${
       copy.totalLine
         ? `<p style="margin:18px 0 0;font-size:15px;line-height:1.6">${escapeHtml(copy.totalLine)}</p>`
         : `<p style="margin:18px 0 0;font-size:15px;line-height:1.6">We will send you the total and how to pay as usual.</p>`
     }
     ${button(link, 'View your order')}
     ${noReply(link)}`,
  );

  const text =
    `${copy.subject}\n\nالسلام عليكم ${input.name},\n\n${copy.line}\n\n` +
    (note ? `${note}\n\n` : '') +
    'What is on your order now:\n' +
    input.items
      .map((i) => `  ${i.title}${i.qty > 1 ? ` x${i.qty}` : ''}  ${price(lineTotal(i))}`)
      .join('\n') +
    `\n  Subtotal: ${price(input.subtotalPence)}\n` +
    (copy.totalLine ? `\n${copy.totalLine}\n` : '\nWe will send you the total and how to pay as usual.\n') +
    `\n${link}\n` +
    noReplyText(link);

  const first = input.name.trim().split(/\s+/)[0];
  const telegram = [
    ...(first ? [esc(`السلام عليكم ${first}`), ''] : []),
    `*${esc(copy.subject)}*`,
    '',
    esc(copy.line),
    ...(note ? ['', esc(note)] : []),
    '',
    `*${esc('What is on your order now')}*`,
    ...input.items.map(
      // Every literal goes through esc(). A bare "-" is reserved in MarkdownV2
      // and rejects the whole message, which is how a payment message once
      // stopped being delivered at all.
      (i) => `• ${esc(i.title)}${i.qty > 1 ? esc(` ×${i.qty}`) : ''}${esc(' - ')}${esc(price(lineTotal(i)))}`,
    ),
    '',
    `${esc('Subtotal')} ${esc(price(input.subtotalPence))}`,
    ...(copy.totalLine ? ['', `*${esc(copy.totalLine)}*`] : []),
    '',
    mdLink('Your order', link),
  ].join('\n');

  const [emailResult, telegramResult] = await Promise.allSettled([
    deliver({ to: input.email, subject: copy.subject, html, text }),
    input.telegramChatId && botConfigured()
      ? sendMessage(input.telegramChatId, telegram)
      : Promise.resolve(false),
    pushToOrder(input.ref, { title: copy.subject, body: copy.line, url: link }),
  ]);

  const sent = {
    email: emailResult.status === 'fulfilled' && emailResult.value,
    telegram: telegramResult.status === 'fulfilled' && telegramResult.value,
  };
  // Recorded where the portal already looks for a delivery problem, so an
  // amendment nobody heard about shows up beside every other failed send
  // rather than only in a Worker log.
  if (!sent.email && !sent.telegram) {
    await recordNotifyFailure(`amendment for ${input.ref} - nothing could be delivered`);
  } else {
    await clearNotifyFailure();
  }
  return sent;
}

// ---------------------------------------------------------------------------
// 2c. Books went on to an order
// ---------------------------------------------------------------------------

export interface AddedInput {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  /** What went on, as the new lines read. */
  added: { title: string; qty: number; pricePence: number; multibuyPence?: number }[];
  /** Everything the order holds now, which is the list that describes it. */
  items: { title: string; qty: number; pricePence: number; multibuyPence?: number }[];
  /** The additions are claims on a delivery rather than copies off the shelf. */
  fromIncoming?: boolean;
  subtotalPence: number;
  postagePence: number | null;
  /** Null on an order that has not been quoted a total yet. */
  totalPence: number | null;
  fulfilment: string;
  cashPayment?: boolean;
  /** The owner's own words about the change, if they wrote any. */
  note?: string | null;
  origin: string;
}

/**
 * Tells a customer their order is bigger than it was.
 *
 * The same shape as the removal message and, where it matters, the same
 * promises: both channels, because this changes what they owe; and it never
 * fails loudly, because by the time it runs the copies are already held against
 * this order and the order already says so. A Telegram outage must not be able
 * to undo a hold - the owner is told what did not go out and can say it in the
 * thread instead.
 *
 * One asymmetry is worth naming. A customer who is told nothing about a
 * *removal* ends up owing less than they think; one told nothing about an
 * addition pays too little and the shop chases them. So a failed send here is
 * reported exactly as loudly, and lands in the same place the portal already
 * looks.
 */
export async function notifyBooksAdded(
  input: AddedInput,
): Promise<{ email: boolean; telegram: boolean }> {
  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}`;
  const copy = additionMessage({
    ref: input.ref,
    added: lineSummary(input.added),
    count: input.added.length,
    fulfilment: input.fulfilment,
    fromIncoming: input.fromIncoming,
    totalPence: input.totalPence,
    cashPayment: input.cashPayment,
  });
  const note = (input.note ?? '').trim();
  const totals: { label: string; pence: number }[] =
    input.fulfilment === 'collection' || input.totalPence === null
      ? []
      : [{ label: 'Postage', pence: input.postagePence ?? 0 }];

  const html = shell(
    'Books added to your order',
    `Reference ${input.ref}`,
    `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
     <p style="margin:0 0 18px;font-size:15px;line-height:1.6">${escapeHtml(copy.line)}</p>
     ${
       note
         ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.6;white-space:pre-line">${escapeHtml(note)}</p>`
         : ''
     }
     <p style="margin:0 0 10px;font-size:13px;color:#636b7a;text-transform:uppercase;letter-spacing:.06em">What is on your order now</p>
     ${itemRows(
       input.items,
       input.subtotalPence,
       totals,
       input.totalPence === null ? undefined : input.cashPayment ? 'Total, payable in cash' : 'Total to pay',
       input.totalPence === null ? undefined : input.totalPence,
     )}
     ${
       copy.totalLine
         ? `<p style="margin:18px 0 0;font-size:15px;line-height:1.6">${escapeHtml(copy.totalLine)}</p>`
         : `<p style="margin:18px 0 0;font-size:15px;line-height:1.6">We will send you the total and how to pay as usual.</p>`
     }
     ${button(link, 'View your order')}
     ${noReply(link)}`,
  );

  const text =
    `${copy.subject}\n\nالسلام عليكم ${input.name},\n\n${copy.line}\n\n` +
    (note ? `${note}\n\n` : '') +
    'What is on your order now:\n' +
    input.items
      .map((i) => `  ${i.title}${i.qty > 1 ? ` x${i.qty}` : ''}  ${price(lineTotal(i))}`)
      .join('\n') +
    `\n  Subtotal: ${price(input.subtotalPence)}\n` +
    (copy.totalLine ? `\n${copy.totalLine}\n` : '\nWe will send you the total and how to pay as usual.\n') +
    `\n${link}\n` +
    noReplyText(link);

  const first = input.name.trim().split(/\s+/)[0];
  const telegram = [
    ...(first ? [esc(`السلام عليكم ${first}`), ''] : []),
    `*${esc(copy.subject)}*`,
    '',
    esc(copy.line),
    ...(note ? ['', esc(note)] : []),
    '',
    `*${esc('What is on your order now')}*`,
    // Every literal goes through esc(), for the reason spelled out in the
    // removal message above: one bare "-" rejects the whole message.
    ...input.items.map(
      (i) => `• ${esc(i.title)}${i.qty > 1 ? esc(` ×${i.qty}`) : ''}${esc(' - ')}${esc(price(lineTotal(i)))}`,
    ),
    '',
    `${esc('Subtotal')} ${esc(price(input.subtotalPence))}`,
    ...(copy.totalLine ? ['', `*${esc(copy.totalLine)}*`] : []),
    '',
    mdLink('Your order', link),
  ].join('\n');

  const [emailResult, telegramResult] = await Promise.allSettled([
    deliver({ to: input.email, subject: copy.subject, html, text }),
    input.telegramChatId && botConfigured()
      ? sendMessage(input.telegramChatId, telegram)
      : Promise.resolve(false),
    pushToOrder(input.ref, { title: copy.subject, body: copy.line, url: link }),
  ]);

  const sent = {
    email: emailResult.status === 'fulfilled' && emailResult.value,
    telegram: telegramResult.status === 'fulfilled' && telegramResult.value,
  };
  if (!sent.email && !sent.telegram) {
    await recordNotifyFailure(`books added to ${input.ref} - nothing could be delivered`);
  } else {
    await clearNotifyFailure();
  }
  return sent;
}

/**
 * The organiser's own link to a group basket they have just started.
 *
 * Their role is a key, not a browser setting, and a key can be lost: clearing
 * the browser or picking the basket up on a phone used to leave them an
 * ordinary member of their own group, with nobody able to send it. The link is
 * in their inbox now, exactly as an order's link is.
 */
export async function notifyGroupStarted(input: {
  name: string;
  email: string;
  code: string;
  organiserLink: string;
  shareLink: string;
}): Promise<boolean> {
  const html = shell(
    'Your group basket',
    `Reference ${input.code}`,
    `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
     <p style="margin:0 0 18px;font-size:15px;line-height:1.6">
       Your group basket is open. Send the first link to everyone adding to it; keep the second for
       yourself - it is the one that sends the order to us when the list is complete.
     </p>
     <p style="margin:0 0 6px;font-size:14px;font-weight:600">The link to share</p>
     <p style="margin:0 0 18px;font-size:13.5px;color:#4a5568;word-break:break-all">${escapeHtml(input.shareLink)}</p>
     <p style="margin:0 0 6px;font-size:14px;font-weight:600">Your own link - keep this one</p>
     <p style="margin:0 0 18px;font-size:13.5px;color:#4a5568;word-break:break-all">${escapeHtml(input.organiserLink)}</p>
     ${button(input.organiserLink, 'Open your group basket')}
     <p style="margin:20px 0 0;font-size:13.5px;color:#636b7a;line-height:1.6">
       Nothing is held or charged while a group basket is being filled. The books are only set aside
       once you send it, and it lasts a week.
     </p>
     ${noReply(null)}`,
  );

  const text =
    `Your group basket ${input.code}\n\nالسلام عليكم ${input.name},\n\n` +
    `Share this link with everyone adding to it:\n${input.shareLink}\n\n` +
    `Keep this one for yourself - it sends the order when the list is complete:\n${input.organiserLink}\n\n` +
    `Nothing is held or charged while a group basket is being filled. It lasts a week.\n` +
    noReplyText(null);

  return deliver({
    to: input.email,
    subject: `Your group basket ${input.code} - ${SITE.name}`,
    html,
    text,
  });
}

/** Plain status nudges - dispatched, cancelled. */
/**
 * Tells the owner a customer wants out of an order.
 *
 * The same two channels a new order uses, for the same reason: this needs an
 * answer, and the owner is not sitting in the portal waiting for one. It is
 * only an alert - the request is already recorded on the order, so a failure
 * here loses a nudge, not the fact.
 */
export async function notifyCancelRequest(input: {
  ref: string;
  name: string;
  email: string;
  reason: string | null;
  origin: string;
}): Promise<void> {
  const link = `${input.origin}/admin/orders/${input.ref}`;
  const ownerChatId = await getSetting('owner_telegram_chat_id');

  await Promise.allSettled([
    deliver({
      to: ownerAddress(),
      replyTo: input.email,
      subject: `Cancellation asked for - ${input.ref}`,
      html: shell(
        `Cancellation asked for`,
        `Reference ${input.ref}`,
        `<p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(input.name)} has asked to cancel this order. It is still live until you answer.</p>` +
          (input.reason
            ? `<p style="margin:16px 0 0;font-size:15px;line-height:1.6;white-space:pre-line"><strong>Their reason:</strong><br>${escapeHtml(input.reason)}</p>`
            : `<p style="margin:16px 0 0;font-size:15px;color:#6f7787">They did not give a reason.</p>`) +
          button(link, 'Open the order'),
      ),
      text:
        `${input.name} has asked to cancel ${input.ref}. It is still live until you answer.\n\n` +
        (input.reason ? `Their reason:\n${input.reason}\n\n` : 'They did not give a reason.\n\n') +
        `${link}\n`,
    }),
    ownerChatId && botConfigured()
      ? sendMessage(
          ownerChatId,
          `*${esc(`Cancellation asked for - ${input.ref}`)}*\n\n` +
            esc(`${input.name} has asked to cancel. It is still live until you answer.`) +
            (input.reason ? `\n\n${esc(input.reason)}` : '') +
            `\n\n${mdLink(`Open ${input.ref}`, link)}`,
        )
      : Promise.resolve(false),
  ]);
}

/**
 * A customer cancelled an unconfirmed request themselves.
 *
 * Nothing said so before: the customer had only the page they pressed the
 * button on, and the shop learned of it from the portal whenever it next
 * looked. Both now hear straight away - the customer that it is done and
 * nothing is owed, the shop that the copies are back on the shelf.
 */
export async function notifyCustomerCancelled(input: {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  reason: string | null;
  origin: string;
}): Promise<void> {
  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}`;
  const adminLink = `${input.origin}/admin/orders/${input.ref}`;
  const line = 'Your request has been cancelled and the books are back on the shelf. Nothing was charged and nothing is owed.';
  const ownerChatId = await getSetting('owner_telegram_chat_id');

  await Promise.allSettled([
    deliver({
      to: input.email,
      subject: `Request cancelled - ${input.ref}`,
      html: shell(
        'Request cancelled',
        `Reference ${input.ref}`,
        `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
         <p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(line)}</p>
         <p style="margin:16px 0 0;font-size:15px;line-height:1.6">If you change your mind, the order page has a button to request the same books again.</p>` +
          button(link, 'View your order') +
          noReply(link),
        'Nothing was charged and nothing is owed.',
      ),
      text:
        `Request cancelled - ${input.ref}\n\nالسلام عليكم ${input.name},\n\n${line}\n\n${link}\n` +
        noReplyText(link),
    }),
    input.telegramChatId && botConfigured()
      ? sendMessage(input.telegramChatId, `*${esc(`Request cancelled - ${input.ref}`)}*\n\n${esc(line)}`)
      : Promise.resolve(false),
    deliver({
      to: ownerAddress(),
      replyTo: input.email,
      subject: `Cancelled by the customer - ${input.ref}`,
      html: shell(
        'Cancelled by the customer',
        `Reference ${input.ref}`,
        `<p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(input.name)} cancelled this request before it was confirmed. The copies are back on the shelf.</p>` +
          (input.reason
            ? `<p style="margin:16px 0 0;font-size:15px;line-height:1.6;white-space:pre-line"><strong>Their reason:</strong><br>${escapeHtml(input.reason)}</p>`
            : '') +
          button(adminLink, 'Open the order'),
      ),
      text:
        `${input.name} cancelled ${input.ref} before it was confirmed. The copies are back on the shelf.\n\n` +
        (input.reason ? `Their reason:\n${input.reason}\n\n` : '') +
        `${adminLink}\n`,
    }),
    ownerChatId && botConfigured()
      ? sendMessage(
          ownerChatId,
          `*${esc(`Cancelled by the customer - ${input.ref}`)}*\n\n` +
            esc(`${input.name} cancelled before it was confirmed. The copies are back on the shelf.`) +
            (input.reason ? `\n\n${esc(input.reason)}` : '') +
            `\n\n${mdLink(`Open ${input.ref}`, adminLink)}`,
        )
      : Promise.resolve(false),
  ]);
}

/**
 * Tells a customer the shop is keeping their order after all.
 *
 * Without this they sit on a page that says "still live until we reply" with
 * no reply ever coming, which is worse than never having offered to ask.
 */
export async function notifyCancelDeclined(input: {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  note: string | null;
  origin: string;
}): Promise<void> {
  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}`;
  const line = 'We have looked at your order and it is going ahead as it stands.';

  await Promise.allSettled([
    deliver({
      to: input.email,
      subject: `Your order stands - ${input.ref}`,
      html: shell(
        'Your order stands',
        `Reference ${input.ref}`,
        `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
         <p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(line)}</p>` +
          (input.note
            ? `<p style="margin:16px 0 0;font-size:15px;line-height:1.6;white-space:pre-line">${escapeHtml(input.note)}</p>`
            : '') +
          button(link, 'View your order') +
          noReply(link),
      ),
      text:
        `Your order stands - ${input.ref}\n\nالسلام عليكم ${input.name},\n\n${line}\n\n` +
        (input.note ? `${input.note}\n\n` : '') +
        `${link}\n` +
        noReplyText(link),
    }),
    input.telegramChatId && botConfigured()
      ? sendMessage(
          input.telegramChatId,
          `*${esc(`Your order stands - ${input.ref}`)}*\n\n${esc(line)}` +
            (input.note ? `\n\n${esc(input.note)}` : ''),
        )
      : Promise.resolve(false),
    pushToOrder(input.ref, { title: `Your order stands · ${input.ref}`, body: line, url: link }),
  ]);
}

/**
 * Why the last status notification failed, and a way to clear it.
 *
 * `deliver()` already records send failures so the portal can say "email is
 * failing" rather than "email is configured". Nothing recorded a failure
 * *before* the send - so when notifyStatusChange threw on a bad reference, the
 * caller's .catch wrote a line to a log nobody reads and the portal went on
 * saying everything was fine for two days.
 */
export async function lastNotifyError(): Promise<{ message: string; at: number } | null> {
  const row = await env.DB.prepare(
    `SELECT value, updated_at FROM settings WHERE key = 'last_notify_error'`,
  ).first<{ value: string; updated_at: number | null }>();
  if (!row) return null;
  /* `at` lets the dashboard stop shouting about a failure nobody can act on
     any more: one older than a day is history, and Health still shows it. */
  return { message: row.value, at: (row.updated_at ?? 0) * 1000 };
}

async function recordNotifyFailure(reason: string): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('last_notify_error', ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
    ).bind(reason.slice(0, 500)).run();
  } catch {
    /* never let health-reporting break the caller */
  }
}

async function clearNotifyFailure(): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'last_notify_error'`).run();
  } catch {
    /* ignore */
  }
}

async function sendStatusChange(input: {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  status: string;
  /** Required: without it a collection customer is told their books were posted. */
  fulfilment: string;
  origin: string;
  tracking?: string | null;
  provider?: string | null;
  collectionAddress?: string;
  /** Collection orders only: they are paying cash when they arrive. */
  cashPayment?: boolean;
  /** The owner's own words when cancelling. Shown wherever the customer looks. */
  cancelNote?: string | null;
  /** What is in the parcel, listed on the paid and posted emails. */
  items?: { title: string; qty: number }[];
  /** What was paid, said back on the payment email. */
  totalPence?: number | null;
  /** Sent again by email only (after an address was put right): no Telegram or push. */
  emailOnly?: boolean;
}): Promise<void> {
  /*
   * A cancellation usually has a reason, and the standing wording cannot know
   * it - "your order has been cancelled" and nothing else invites a reply
   * asking why. It goes into all three places the customer might look, so they
   * cannot disagree with each other.
   *
   * This was declared inside confirmedEmail, which is a different function that
   * never used it and is not even given one. Every status message therefore
   * threw ReferenceError on the way out, and the throw was swallowed by the
   * caller's .catch - so nobody was told their payment had arrived, their books
   * had been posted, or that their order was cancelled.
   */
  const note = (input.cancelNote ?? '').trim();

  // The words come from lib/order-status so that email, the customer page, the
  // timeline and the portal cannot drift apart - which is exactly how collection
  // orders ended up being described as posted in three of those four places.
  const copy = statusMessage(input.status, input.fulfilment, {
    ref: input.ref,
    tracking: input.tracking,
    provider: input.provider,
    collectionAddress: input.collectionAddress,
    cashPayment: input.cashPayment,
  });
  if (!copy) return;

  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}`;
  const receipt = `${input.origin}/order/invoice?ref=${input.ref}&t=${input.token}`;
  // The subject carries the reference for the inbox; the letterhead already
  // says "Reference …" underneath, so the heading drops it rather than saying
  // it twice in two lines.
  const heading = copy.subject.replace(/ - [A-Z]{3}-[A-Z0-9]+$/, '');
  const paidLine =
    input.status === 'paid' && !input.cashPayment && input.totalPence
      ? `We received ${price(input.totalPence)}.`
      : null;
  const listed = (input.status === 'paid' || input.status === 'dispatched') && input.items?.length
    ? input.items
    : null;
  // The finished order is the moment to ask how the books were - once.
  const askReview = input.status === 'completed';

  await Promise.allSettled([
    deliver({
      to: input.email,
      subject: copy.subject,
      html: shell(
        heading,
        `Reference ${input.ref}`,
        `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
         <p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(copy.line)}${paidLine ? ` ${escapeHtml(paidLine)}` : ''}</p>
         ${
           copy.address
             ? `<p style="margin:16px 0 0;padding:12px 14px;background:#f5f4f0;border-radius:6px;font-size:15px;line-height:1.6;white-space:pre-line"><strong>Collect from</strong><br>${escapeHtml(copy.address)}</p>`
             : ''
         }
         ${copy.after ? `<p style="margin:12px 0 0;font-size:14px;line-height:1.6;color:#636b7a">${escapeHtml(copy.after)}</p>` : ''}
         ${
           listed
             ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 0;border-top:1px solid #e6e2d9">${listed
                 .map(
                   (i) =>
                     `<tr><td style="padding:8px 0;border-bottom:1px solid #e6e2d9;font-size:14px">${escapeHtml(i.title)}${i.qty > 1 ? ` <span style="color:#636b7a">× ${i.qty}</span>` : ''}</td></tr>`,
                 )
                 .join('')}</table>`
             : ''
         }
         ${
           note
             ? `<p style="margin:16px 0 0;font-size:15px;line-height:1.6;white-space:pre-line">${escapeHtml(note)}</p>`
             : ''
         }
         ${
           /* One button. Tracking is what a dispatched customer came for;
              the order page goes under it as a plain link rather than a
              second identical button competing with it. */
           copy.trackingLink
             ? button(copy.trackingLink, 'Track this parcel') + textLink(link, 'View your order')
             : askReview
               ? `<p style="margin:18px 0 0;font-size:15px;line-height:1.6">How was your order? A star rating takes a few seconds and helps other students choose.</p>` +
                 button(`${link}#review`, 'Review your order') + textLink(link, 'View your order')
               : button(link, 'View your order')
         }
         ${input.status === 'paid' && !input.cashPayment ? textLink(receipt, 'View or print your receipt') : ''}
         ${noReply(link)}`,
      ),
      text:
        `${copy.subject}\n\nالسلام عليكم ${input.name},\n\n${copy.line}${paidLine ? ` ${paidLine}` : ''}\n\n` +
        (copy.address ? `Collect from:\n${copy.address}\n\n` : '') +
        (copy.after ? `${copy.after}\n\n` : '') +
        (listed ? listed.map((i) => `- ${i.title}${i.qty > 1 ? ` × ${i.qty}` : ''}`).join('\n') + '\n\n' : '') +
        (note ? `${note}\n\n` : '') +
        (copy.trackingLink ? `Track it here: ${copy.trackingLink}\n\n` : '') +
        (askReview ? `How was your order? Review it here: ${link}#review\n\n` : '') +
        `${link}\n` +
        noReplyText(link),
    }),
    input.telegramChatId && botConfigured() && !input.emailOnly
      ? sendMessage(
          input.telegramChatId,
          `*${esc(copy.subject)}*\n\n${esc(copy.line)}` +
            (copy.address ? `\n\n${esc(copy.address)}` : '') +
            (copy.after ? `\n\n${esc(copy.after)}` : '') +
            (note ? `\n\n${esc(note)}` : '') +
            (copy.trackingLink ? `\n\n${mdLink('Track it here', copy.trackingLink)}` : '') +
            (askReview ? `\n\n${esc('How was your order?')} ${mdLink('Review it', `${link}#review`)}` : ''),
        )
      : Promise.resolve(false),
    input.emailOnly
      ? Promise.resolve()
      : pushToOrder(input.ref, {
          title: heading,
          body: copy.line + (paidLine ? ` ${paidLine}` : ''),
          url: link,
        }),
  ]);

  if (askReview) {
    await env.DB.prepare('UPDATE orders SET review_invited_at = COALESCE(review_invited_at, unixepoch()) WHERE ref = ?')
      .bind(input.ref)
      .run()
      .catch(() => {});
  }
}

/**
 * Tells the customer their order moved, and records it if that fails.
 *
 * The recording is the point. This threw on every call for two days and the
 * only trace was a console line in a Worker log; the portal went on reporting
 * that email was healthy, because a send that never happened cannot fail.
 */
export async function notifyStatusChange(
  input: Parameters<typeof sendStatusChange>[0],
): Promise<void> {
  try {
    await sendStatusChange(input);
    await clearNotifyFailure();
  } catch (err) {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    await recordNotifyFailure(`${input.status} for ${input.ref} - ${reason}`);
    throw err;
  }
}


// ---------------------------------------------------------------------------
// 3. Somebody said something
// ---------------------------------------------------------------------------

/** Enough to judge whether it needs answering now, not enough to answer from. */
function preview(body: string | null, hasImage: boolean): string {
  const text = (body ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return hasImage ? 'Sent a photo.' : 'Sent a message.';
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

/**
 * The message as written, line breaks and all, for a channel that can hold it.
 * Telegram's limit is 4096 characters and a thread message is far shorter, so
 * the cap only guards against that changing.
 */
function whole(body: string | null): string | null {
  const text = (body ?? '').trim();
  if (!text) return null;
  return text.length > 3500 ? `${text.slice(0, 3499)}…` : text;
}

/**
 * Do not tell the same customer twice in half an hour.
 *
 * A full test run is already about 38 emails, which is most of a day's free
 * Resend allowance; five replies in a row must not be five emails. The rule is
 * deliberately per-order state on the order rather than a global marker, so one
 * chatty conversation cannot silence a different customer's first notification.
 *
 * The debounce lifts as soon as the customer opens the thread - `markRead`
 * clears `unread_for_customer`, and an unread count of zero means the last
 * notification did its job and the next one is worth sending.
 */
const NOTIFY_EVERY = 30 * 60;

/**
 * Records which order a message in the owner's chat was about.
 *
 * Telegram puts `reply_to_message.message_id` on a reply, so this row is what
 * turns "they answered something" into "they answered this order" - exactly,
 * rather than by guessing at the most recent one and risking the shop's words
 * landing in a stranger's thread.
 */
export async function rememberOwnerNotice(messageId: number, orderId: number): Promise<void> {
  // A copy Telegram took without naming it cannot be replied to by id.
  if (!messageId) return;
  await env.DB.prepare('INSERT OR REPLACE INTO owner_notices (message_id, order_id) VALUES (?, ?)')
    .bind(messageId, orderId)
    .run()
    .catch(() => {
      /* the notification went; being unable to remember it only costs the
         reply-to shortcut, not the message */
    });
}

export async function notifyNewMessage(input: {
  orderId: number;
  ref: string;
  /** Who spoke. The notification goes to the other one. */
  sender: 'customer' | 'owner';
  name: string;
  email: string;
  telegramChatId?: string | null;
  body: string | null;
  hasImage: boolean;
  origin: string;
}): Promise<void> {
  try {
    if (input.sender === 'customer') await tellOwner(input);
    else await tellCustomer(input);
    await clearNotifyFailure();
  } catch (err) {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    await recordNotifyFailure(`message on ${input.ref} - ${reason}`);
    /*
     * Swallowed, unlike a status change. The message is already saved and both
     * sides can see it on their own page; a Telegram outage must not turn into
     * a 500 that loses what the customer typed.
     */
  }
}

/**
 * The owner hears about a customer message on Telegram, immediately.
 *
 * They are bound to the bot, so there is a channel that reaches their phone -
 * which is why the portal does not poll for this at all. No debounce here: the
 * owner asked to be told, and a customer sending three messages is three things
 * they may need to act on.
 */
async function tellOwner(input: {
  orderId: number;
  ref: string;
  name: string;
  body: string | null;
  hasImage: boolean;
  origin: string;
}): Promise<void> {
  const ownerChatId = (await getSetting('owner_telegram_chat_id')).trim();

  const line = preview(input.body, input.hasImage);

  // The owner's phone too, when it has notifications on. Never instead of
  // Telegram or email: a push service taking a message says nothing about
  // whether a phone showed it. Started now and awaited at the end, so a slow
  // push service never holds up Telegram. pushToOwner never throws.
  const phone = pushToOwner('message', {
    title: `Message from ${input.name}`,
    body: `“${line.slice(0, 120)}”`,
    url: `/admin/orders/${input.ref}#thread`,
  });

  /*
   * Telegram, then email if it did not go.
   *
   * These used to run side by side with email switched off whenever a chat was
   * bound - so a Telegram outage meant the owner simply never heard that a
   * customer had written, because `sendMessage` reports an API failure by
   * returning false rather than by throwing.
   */
  const viaTelegram =
    ownerChatId && botConfigured()
      ? await (async () => {
          const sent = await sendMessageId(
            ownerChatId,
            [
              `*${esc(`Message on ${input.ref}`)}*`,
              '',
              esc(`${input.name}: ${line}`),
              '',
              esc('Reply to this message to answer them.'),
              '',
              mdLink('Or open the thread', `${input.origin}/admin/orders/${input.ref}`),
            ].join('\n'),
          );

          /*
           * Remembered so the owner can simply reply to it.
           *
           * Telegram puts `reply_to_message.message_id` on the reply, so this
           * row is what turns "they answered something" into "they answered
           * this order" - exactly, rather than by guessing at the most recent
           * one and risking the shop's words landing in a stranger's thread.
           */
          if (sent !== null) await rememberOwnerNotice(sent, input.orderId);
          return sent !== null;
        })()
      : false;

  const results = await Promise.allSettled([
    // The owner's own inbox, whenever the bot could not be used or would not
    // take it. An owner who does not hear is the failure that matters here.
    viaTelegram
      ? Promise.resolve(true)
      : deliver({
          to: ownerAddress(),
          subject: `Message on ${input.ref} - ${input.name}`,
          html: shell(
            `Message on ${input.ref}`,
            input.name,
            `<p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(line)}</p>` +
              button(`${input.origin}/admin/orders/${input.ref}`, 'Open the thread'),
          ),
          text: `${input.name} on ${input.ref}: ${line}\n\n${input.origin}/admin/orders/${input.ref}`,
        }),
  ]);
  const reached =
    viaTelegram || results.some((r) => r.status === 'fulfilled' && r.value === true);
  for (const r of results) {
    if (r.status === 'rejected') console.error('[notify] message-to-owner failed', r.reason);
  }
  // Surfaced rather than swallowed: `notifyNewMessage` records it against
  // `settings.last_notify_error`, which is what the dashboard reads.
  await phone;
  if (!reached) throw new Error(`no channel reached the owner about ${input.ref}`);
}

/**
 * The customer hears about an owner reply - Telegram if they connected,
 * email otherwise.
 *
 * The email is a doorbell, not the message: sender, one line, and a link back
 * to the thread. Enough to judge urgency, not enough to answer by replying to
 * an address nobody reads.
 *
 * Telegram is the conversation itself, so it carries every reply, whole.
 */
async function tellCustomer(input: {
  orderId: number;
  ref: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  body: string | null;
  hasImage: boolean;
  origin: string;
}): Promise<void> {
  const line = preview(input.body, input.hasImage);
  const link = `${input.origin}/order?ref=${input.ref}&t=${await tokenFor(input.orderId)}`;

  /*
   * "Replied" only when there was something to reply to. The shop often writes
   * first - a question about an edition, a delay - and "The shop has replied"
   * to somebody who never wrote reads like a message they missed.
   */
  const customerWrote = Boolean(
    await env.DB.prepare(`SELECT 1 FROM messages WHERE order_id = ? AND sender = 'customer' LIMIT 1`)
      .bind(input.orderId)
      .first(),
  );
  const heading = customerWrote ? 'The shop has replied' : 'A message from the shop';
  const tgTitle = customerWrote ? `A reply about ${input.ref}` : `A message about ${input.ref}`;
  const subject = customerWrote
    ? `A reply about your order ${input.ref}`
    : `New message about your order ${input.ref}`;

  /*
   * Telegram first if they connected, email if they did not - and email anyway
   * if Telegram would not take it.
   *
   * `sendMessage` returns false for an API failure rather than throwing, and
   * that false used to be discarded: the customer heard nothing, the debounce
   * marker was stamped anyway so nothing would try again for half an hour, and
   * the health line on the dashboard was cleared as though all was well.
   *
   * The half-hour debounce is not applied to Telegram. It exists for the email
   * allowance, and it lifts when the customer opens their order page - which
   * someone talking to the bot never does. So it used to deliver the first of
   * the owner's replies and silently drop every other one for thirty minutes:
   * three answers in a row arrived as one, cut at 140 characters, and the
   * customer was left asking "?" into a chat that had stopped answering.
   */
  // Every message, not only the first in half an hour: the debounce below is
  // there for the email allowance, and a notification costs nothing. The
  // newest one replaces the last on the lock screen anyway.
  await pushToOrder(input.ref, { title: heading, body: line, url: `${link}#thread` });

  let delivered = false;

  if (input.telegramChatId && botConfigured()) {
    delivered = await sendMessage(
      input.telegramChatId,
      [
        `*${esc(tgTitle)}*`,
        '',
        esc(whole(input.body) ?? line),
        '',
        mdLink('Open your order', link),
      ].join('\n'),
    );
  }

  if (!delivered && !(await notificationDue(input.orderId))) return;

  if (!delivered) {
    // Either they are not on Telegram, or Telegram would not take it. Both end
    // up here, because an undelivered message is worse than a duplicate one.
    delivered = await deliver({
      to: input.email,
      subject,
      html: shell(
        heading,
        `About order ${input.ref}`,
        `<p style="margin:0 0 4px;font-size:13px;color:#636b7a">${escapeHtml(SITE.name)} said</p>` +
          `<p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(line)}</p>` +
          button(link, 'Read it and reply') +
          noReply(link),
      ),
      text: `${SITE.name} said: ${line}\n\nRead it and reply: ${link}` + noReplyText(link),
    });
  }

  /*
   * Only once something actually went. Stamping this on a failed send is what
   * turned one dropped notification into thirty minutes of silence.
   */
  if (!delivered) throw new Error(`no channel accepted the message notice for ${input.ref}`);

  await env.DB.prepare('UPDATE orders SET message_notified_at = unixepoch() WHERE id = ?')
    .bind(input.orderId)
    .run();
}

/**
 * Whether this customer is due a nudge.
 *
 * Due when they have read everything so far - an unread count of zero means the
 * last notification was acted on - or when half an hour has gone by regardless.
 */
async function notificationDue(orderId: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT COALESCE(unread_for_customer, 0) AS unread, message_notified_at
       FROM orders WHERE id = ?`,
  )
    .bind(orderId)
    .first<{ unread: number; message_notified_at: number | null }>();
  if (!row) return false;

  // The message just written is itself unread, so "they have read everything
  // else" is a count of one, not zero.
  if (row.unread <= 1) return true;
  if (!row.message_notified_at) return true;
  return Math.floor(Date.now() / 1000) - row.message_notified_at >= NOTIFY_EVERY;
}

/** The customer's own link, which only the server may assemble. */
async function tokenFor(orderId: number): Promise<string> {
  const row = await env.DB.prepare('SELECT access_token FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ access_token: string }>();
  return row?.access_token ?? '';
}

// ---------------------------------------------------------------------------
// 4. A book somebody was waiting for has come back
// ---------------------------------------------------------------------------

/**
 * Tells one person that one title is back.
 *
 * One message rather than the whole list, because the list is no longer a list:
 * `drainStockAlerts` holds a lease per row and needs a per-row answer to record
 * against it. Sending the batch here and reporting a total meant a refusal
 * could only ever be attributed to "somebody", which is why the failures used
 * to be put back as a group and counted as a number.
 *
 * `true` means the provider took it and the row may be deleted. `deliver`
 * reports a refusal by returning false and an outage by throwing; the caller
 * treats both as not sent, so this deliberately does not catch.
 */
export async function sendBackInStock(
  alert: { email: string; title: string; slug: string },
  origin: string,
): Promise<boolean> {
  const link = `${origin}/book/${alert.slug}`;
  return await deliver({
    to: alert.email,
    subject: BACK_IN_STOCK.subject(alert.title),
    html: shell(
      BACK_IN_STOCK.heading,
      alert.title,
      `<p style="margin:0;font-size:15px;line-height:1.6">You asked us to tell you when
         <strong>${escapeHtml(alert.title)}</strong> came back. It is on the shelf now.</p>` +
        button(link, 'See it in the shop') +
        `<p style="margin:20px 0 0;font-size:13.5px;color:#636b7a;line-height:1.6">
           Stock is limited and we have not held a copy for you - it is first come.
           This is the only message you will get about it; we do not keep your address
           once it has been used.</p>` +
        contactFooter('You are getting this because you asked to be told when this book was back.'),
      `${alert.title} is on the shelf now`,
    ),
    text:
      `${alert.title} is back in stock at ${SITE.name}.\n\n${link}\n\n` +
      'We have not held a copy - it is first come. This is the only message you will ' +
      'get about it, and we do not keep your address once it has been used.' +
      contactFooterText('You are getting this because you asked to be told when this book was back.'),
  }, { retriesItself: true });
}

// ---------------------------------------------------------------------------
// 5. How was your order?
// ---------------------------------------------------------------------------

/**
 * Asks a customer from an earlier, finished order to review their books.
 *
 * Sent from the portal by the owner, a batch at a time, and only to orders
 * that were never asked. Telegram if they connected it - that is where they
 * read - and email otherwise, never both, because this is a request and not
 * news about money or an order. True when something was accepted.
 */
export async function notifyReviewInvite(input: {
  ref: string;
  token: string;
  name: string;
  email: string;
  telegramChatId?: string | null;
  titles: string[];
  origin: string;
}): Promise<boolean> {
  const link = `${input.origin}/order?ref=${input.ref}&t=${input.token}#review`;
  const books =
    input.titles.length === 1
      ? input.titles[0]
      : `${input.titles.slice(0, -1).join(', ')} and ${input.titles[input.titles.length - 1]}`;
  const line = `How was your order of ${books}? A star rating takes a few seconds and helps other students choose.`;

  if (input.telegramChatId && botConfigured()) {
    const sent = await sendMessage(
      input.telegramChatId,
      [`*${esc('How was your order?')}*`, '', esc(line), '', mdLink('Review your order', link)].join('\n'),
    ).catch(() => false);
    if (sent) return true;
  }

  return deliver({
    to: input.email,
    subject: `How was your order? - ${input.ref}`,
    html: shell(
      'How was your order?',
      `Reference ${input.ref}`,
      `<p style="margin:0 0 16px;font-size:15px">السلام عليكم ${escapeHtml(input.name)},</p>
       <p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(line)}</p>` +
        button(link, 'Review your order') +
        (SITE.googleReviewUrl ? textLink(SITE.googleReviewUrl, 'Or review the shop on Google') : '') +
        `<p style="margin:16px 0 0;font-size:13px;color:#636b7a;line-height:1.6">You can post it with your name or anonymously. We will not ask again about this order.</p>`,
    ),
    text: `How was your order?\n\nالسلام عليكم ${input.name},\n\n${line}\n\nReview it here: ${link}\n\nWe will not ask again about this order.`,
  }, { retriesItself: true }).catch(() => false);
}
