import { MetalRateService } from './metalrate.service';
import { istDayKey } from '../utils/time';

// 22K gold hallmark. Mirrors how the silver service pins purity to '999';
// the MetalRate collection stores karat (22), not the purity string.
const DEFAULT_GOLD_PURITY = '916';
const GOLD_KARAT = 22;

export interface LegacyGoldRateResponse {
  id: string;
  // Both keys are emitted so the frontend works whether it reads `date`
  // (per the #25 spec) or `rateDate` (matching the silver service shape).
  date: string;
  rateDate: string;
  purity: string;
  ratePerGram: number;
  ratePerKg: number;
  createdAt: string;
  /** When the row was last saved (ISO), null if unknown. */
  updatedAt: string | null;
  updatedBy?: string;
}

export class GoldRateService {
  private readonly metalRateService: MetalRateService;

  constructor() {
    this.metalRateService = new MetalRateService();
  }

  public async getTodayRates() {
    const rates = await this.metalRateService.getTodayRates('GOLD');
    return rates.map((rate) => this.toLegacyGoldRate(rate));
  }

  public async getHistory(days: number) {
    const rates = await this.metalRateService.getHistory(days, 'GOLD');
    return rates.map((rate) => this.toLegacyGoldRate(rate));
  }

  public async getAllRates() {
    const rates = await this.metalRateService.getAllRates('GOLD');
    return rates.map((rate) => this.toLegacyGoldRate(rate));
  }

  /** `date` (YYYY-MM-DD) back-fills a past day; omitted = today. */
  public async upsertRate(ratePerGram: number, _purity: string, updatedBy?: string, date?: string) {
    // IST calendar day, not UTC — see silverrate.service.ts for why this matters.
    const today = istDayKey();
    const rate = await this.metalRateService.upsertRate(
      {
        date: date || today,
        metal: 'GOLD',
        karat: GOLD_KARAT,
        ratePerGram,
      },
      updatedBy,
    );

    return this.toLegacyGoldRate(rate);
  }

  private toLegacyGoldRate(rate: {
    id: string;
    date: string;
    ratePerGram: number;
    ratePerKg: number;
    createdAt: string;
    updatedAt: string | null;
    updatedBy?: string;
  }): LegacyGoldRateResponse {
    return {
      id: rate.id,
      date: rate.date,
      rateDate: rate.date,
      purity: DEFAULT_GOLD_PURITY,
      ratePerGram: rate.ratePerGram,
      ratePerKg: rate.ratePerKg,
      createdAt: rate.createdAt,
      updatedAt: rate.updatedAt,
      ...(rate.updatedBy ? { updatedBy: rate.updatedBy } : {}),
    };
  }
}
