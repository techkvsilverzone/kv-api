import type { IBuyerTaxId } from '../domain/order';
import { AppError } from './appError';

/** Owner rule (2026-12-23): a bill above this total needs the buyer's PAN or GSTIN. */
export const BUYER_ID_THRESHOLD = 50000;

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

/**
 * Validates the buyer details sent with a checkout or in-store sale. Above the threshold an
 * individual must give a PAN and a company a GSTIN (plus its name); below it any valid details
 * sent are kept and invalid ones rejected. Returns null when nothing was sent and none is needed.
 */
export function resolveBuyerTaxId(input: unknown, grandTotal: number): IBuyerTaxId | null {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const required = grandTotal > BUYER_ID_THRESHOLD;
  const type = String(raw.type ?? '').toUpperCase();
  const pan = clean(raw.pan);
  const gstin = clean(raw.gstin);
  const company = String(raw.company ?? '').trim().slice(0, 200);

  if (!type && !pan && !gstin) {
    if (required) {
      throw new AppError(
        `Bills above ₹${BUYER_ID_THRESHOLD.toLocaleString('en-IN')} need a PAN (individual) or GSTIN (company)`,
        400,
      );
    }
    return null;
  }

  if (type === 'COMPANY') {
    if (!GSTIN.test(gstin)) throw new AppError('Enter a valid 15-character GSTIN, e.g. 33ABCDE1234F1Z5', 400);
    if (required && !company) throw new AppError('Enter the company name for the GST bill', 400);
    return { type: 'COMPANY', gstin, company: company || null, pan: gstin.slice(2, 12) };
  }
  if (!PAN.test(pan)) throw new AppError('Enter a valid 10-character PAN, e.g. ABCDE1234F', 400);
  return { type: 'INDIVIDUAL', pan, gstin: null, company: null };
}
