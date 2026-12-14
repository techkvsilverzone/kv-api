import { AppError } from '../utils/appError';
import { notifyAdmin } from '../utils/whatsapp';
import { IMetalRate, MetalType } from '../domain/rates';
import { MetalRateRepository } from '../repositories/metalrate.repository';
import { istDayKey, istMidnightUtc } from '../utils/time';
import { notifyRatesUpdated } from './customerNotifications';
import Logger from '../utils/logger';

/** ISO time, or null for a missing value or the 1970 placeholder the mapper uses for NULL. */
const isoOrNull = (d: Date | null | undefined): string | null =>
  d instanceof Date && d.getTime() > 0 ? d.toISOString() : null;

export interface MetalRateResponse {
  id: string;
  date: string;
  metal: MetalType;
  karat: number | null;
  ratePerGram: number;
  ratePerKg: number;
  createdAt: string;
  /** When the row was last saved: the apps show "Prices updated today at 10:05". */
  updatedAt: string | null;
  updatedBy?: string;
}

export interface MetalRateUpsertInput {
  date: string;
  metal: MetalType;
  karat: number | null;
  ratePerGram: number;
}

export class MetalRateService {
  private readonly metalRateRepository: MetalRateRepository;

  constructor() {
    this.metalRateRepository = new MetalRateRepository();
  }

  public async getTodayRates(metal?: MetalType): Promise<MetalRateResponse[]> {
    const rates = await this.metalRateRepository.findToday(metal);
    return rates.map((rate) => this.toResponse(rate));
  }

  public async getHistory(days: number, metal?: MetalType): Promise<MetalRateResponse[]> {
    const sanitizedDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 30;
    const rates = await this.metalRateRepository.findHistory(sanitizedDays, metal);
    return rates.map((rate) => this.toResponse(rate));
  }

  /** Admin rate log: one entry per save, with the time it was saved. */
  public async getChanges(days: number): Promise<Array<MetalRateResponse & { changedAt: string }>> {
    const sanitizedDays = Math.min(Math.max(Math.floor(days) || 30, 1), 366);
    const changes = await this.metalRateRepository.findChanges(sanitizedDays);
    return changes.map((c) => ({ ...this.toResponse(c), changedAt: c.changedAt.toISOString() }));
  }

  public async getAllRates(metal?: MetalType): Promise<MetalRateResponse[]> {
    const rates = await this.metalRateRepository.findAll(metal);
    return rates.map((rate) => this.toResponse(rate));
  }

  public async upsertRate(payload: MetalRateUpsertInput, updatedBy?: string): Promise<MetalRateResponse> {
    const normalized = this.normalizeUpsertInput(payload);

    const rate = await this.metalRateRepository.upsertRate({
      date: normalized.date,
      metal: normalized.metal,
      karat: normalized.karat,
      ratePerGram: normalized.ratePerGram,
      updatedBy,
    });

    notifyAdmin(
      `${normalized.metal === 'GOLD' ? 'Gold 22K' : 'Silver'} rate set to ₹${normalized.ratePerGram}/g for ${istDayKey(normalized.date)}${updatedBy ? ` by ${updatedBy}` : ''}`,
      'admin_rate_updated',
    );
    // created_at = updated_at only on the INSERT, i.e. the first save of this day's rate.
    const firstSave = isoOrNull(rate.updatedAt) !== null && rate.createdAt.getTime() === rate.updatedAt.getTime();
    if (firstSave && istDayKey(normalized.date) === istDayKey()) void this.announceTodaysRates();
    return this.toResponse(rate);
  }

  /** Customer in-app notification with today's rates. Never blocks or fails the rate save. */
  private async announceTodaysRates(): Promise<void> {
    try {
      const today = await this.metalRateRepository.findToday();
      const rateOf = (metal: MetalType) => today.find((r) => r.metal === metal)?.ratePerGram ?? null;
      await notifyRatesUpdated({ silver: rateOf('SILVER'), gold: rateOf('GOLD') });
    } catch (error) {
      Logger.error(`[rates] customer rates notification failed: ${String(error)}`);
    }
  }

  private normalizeUpsertInput(payload: MetalRateUpsertInput): {
    date: Date;
    metal: MetalType;
    karat: number | null;
    ratePerGram: number;
  } {
    // Pin to IST midnight for the given calendar day, NOT UTC or server-local
    // midnight — the rate-freshness guard compares by IST day, so the anchor
    // used to store a rate must agree with it or "today's" rate silently
    // lands under yesterday's key during the UTC/IST offset window.
    const dayKey = String(payload.date || '').slice(0, 10);
    const parsedDate = dayKey ? istMidnightUtc(dayKey) : new Date(NaN);
    if (!payload.date || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || Number.isNaN(parsedDate.getTime())) {
      throw new AppError('date must be a valid ISO date (YYYY-MM-DD)', 400);
    }
    // Past days can be back-filled; a future day's rate isn't known yet.
    if (dayKey > istDayKey()) {
      throw new AppError('date cannot be in the future', 400);
    }

    if (payload.metal !== 'SILVER' && payload.metal !== 'GOLD') {
      throw new AppError('metal must be SILVER or GOLD', 400);
    }

    const karat = payload.karat === undefined ? null : payload.karat;
    if (payload.metal === 'SILVER' && karat !== null) {
      throw new AppError('karat must be null for SILVER', 400);
    }
    if (payload.metal === 'GOLD' && karat !== 22) {
      throw new AppError('karat must be 22 for GOLD', 400);
    }

    const ratePerGram = Number(payload.ratePerGram);
    if (!Number.isFinite(ratePerGram) || ratePerGram <= 0) {
      throw new AppError('ratePerGram must be a positive number', 400);
    }

    return {
      date: parsedDate,
      metal: payload.metal,
      karat,
      ratePerGram,
    };
  }

  private toResponse(rate: IMetalRate): MetalRateResponse {
    return {
      id: rate._id.toString(),
      // rate.date is stored as IST-midnight-in-UTC (istMidnightUtc), which for any
      // IST calendar day falls on the PREVIOUS UTC calendar day (IST is UTC+5:30) —
      // a naive .toISOString().slice(0,10) would therefore always report the date
      // as one day earlier than the IST day the record actually represents. Derive
      // the IST day directly instead, so the freshness checks that read this field
      // (isSameLocalDay client-side, isSameIstDay server-side) agree with storage.
      date: istDayKey(rate.date),
      metal: rate.metal,
      karat: rate.karat,
      ratePerGram: rate.ratePerGram,
      ratePerKg: rate.ratePerKg,
      createdAt: rate.createdAt.toISOString(),
      updatedAt: isoOrNull(rate.updatedAt),
      ...(rate.updatedBy ? { updatedBy: rate.updatedBy } : {}),
    };
  }
}
