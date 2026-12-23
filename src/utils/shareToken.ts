import crypto from 'crypto';
import { config } from '../config';

/**
 * Signed links for bills sent on WhatsApp/email, so the customer can open their invoice or
 * passbook without signing in (the WhatsApp browser usually has no session). The link carries
 * `<key>_<token>`; the token is an HMAC of the key, so it can't be guessed for another bill.
 */
export type ShareKind = 'order' | 'passbook';

export function shareToken(kind: ShareKind, key: string): string {
  return crypto.createHmac('sha256', config.jwtSecret).update(`${kind}:${key}`).digest('hex').slice(0, 20);
}

/** The link suffix: `123_ab12…` for order 123. */
export function shareParam(kind: ShareKind, key: string): string {
  return `${key}_${shareToken(kind, key)}`;
}

export function verifyShareToken(kind: ShareKind, key: string, token: unknown): boolean {
  const expected = Buffer.from(shareToken(kind, key));
  const given = Buffer.from(String(token ?? ''));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
