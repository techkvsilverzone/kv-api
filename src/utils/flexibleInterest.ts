import { istDayKey } from './time';

/**
 * KV Smart (FLEXIBLE) monthly bonus, owner's table (2026-11-17): a payment made in scheme month N
 * earns this % of the AMOUNT PAID as a rupee bonus (2026-12-07: money, not extra grams), paid out
 * only when the scheme completes (forfeited on early exit). Month 1 = the month starting on the
 * enrolment date. Admins can override it per plan (`scheme_plans.monthly_interest_percents`).
 */
export const FLEXIBLE_INTEREST_PERCENT = [7, 7, 6, 6, 5, 4, 4, 3, 3, 2, 1];

/** 1-based scheme month of `paidAt` counted from `startDate` (IST calendar days), clamped to `months`. */
export const schemeMonthOf = (startDate: Date, paidAt: Date, months = FLEXIBLE_INTEREST_PERCENT.length): number => {
  const [sy, sm, sd] = istDayKey(startDate).split('-').map(Number);
  const [py, pm, pd] = istDayKey(paidAt).split('-').map(Number);
  const elapsed = (py - sy) * 12 + (pm - sm) - (pd < sd ? 1 : 0);
  return Math.min(Math.max(elapsed + 1, 1), Math.max(months, 1));
};

export const flexibleInterestPercent = (
  startDate: Date,
  paidAt: Date,
  table: number[] | null | undefined = FLEXIBLE_INTEREST_PERCENT,
): number => {
  const percents = table && table.length > 0 ? table : FLEXIBLE_INTEREST_PERCENT;
  return percents[schemeMonthOf(startDate, paidAt, percents.length) - 1] ?? 0;
};
