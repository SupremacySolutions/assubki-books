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

  return email.deliver({
    to: order.email,
    subject,
    text: `${subject}\n\n${text}\n\n${order.link}` + email.noReplyText(order.link),
    html: email.shell(
      subject,
      '',
      `<p>${email.escapeHtml(line)}</p>` +
        (after ? `<p style="white-space:pre-line">${email.escapeHtml(after)}</p>` : '') +
        email.button(order.link, 'View your order') + email.noReply(order.link),
    ),
  }, { retriesItself: true });
}
