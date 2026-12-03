export type Step = 'request' | 'confirmed' | 'paid' | 'posted' | 'delivered';
type State = 'done' | 'current' | 'todo';

const steps: Step[] = ['request', 'confirmed', 'paid', 'posted', 'delivered'];

const labels: Record<Step, string> = {
  request: 'Request',
  confirmed: 'Confirmed',
  paid: 'Paid',
  posted: 'Posted',
  delivered: 'Delivered',
};

export function stepLabel(step: Step, fulfilment: string): string {
  if (fulfilment === 'collection') {
    if (step === 'posted') return 'Ready';
    if (step === 'delivered') return 'Collected';
  }
  return labels[step];
}

export function orderProgressCancelled(status: string): boolean {
  return status === 'cancelled';
}

export function progress(
  status: string,
  fulfilment: string,
  cash: boolean,
): { step: Step; state: State }[] {
  const current = ({
    requested: 0,
    awaiting_payment: 1,
    paid: fulfilment === 'collection' ? 3 : cash ? 1 : 2,
    dispatched: 3,
    completed: steps.length,
  } as Record<string, number | undefined>)[status] ?? -1;

  return steps.map((step, index) => ({
    step,
    // On cash orders, setting books aside or sending them does not record payment.
    state: (cash && step === 'paid' && status !== 'completed') || current < 0 || index > current
      ? 'todo'
      : index === current ? 'current' : 'done',
  }));
}

const ordinals = new Intl.PluralRules('en-GB', { type: 'ordinal' });
const suffixes = { one: 'st', two: 'nd', few: 'rd', other: 'th', zero: 'th', many: 'th' };

export function orderOrdinal(count: number): string {
  return `${count}${suffixes[ordinals.select(count)]}`;
}
