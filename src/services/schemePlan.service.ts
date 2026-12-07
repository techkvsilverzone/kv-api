import { FLEXIBLE_INTEREST_PERCENT } from '../utils/flexibleInterest';
import { SchemePlanRepository } from '../repositories/schemePlan.repository';
import { ISchemeHamper, ISchemePlan, ISchemeTier, SchemeType } from '../domain/savings';
import { AppError } from '../utils/appError';

const SCHEME_TYPES: SchemeType[] = ['GOLD_11_1', 'SILVER_11_1', 'DIWALI', 'GOLD_INCOME', 'SILVER_DEPOSIT', 'SILVER_SMART', 'GOLD_SMART'];
const METALS = ['GOLD', 'SILVER'];
const REDEMPTION_MODES = ['GOODS_ONLY', 'CASH_ALLOWED'];
const PAYMENT_MODES = ['FIXED', 'FLEXIBLE'];

function parseHamper(input: any): ISchemeHamper | undefined {
  if (input === undefined) return undefined;
  if (input === null) return undefined;
  const silverCoinGrams = input.silverCoinGrams !== undefined ? Number(input.silverCoinGrams) : undefined;
  const giftsValue = input.giftsValue !== undefined ? Number(input.giftsValue) : undefined;
  if (silverCoinGrams !== undefined && (!Number.isFinite(silverCoinGrams) || silverCoinGrams < 0)) {
    throw new AppError('hamper.silverCoinGrams must be a non-negative number', 400);
  }
  if (giftsValue !== undefined && (!Number.isFinite(giftsValue) || giftsValue < 0)) {
    throw new AppError('hamper.giftsValue must be a non-negative number', 400);
  }
  const gifts = Array.isArray(input.gifts)
    ? input.gifts.map((g: unknown) => String(g).trim()).filter(Boolean)
    : [];
  return {
    goldCoinPurity: input.goldCoinPurity ? String(input.goldCoinPurity).trim() : undefined,
    silverCoinGrams,
    giftsValue,
    gifts,
  };
}

/** FLEXIBLE plans carry their month-by-month bonus % (of the amount paid) so clients show the one table. */
const withInterestTable = (plan: ISchemePlan) =>
  plan.paymentMode === 'FLEXIBLE'
    ? { ...plan, monthlyInterestPercent: plan.monthlyInterestPercents?.length ? plan.monthlyInterestPercents : FLEXIBLE_INTEREST_PERCENT }
    : plan;

const nonNegativeOrNull = (value: unknown, field: string): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new AppError(`${field} must be a non-negative number`, 400);
  return n;
};

function parseTiers(input: unknown): ISchemeTier[] {
  if (!Array.isArray(input)) throw new AppError('tiers must be an array', 400);
  return input.map((t: any) => {
    const amount = Number(t?.amount);
    if (!Number.isInteger(amount) || amount < 100) {
      throw new AppError('Each tier amount must be a whole number of at least 100', 400);
    }
    return {
      amount,
      goldValue: nonNegativeOrNull(t.goldValue, 'tiers.goldValue'),
      silverGrams: nonNegativeOrNull(t.silverGrams, 'tiers.silverGrams'),
      imageUrl: t.imageUrl ? String(t.imageUrl).trim() : null,
    };
  });
}

export class SchemePlanService {
  private repository: SchemePlanRepository;

  constructor() {
    this.repository = new SchemePlanRepository();
  }

  /** Public storefront catalog — active plans only. */
  public async getActivePlans() {
    return (await this.repository.findActive()).map(withInterestTable);
  }

  /** Admin catalog — includes inactive/draft plans. */
  public async getAllPlans() {
    return (await this.repository.findAll()).map(withInterestTable);
  }

  public async getByType(type: SchemeType) {
    const plan = await this.repository.findByType(type);
    if (!plan) throw new AppError(`No scheme plan configured for ${type}`, 404);
    return plan;
  }

