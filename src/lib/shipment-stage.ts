/*
 * Three stages, and recording the delivery is the last.
 *
 * There used to be a fourth, "Spare copies on sale", reached only by moving
 * every unreserved copy into Listings. The owner does not do that - by
 * December 2026 no spare copy from any shipment had been moved - so every
 * arrived shipment sat one stage short of done for ever, with "List the spare
 * copies" as its button. Once it has arrived, a shipment is finished.
 */
export type Stage = 'draft' | 'open' | 'arrived';

export function shipmentStage(shipment: { status: 'draft' | 'open' | 'arrived' }): Stage {
  return shipment.status;
}

const actions = {
  draft: { label: 'Check and open it', tone: 'primary' },
  open: { label: 'Record the delivery', tone: 'primary' },
  arrived: { label: 'Open', tone: 'plain' },
} as const;

export function stageAction(stage: Stage, problem: boolean) {
  return problem ? { label: 'Retry the emails', tone: 'danger' } as const : actions[stage];
}
