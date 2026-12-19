/**
 * Better Auth for Camplist.
 *
 * - anonymous: a guest account on first launch, so data syncs before anyone signs in
 *   (the promise InstantDB's signInAsGuest made).
 * - emailOTP: signing in is a six-digit code by email, as it was on Instant.
 * - bearer: the app keeps the session token itself; React Native has no cookie jar.
 * - jwt: short-lived JWTs for the PowerSync service, verified against /api/auth/jwks.
 */
import { betterAuth } from 'better-auth';
import { anonymous, bearer, emailOTP, jwt } from 'better-auth/plugins';
import { db } from './db.ts';
import * as schema from './schema.ts';
import { carryOverGuest } from './link.ts';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';

export const API_URL = process.env.API_URL ?? 'https://cl-api-powersync.argo.gibsonops.com';
export const SYNC_URL = process.env.SYNC_URL ?? 'https://cl-sync-powersync.argo.gibsonops.com';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM ?? 'Camplist <hello@mail.getcamplist.com>';

if (IS_PRODUCTION && (!process.env.BETTER_AUTH_SECRET || !RESEND_API_KEY)) {
  throw new Error('BETTER_AUTH_SECRET and RESEND_API_KEY are required in production.');
}

/**
 * The last code sent to each address, kept ONLY when there is no email provider (local dev).
 * The integration test reads it through `GET /dev/last-code`, which exists only in that mode.
 */
export const devCodes = RESEND_API_KEY ? undefined : new Map<string, string>();

/**
 * Sends a plain-text email through Resend.
 *
 * @returns false when no email provider is configured (local dev), so the caller can log instead
 */
export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  if (!RESEND_API_KEY) return false;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject, text }),
  });
  if (!res.ok) throw new Error(`Resend refused the email (${res.status}): ${await res.text()}`);
  return true;
}

/** Sends the sign-in code, or logs it when no email provider is configured (local dev). */
async function sendCode(email: string, otp: string) {
  const sent = await sendEmail(
    email,
    `${otp} is your Camplist code`,
    `Your Camplist sign-in code is ${otp}.\n\nIt expires in 5 minutes. If you didn't ask for it, you can ignore this email.`,
  );
  if (!sent) {
    devCodes?.set(email, otp);
    console.log(`[dev] sign-in code for ${email}: ${otp}`);
  }
}

export const auth = betterAuth({
  baseURL: API_URL,
  // Browsers that may sign in directly (the web build's guest sign-in). Better Auth refuses a
  // browser request from any other origin. Comma-separated; dev defaults to the local web build.
  trustedOrigins: (
    process.env.WEB_ORIGINS ?? 'https://cl-metro-powersync.argo.gibsonops.com'
  ).split(','),
  // Dev-only fallback; production refuses to start without a real secret (above).
  secret: process.env.BETTER_AUTH_SECRET ?? 'camplist-dev-secret-not-for-production',
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  telemetry: { enabled: false },
  plugins: [
    anonymous({
      // Signing in from a guest session: decide whether the guest's data comes along.
      onLinkAccount: ({ anonymousUser, newUser }) =>
        carryOverGuest(anonymousUser.user.id, newUser.user.id),
    }),
    emailOTP({
      sendVerificationOTP: ({ email, otp }) => sendCode(email, otp),
      expiresIn: 300,
    }),
    bearer(),
    jwt({
      jwt: {
        issuer: API_URL,
        // PowerSync accepts only tokens whose audience is in its client_auth.audience list.
        audience: SYNC_URL,
        // PowerSync refuses JWTs older than 60 minutes; the client fetches a fresh one on reconnect.
        expirationTime: '15m',
      },
    }),
  ],
});
