export const SAVINGS_PAYMENT_METHODS = ['ONLINE', 'CASH', 'UPI', 'CARD', 'BANK'] as const;
export type SavingsPaymentMethod = (typeof SAVINGS_PAYMENT_METHODS)[number];

/**
 * Savings domain models.
 *
 * The aggregate is stored relationally — `savings_accounts` plus
 * `savings_payments`, `savings_cancellations` and `savings_maturity_benefits`
 * — never as a serialised blob (spec §23). It is reassembled here into the
 * exact nested shape the savings service and passbook views already consume,
 * so none of the scheme rules had to be touched.
 */

export type SchemeType = 'GOLD_11_1' | 'SILVER_11_1' | 'DIWALI' | 'GOLD_INCOME' | 'SILVER_DEPOSIT' | 'SILVER_SMART' | 'GOLD_SMART';
/**
 * FIXED = pick one of `monthlyAmounts` at enrollment, pay exactly that once per calendar month
 * (the original 3 self-service schemes). FLEXIBLE = "KV Smart Purchase Plan" (item 4, 2026-08-30
 * business requirement) — pay ANY amount >= `minPaymentAmount`, any number of times, any time
 * within the plan's `durationMonths` window from enrollment. No bonus month.
 */
export type SchemePaymentMode = 'FIXED' | 'FLEXIBLE';
export type SchemeMetal = 'GOLD' | 'SILVER';

export interface ISavingsPayment {
  /** `savings_payments.id` — shown to customers as the receipt number. Absent on rows not yet saved. */
  id?: string;
  month: number;
  /** Cash actually collected this row. 0 on the auto-credited bonus/devident row. */
  amount: number;
  paidAt: Date;
  /** ₹/gram used to convert `amount` into the scheme's metal — 0 on the bonus row (no real collection). */
  materialRate: number;
  /** `amount / materialRate`, rounded to 3dp — 0 on the bonus row. */
  materialWeight: number;
  /** Dividend/bonus ₹ credited on this row, if any. 0 on ordinary collection rows. */
  devidentAmount: number;
  /** ₹/gram used to convert `devidentAmount` into the scheme's metal. 0 when there's no devident. */
  devidentMaterialRate: number;
  /** `devidentAmount / devidentMaterialRate`, rounded to 3dp. 0 when there's no devident. */
  devidentMaterialWeight: number;
  /** How this installment was collected: ONLINE = Razorpay; the rest were taken at the shop. */
  method: SavingsPaymentMethod;
  /** UPI / card / bank reference noted by staff for a shop collection. */
  reference?: string | null;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  /** Admin/staff user who entered a CASH row. Unset for ONLINE rows and the auto-credited bonus row. */
  recordedBy?: string | null;
  /** Admin ledger audit (owner 2026-12-31): who entered / last edited the row, and when. Never sent to customers. */
  recordedByName?: string | null;
  recordedAt?: Date | null;
  updatedBy?: string | null;
  updatedByName?: string | null;
  updatedAt?: Date | null;
  /**
   * IST 'YYYY-MM' this collection was actually MADE in — enforces "one
   * installment per calendar month" (card rule 3). Unset on the bonus row.
   */
  dueMonthKey?: string | null;
}

export interface IMaturityBenefits {
  /** Deepavali tiers (2026-12): the gold ₹ value promised at enrolment. Unset on older schemes,
   * whose gold is the remainder after silver and gifts. */
  fixedGoldValue?: number | null;
  goldCoinValue?: number | null;
  goldGrams?: number | null;
  goldRatePerGram?: number | null;
  silverGrams?: number | null;
  silverValue?: number | null;
  silverRatePerGram?: number | null;
  giftsValue?: number | null;
  gifts?: string[];
  computedAt?: Date | null;
}

/**
 * Card rule 6: stopping before completing the scheme forfeits a % of what was
 * paid (plus the value of any gifts already handed over), and the remainder is
 * redeemable as goods only — never cash. Set once, when the scheme is cancelled.
 */
export interface ICancellation {
  cancelledAt: Date;
  amountPaidAtCancellation: number;
  penaltyPercent: number;
  penaltyAmount: number;
  giftsValueDeducted: number;
  netRedeemable: number;
  note?: string | null;
  cancelledBy: string;
}

/** Present when the query joined the owner, standing in for the old `populate`. */
export interface ISavingsUserRef {
  _id: string;
  name: string;
  email?: string;
  phone?: string | null;
}

export interface ISavings {
  _id: string;
  userId: string | ISavingsUserRef;
  /** Unset until the scheme's first payment lands — see SavingsRepository.recordPayment. */
  passbookNumber?: string | null;
  schemeType: SchemeType;
  planId?: string | null;
  /** Which metal installments accumulate as. Unset for DIWALI (fixed hamper, not gram-based). */
  metal?: SchemeMetal | null;
  planName: string;
  /** Whose scheme this is (one mobile can hold schemes for several family members). */
  holderName?: string | null;
  monthlyAmount: number;
  duration: number;
  bonusAmount: number;
  totalPaid: number;
  status: 'Active' | 'Completed' | 'Cancelled' | 'Dropped';
  payments: ISavingsPayment[];
  maturityBenefits?: IMaturityBenefits | null;
  cancellation?: ICancellation | null;
  startDate: Date;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface ISchemeHamper {
  goldCoinPurity?: string | null;
  silverCoinGrams?: number | null;
  giftsValue?: number | null;
  gifts?: string[];
}

/** One selectable denomination. Deepavali tiers also carry their fixed payout and poster. */
export interface ISchemeTier {
  amount: number;
  goldValue?: number | null;
  silverGrams?: number | null;
  imageUrl?: string | null;
}

export interface ISchemePlan {
  _id: string;
  type: SchemeType;
  name: string;
  description?: string | null;
  isActive: boolean;
  metal?: SchemeMetal | null;
  durationMonths: number;
  bonusMonths: number;
  paymentMode: SchemePaymentMode;
  /** FIXED plans only — selectable fixed monthly amounts, stored in `scheme_plan_monthly_amounts`. */
  monthlyAmounts: number[];
  /** The same denominations with their tier details (Deepavali). */
  tiers: ISchemeTier[];
  /** FLEXIBLE plans: bonus % of each payment's amount by scheme month (null = default table). */
  monthlyInterestPercents?: number[] | null;
  /** FLEXIBLE plans: the floor for each self-chosen payment (item 4). FIXED plans with no
   * `monthlyAmounts`: the floor for the customer's own whole-rupee monthly amount (2026-12). */
  minPaymentAmount?: number | null;
  passbookPrefix: string;
  paymentDueDayOfMonth: number;
  earlyExitPenaltyPercent: number;
  maxConsecutiveMissedMonths?: number | null;
  redemptionMode: 'GOODS_ONLY' | 'CASH_ALLOWED';
  hamper?: ISchemeHamper | null;
  sortOrder: number;
  createdAt: Date | null;
  updatedAt: Date | null;
}
