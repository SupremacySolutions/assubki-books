import { cashMoment, replyChannel, type StatusMessage } from './order-status.ts';

interface ReminderCopy {
  ref: string;
  total: string | null;
  instructions: string | null;
  fulfilment: string;
  cashPayment: boolean;
}

export function paymentReminder(order: ReminderCopy): StatusMessage {
  const { ref, total, instructions, fulfilment, cashPayment } = order;
  const subject = `A gentle reminder about your order ${ref}`;
  const amount = total ? `Your order comes to ${total}` : 'Your total is on your order page';
  const line = cashPayment
    ? `${amount}, payable in cash ${cashMoment(fulfilment)}. Please get in touch to agree a time.`
    : `${amount}. Please quote ${ref} with your payment. If you have already paid, you can send us the screenshot from your order page.`;
  return { subject, line, after: instructions || undefined };
}

export async function sendPaymentReminder(order: ReminderCopy & {
  email: string;
  telegramChatId: string | null;
  link: string;
}): Promise<boolean> {
  // Load Worker delivery bindings only when sending, so the copy can be tested in Node.
  const [email, telegram] = await Promise.all([import('./email'), import('./telegram')]);
  const { subject, line, after } = paymentReminder(order);
  const text = [line, after].filter(Boolean).join('\n\n');
  if (replyChannel(order.telegramChatId) === 'telegram' && order.telegramChatId && telegram.botConfigured()) {
    const sent = await telegram.sendMessage(
      order.telegramChatId,
      `*${telegram.esc(subject)}*\n\n${telegram.esc(text)}\n\n${telegram.mdLink('View your order', order.link)}`,
    );
    if (sent) return true;
  }

  /* Laid out like the confirmation it follows up: the same letterhead line with
     the amount, and the payment details in the same box, so the customer
     recognises what they are being reminded of. The paragraphs carried no
     styling before, so each mail app set them in its own default font. */
  const { escapeHtml } = email;
  const due = order.total ? ` · ${order.total}${order.cashPayment ? ' in cash' : ' to pay'}` : '';
  const box = after
    ? `<div style="margin:20px 0 0;padding:16px;background:#f5f4f0;border:1px solid #ddd9d1;border-radius:3px">
         <p style="margin:0 0 8px;font-size:15px;font-weight:600">${order.cashPayment ? 'Paying in cash' : 'How to pay'}</p>
         <p style="margin:0;font-size:14.5px;color:#4a5568;line-height:1.65;white-space:pre-line">${escapeHtml(after)}</p>
       </div>`
    : '';
  return email.deliver({
    to: order.email,
    subject,
    text: `${subject}\n\n${text}\n\n${order.link}` + email.noReplyText(order.link),
    html: email.shell(
      'A reminder about your order',
      `Reference ${order.ref}${due}`,
      // The reference is what they type into their bank, so it never breaks at its hyphen.
      `<p style="margin:0;font-size:15px;line-height:1.6">${escapeHtml(line).split(escapeHtml(order.ref)).join(
        `<strong style="white-space:nowrap">${escapeHtml(order.ref)}</strong>`,
      )}</p>` +
        box +
        email.button(order.link, 'View your order') + email.noReply(order.link),
      line,
    ),
  }, { retriesItself: true });
}
