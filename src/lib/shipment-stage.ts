export type Stage = 'draft' | 'open' | 'arrived' | 'spares_listed';

export function shipmentStage(shipment: {
  status: 'draft' | 'open' | 'arrived';
  spareCopies: number;
  sparesListed: boolean;
}): Stage {
  if (shipment.status !== 'arrived') return shipment.status;
  return shipment.spareCopies === 0 && shipment.sparesListed ? 'spares_listed' : 'arrived';
}

const actions = {
  draft: { label: 'Check and open it', tone: 'primary' },
  open: { label: 'Record the delivery', tone: 'primary' },
  arrived: { label: 'List the spare copies', tone: 'primary' },
  spares_listed: { label: 'Open', tone: 'plain' },
} as const;

export function stageAction(stage: Stage, problem: boolean) {
  return problem ? { label: 'Retry the emails', tone: 'danger' } as const : actions[stage];
}
