import type { APIRoute } from 'astro';
import { closePreorder, linkToShipment, syncPreorderPost } from '../../../../../lib/preorders';
import { readForm, readJson } from '../../../../../lib/request-body';

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url, redirect }) => {
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id < 1) return new Response('Bad request', { status: 400 });

  const json = request.headers.get('content-type')?.startsWith('application/json');
  const body = json ? await readJson(request) : null;
  const form = json ? null : await readForm(request);
  if (!body && !form) return new Response('Bad request', { status: 400 });
  const back = `/admin/preorders?id=${id}`;

  if (form?.get('action') === 'close') {
    if (await closePreorder(id)) await syncPreorderPost(id, url.origin);
    return redirect(back, 303);
  }

  const shipmentId = Number(body?.shipmentId ?? form?.get('shipmentId'));
  if (!Number.isSafeInteger(shipmentId) || shipmentId < 1) {
    return new Response('Choose a shipment', { status: 400 });
  }

  const linked = await linkToShipment(id, shipmentId);
  if (linked) await syncPreorderPost(id, url.origin);
  if (json) return Response.json(linked ?? { error: 'Could not add to the shipment' }, { status: linked ? 200 : 409 });
  return redirect(`${back}&${linked ? 'linked=1' : 'e=shipment'}`, 303);
};