  private buildFields(data: any, isCreate: boolean): Record<string, unknown> {
    const update: Record<string, unknown> = {};

    if (isCreate || data.type !== undefined) {
      const type = String(data.type);
      if (!SCHEME_TYPES.includes(type as SchemeType)) {
        throw new AppError(`type must be one of ${SCHEME_TYPES.join(', ')}`, 400);
      }
      update.type = type;
    }

    if (isCreate || data.name !== undefined) {
      const name = String(data.name || '').trim();
      if (!name) throw new AppError('name is required', 400);
      update.name = name;
    }

    if (data.description !== undefined) update.description = data.description;
    if (data.isActive !== undefined) update.isActive = Boolean(data.isActive);

    if (data.metal !== undefined) {
      if (data.metal !== null && !METALS.includes(data.metal)) {
        throw new AppError('metal must be GOLD or SILVER', 400);
      }
      update.metal = data.metal ?? undefined;
    }

    if (isCreate || data.durationMonths !== undefined) {
      const durationMonths = Number(data.durationMonths);
      if (!Number.isInteger(durationMonths) || durationMonths < 1) {
        throw new AppError('durationMonths must be a positive whole number', 400);
      }
      update.durationMonths = durationMonths;
    }

    if (data.bonusMonths !== undefined) {
      const bonusMonths = Number(data.bonusMonths);
      if (!Number.isInteger(bonusMonths) || bonusMonths < 0) {
        throw new AppError('bonusMonths must be a non-negative whole number', 400);
      }
      update.bonusMonths = bonusMonths;
    }

    // An empty list is valid: FLEXIBLE plans take any amount per payment, and (2026-12) a FIXED
    // plan with no list lets the customer pick any whole monthly amount >= minPaymentAmount.
    if (data.tiers !== undefined) {
      update.tiers = parseTiers(data.tiers);
    } else if (data.monthlyAmounts !== undefined) {
      if (!Array.isArray(data.monthlyAmounts)) {
        throw new AppError('monthlyAmounts must be an array', 400);
      }
      const amounts = data.monthlyAmounts.map((a: unknown) => Number(a));
      if (amounts.some((a: number) => !Number.isInteger(a) || a < 1000)) {
        throw new AppError('monthlyAmounts must be whole numbers of at least 1000', 400);
      }
      update.monthlyAmounts = amounts;
    }

    if (isCreate || data.paymentMode !== undefined) {
      const paymentMode = String(data.paymentMode || 'FIXED');
      if (!PAYMENT_MODES.includes(paymentMode)) {
        throw new AppError(`paymentMode must be one of ${PAYMENT_MODES.join(', ')}`, 400);
      }
      update.paymentMode = paymentMode;
    }

    if (data.minPaymentAmount !== undefined) {
      if (data.minPaymentAmount === null) {
        update.minPaymentAmount = null;
      } else {
        const minPaymentAmount = Number(data.minPaymentAmount);
        if (!Number.isFinite(minPaymentAmount) || minPaymentAmount <= 0) {
          throw new AppError('minPaymentAmount must be a positive number', 400);
        }
        update.minPaymentAmount = minPaymentAmount;
      }
    }

    if (isCreate || data.passbookPrefix !== undefined) {
      const passbookPrefix = String(data.passbookPrefix || '').trim().toUpperCase();
      if (!/^[A-Z]{2,6}$/.test(passbookPrefix)) {
        throw new AppError('passbookPrefix must be 2-6 letters', 400);
      }
      update.passbookPrefix = passbookPrefix;
    }

    if (data.paymentDueDayOfMonth !== undefined) {
      const day = Number(data.paymentDueDayOfMonth);
      if (!Number.isInteger(day) || day < 1 || day > 28) {
        throw new AppError('paymentDueDayOfMonth must be a whole number between 1 and 28', 400);
      }
      update.paymentDueDayOfMonth = day;
    }

    if (data.earlyExitPenaltyPercent !== undefined) {
      const percent = Number(data.earlyExitPenaltyPercent);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
        throw new AppError('earlyExitPenaltyPercent must be between 0 and 100', 400);
      }
      update.earlyExitPenaltyPercent = percent;
    }

    if (data.maxConsecutiveMissedMonths !== undefined) {
      const months = Number(data.maxConsecutiveMissedMonths);
      if (!Number.isInteger(months) || months < 1) {
        throw new AppError('maxConsecutiveMissedMonths must be a positive whole number', 400);
      }
      update.maxConsecutiveMissedMonths = months;
    }

    if (data.redemptionMode !== undefined) {
      if (!REDEMPTION_MODES.includes(data.redemptionMode)) {
        throw new AppError(`redemptionMode must be one of ${REDEMPTION_MODES.join(', ')}`, 400);
      }
      update.redemptionMode = data.redemptionMode;
    }

    if (data.hamper !== undefined) {
      update.hamper = parseHamper(data.hamper);
    }

    const percents = data.monthlyInterestPercents ?? data.monthlyInterestPercent;
    if (percents !== undefined) {
      if (percents === null) {
        update.monthlyInterestPercents = null;
      } else {
        if (!Array.isArray(percents) || percents.length === 0) {
          throw new AppError('monthlyInterestPercent must be a non-empty array of percentages', 400);
        }
        const values = percents.map((p: unknown) => Number(p));
        if (values.some((p: number) => !Number.isFinite(p) || p < 0 || p > 100)) {
          throw new AppError('Each monthly bonus % must be between 0 and 100', 400);
        }
        update.monthlyInterestPercents = values;
      }
    }

    if (data.sortOrder !== undefined) update.sortOrder = Number(data.sortOrder);

    return update;
  }

  public async createPlan(data: any) {
    const fields = this.buildFields(data, true);
    const existing = await this.repository.findByType(fields.type as SchemeType);
    if (existing) throw new AppError(`A plan for ${fields.type} already exists — edit it instead`, 400);
    return this.repository.create(fields);
  }

  public async updatePlan(id: string, data: any) {
    const fields = this.buildFields(data, false);
    if (Object.keys(fields).length === 0) throw new AppError('No valid fields provided to update', 400);
    const updated = await this.repository.update(id, fields);
    if (!updated) throw new AppError('Scheme plan not found', 404);
    return updated;
  }

  public async deletePlan(id: string) {
    const deleted = await this.repository.delete(id);
    if (!deleted) throw new AppError('Scheme plan not found', 404);
  }
}
