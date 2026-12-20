/**
 * Camplist API: sign-in for the app, and the endpoint PowerSync's upload queue calls.
 *
 * Reads never come here: they stream from Postgres to each phone through the PowerSync service.
 *
 * Routes (all JSON; "Bearer" = the Better Auth session token the app stores):
 * - POST /api/auth/sign-in/anonymous   Better Auth; a guest. Token in the `set-auth-token` header.
 * - GET  /api/auth/jwks                Better Auth; the keys PowerSync verifies JWTs with.
 * - POST /auth/send-code {email}       emails a six-digit code
 * - POST /auth/verify-code {email, code}   Bearer optional (the guest signing in)
 *        → { token, user: { id, email }, created }; joins an invited household;
 *          an account still named "Me" takes its email
 * - GET  /auth/token                   Bearer → { token } (a 15-minute JWT for PowerSync)
 * - GET  /me                           Bearer → { id, email, isGuest }; the same two, for a non-guest
 * - POST /invitations {personId, email} Bearer, not a guest → { ok } (emails the invitee)
 * - POST /upload { ops }               Bearer → { ok, rejected }
 */
import { serve } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { API_URL, auth, devCodes } from './auth.ts';
import { nameFromEmail, takeOutcome } from './link.ts';
import { acceptInvitation, createInvitation, InviteRefused } from './invite.ts';
import { applyUpload, type CrudOp } from './upload.ts';

type Session = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;
const app = new Hono<{ Variables: { session: Session } }>();

// The web build calls from its own origin. Any origin is safe here: auth is a Bearer token the
// page holds, never a cookie, so a foreign page can't act as anyone. `set-auth-token` carries
// the token back from sign-in.
app.use(
  '*',
  cors({ allowHeaders: ['authorization', 'content-type'], exposeHeaders: ['set-auth-token'] }),
);

app.get('/health', (c) => c.json({ ok: true }));
app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));

/** Runs a Better Auth route as if the app had called it, keeping the caller's Bearer token. */
function forward(c: Context, path: string, init: { method: string; body?: unknown }) {
  const headers = new Headers({ 'content-type': 'application/json' });
  const bearer = c.req.header('authorization');
  if (bearer) headers.set('authorization', bearer);
  return auth.handler(
    new Request(`${API_URL}/api/auth${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
}

app.post('/auth/send-code', async (c) => {
  const { email } = await c.req.json<{ email: string }>();
  const res = await forward(c, '/email-otp/send-verification-otp', {
    method: 'POST',
    body: { email: email.trim().toLowerCase(), type: 'sign-in' },
  });
  return c.json(res.ok ? { ok: true } : await res.json(), res.ok ? 200 : 400);
});

/**
 * Signs in with the emailed code. Sent with the guest's Bearer token, so Better Auth's anonymous
 * plugin links the guest (see link.ts) before this answers.
 *
 * `created` keeps InstantDB's meaning: true when nothing was left behind (a new account took
 * the guest over, or there was no guest), false when an existing account left the guest's
 * household to be merged.
 */
app.post('/auth/verify-code', async (c) => {
  const { email, code } = await c.req.json<{ email: string; code: string }>();
  const res = await forward(c, '/sign-in/email-otp', {
    method: 'POST',
    body: { email: email.trim().toLowerCase(), otp: code.trim() },
  });
  const body = (await res.json()) as { user?: { id: string; email: string }; message?: string };
  const token = res.headers.get('set-auth-token');
  if (!res.ok || !token || !body.user) {
    return c.json({ error: body.message ?? 'That code did not work' }, 400);
  }
  // Before answering, so the app's first sync as this account already shows the household.
  await settleAccount(body.user.id, body.user.email);
  return c.json({
    token,
    user: { id: body.user.id, email: body.user.email },
    created: takeOutcome(body.user.id),
  });
});

app.get('/auth/token', (c) => forward(c, '/token', { method: 'GET' }));

/**
 * Brings an email account up to date: joins the household it was invited to, then names it by
 * its email wherever it is still "Me" (an invitee takes the invited person's name instead).
 *
 * Never fails the request it rides on: a sign-in that can't do these is still a sign-in, and
 * the next launch tries again.
 */
async function settleAccount(userId: string, email: string) {
  try {
    await acceptInvitation(userId, email);
    await nameFromEmail(userId, email);
  } catch (error) {
    console.error('settling the account failed', userId, error);
  }
}

/** Dev only (no email provider): the last code sent to an address, for the integration test. */
if (devCodes) {
  const codes = devCodes;
  app.get('/dev/last-code', (c) => c.json({ code: codes.get(c.req.query('email') ?? '') }));
}

// Everything below needs a signed-in (possibly guest) user.
for (const path of ['/me', '/upload', '/invitations']) {
  app.use(path, async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: 'unauthorized' }, 401);
    c.set('session', session);
    await next();
  });
}

const isGuest = (user: Session['user']) =>
  Boolean((user as { isAnonymous?: boolean | null }).isAnonymous);

/** Called by the app on every launch, which is also when an already-signed-in invitee joins. */
app.get('/me', async (c) => {
  const { user } = c.get('session');
  const guest = isGuest(user);
  if (!guest) await settleAccount(user.id, user.email);
  return c.json({ id: user.id, email: guest ? null : user.email, isGuest: guest });
});

app.post('/invitations', async (c) => {
  const { user } = c.get('session');
  // A guest's household lives on one device until they sign in; sharing it first would strand
  // the invitee if that sign-in then switches to another account.
  if (isGuest(user)) return c.json({ error: 'Sign in before inviting anyone.' }, 403);
  const { personId, email } = await c.req.json<{ personId: string; email: string }>();
  try {
    await createInvitation({ userId: user.id, personId, email });
    return c.json({ ok: true });
  } catch (error) {
    if (error instanceof InviteRefused) return c.json({ error: error.message }, 400);
    throw error;
  }
});

app.post('/upload', async (c) => {
  const { ops } = await c.req.json<{ ops: CrudOp[] }>();
  try {
    const rejected = await applyUpload(c.get('session').user.id, ops);
    return c.json({ ok: true, rejected });
  } catch (error) {
    console.error('upload failed', error);
    // 5xx: PowerSync retries later, which is right for a transient database error.
    return c.json({ error: 'upload failed' }, 500);
  }
});

const port = Number(process.env.PORT ?? 3001);
serve({ fetch: app.fetch, port }, () => console.log(`camplist api on :${port}`));
