import { HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { HttpError, PortalUser, requireUser } from './auth';

/** A handler may return a finished response or plain data. A data field that happens to be called "status" (a request's status, say) is still data. */
function isResponse(out: unknown): out is HttpResponseInit {
  if (!out || typeof out !== 'object') return false;
  const o = out as Record<string, unknown>;
  return 'jsonBody' in o || 'body' in o || typeof o.status === 'number';
}

type Handler = (req: HttpRequest, user: PortalUser, ctx: InvocationContext) => Promise<HttpResponseInit | unknown>;

/** Wraps every endpoint: checks who is calling first, then turns errors into plain messages. */
export function secured(handler: Handler) {
  return async (req: HttpRequest, ctx: InvocationContext): Promise<HttpResponseInit> => {
    try {
      // Static Web Apps can overwrite the Authorization header on its way to the API, so the portal sends its token in X-Portal-Token.
      const user = await requireUser(req.headers.get('x-portal-token') ?? req.headers.get('authorization'), req.headers.get('x-portal-account'));
      const out = await handler(req, user, ctx);
      if (isResponse(out)) return out;
      return { status: 200, jsonBody: out };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, jsonBody: { error: e.message } };
      ctx.error(e);
      return { status: 500, jsonBody: { error: 'Something went wrong on our side. Try again, and tell an Admin if it keeps happening.' } };
    }
  };
}

type OpenHandler = (req: HttpRequest, ctx: InvocationContext) => Promise<HttpResponseInit | unknown>;

/** For the few endpoints a person reaches before they are signed in: outside sign-in and accepting an invite. */
export function open(handler: OpenHandler) {
  return async (req: HttpRequest, ctx: InvocationContext): Promise<HttpResponseInit> => {
    try {
      const out = await handler(req, ctx);
      if (isResponse(out)) return out;
      return { status: 200, jsonBody: out, headers: { 'Cache-Control': 'no-store' } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, jsonBody: { error: e.message } };
      ctx.error(e);
      return { status: 500, jsonBody: { error: 'Something went wrong on our side. Try again, and tell an Admin if it keeps happening.' } };
    }
  };
}

export async function readJson<T>(req: HttpRequest): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new HttpError(400, 'The request was not readable.'); }
}
