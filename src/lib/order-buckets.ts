import { attentionFor, type Attention } from './attention.ts';

export const ORDER_BUCKET_LABELS = {
  needs: 'Needs you',
  confirm: 'To confirm',
  payment: 'Awaiting payment',
  post: 'To post',
  reserved: 'Reserved',
  onway: 'On its way',
  done: 'Done',
} as const;

export type Bucket = keyof typeof ORDER_BUCKET_LABELS;

export const ORDER_STATUS_BUCKETS = {
  requested: 'confirm',
  awaiting_payment: 'payment',
  paid: 'post',
  dispatched: 'onway',
} as const;

export const NEEDS_BUCKETS = ['confirm', 'payment', 'post'] as const;

interface OrderState {
  status: string;
  fulfilment: string;
  cash_payment: number;
  /** A reservation with books still to arrive. */
  reservation: boolean;
}

export function bucketOf(o: OrderState): Exclude<Bucket, 'needs'> {
  if (o.reservation && (o.status === 'requested' || o.status === 'awaiting_payment')) return 'reserved';
  return Object.hasOwn(ORDER_STATUS_BUCKETS, o.status)
    ? ORDER_STATUS_BUCKETS[o.status as keyof typeof ORDER_STATUS_BUCKETS]
    : 'done';
}

type RowAction =
  | { label: 'Confirm'; endpoint: 'confirm' }
  | { label: 'Mark paid' | 'Mark posted' | 'Collected'; endpoint: 'status' }
  | { label: 'Open'; endpoint: null };

export function rowAction(o: OrderState): RowAction {
  switch (bucketOf(o)) {
    case 'confirm': return { label: 'Confirm', endpoint: 'confirm' };
    case 'payment': return { label: 'Mark paid', endpoint: 'status' };
    case 'post': return { label: o.fulfilment === 'collection' ? 'Collected' : 'Mark posted', endpoint: 'status' };
    default: return { label: 'Open', endpoint: null };
  }
}

interface OrderDates {
  created_at: number;
  confirmed_at: number | null;
  paid_at: number | null;
  expires_at: number | null;
  pay_by: number | null;
  lapsed_at: number | null;
}

export function orderTiming(bucket: Exclude<Bucket, 'needs'>, o: OrderDates, now: number): {
  tone: Attention;
  label: string | null;
} {
  if (bucket === 'reserved' || bucket === 'onway' || bucket === 'done') {
    return { tone: 'clear', label: null };
  }

  const deadline = o.pay_by ?? (bucket === 'confirm' ? o.expires_at : null);
  const lapsed = bucket !== 'post' && (o.lapsed_at !== null || (deadline !== null && deadline <= now));
  const since = bucket === 'post' ? o.paid_at : bucket === 'payment' ? o.confirmed_at : null;
  const hours = Math.max(0, (now - (since ?? o.created_at)) / 3600);
  const tone = lapsed ? 'overdue' : attentionFor(bucket, { count: 1, oldestAgeHours: hours });
  let label = hours < 1 ? 'Just in' : hours < 48 ? `${Math.floor(hours)}h` : `${Math.floor(hours / 24)} days`;
  if (bucket === 'post' && hours >= 24 && hours < 48) label = 'Yesterday';
  if (bucket === 'confirm' && deadline !== null && !lapsed) {
    // Hours while it is close, days beyond that - "135h left" made the owner
    // do the division, and the order page already says "6 more days".
    const left = deadline - now;
    const days = Math.ceil(left / 86400);
    label = left < 48 * 3600
      ? `${Math.max(1, Math.ceil(left / 3600))}h left`
      : `${days} days left`;
  }
  if (lapsed) label = o.pay_by ? 'week set aside ran out' : 'hold ran out';
  return { tone, label };
}

export const POST_BATCH_LIMIT = 25;
