import { MetalRateService } from '../services/metalrate.service';
import { MetalRateRepository } from '../repositories/metalrate.repository';
import { notificationService } from '../services/notification.service';
import { istDayKey, istMidnightUtc } from '../utils/time';

jest.mock('../utils/whatsapp', () => ({ notifyAdmin: jest.fn() }));

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('"rates updated" customer notification', () => {
  afterEach(() => jest.restoreAllMocks());

  const today = istDayKey();
  const row = (metal: 'SILVER' | 'GOLD', ratePerGram: number, createdAt: Date, updatedAt: Date) =>
    ({ _id: '1', date: istMidnightUtc(today), metal, karat: metal === 'GOLD' ? 22 : null, ratePerGram, ratePerKg: ratePerGram * 1000, createdAt, updatedAt }) as never;

  it('notifies every customer on the first save of today\'s rate and returns updatedAt', async () => {
    const at = new Date('2026-12-07T04:35:00Z');
    jest.spyOn(MetalRateRepository.prototype, 'upsertRate').mockResolvedValue(row('SILVER', 98, at, at));
    jest.spyOn(MetalRateRepository.prototype, 'findToday').mockResolvedValue([row('SILVER', 98, at, at), row('GOLD', 7150, at, at)] as never);
    const notify = jest.spyOn(notificationService, 'notifyAllCustomers').mockResolvedValue(undefined);

    const saved = await new MetalRateService().upsertRate({ date: today, metal: 'SILVER', karat: null, ratePerGram: 98 });
    await flush();

    expect(saved.updatedAt).toBe('2026-12-07T04:35:00.000Z');
    expect(notify).toHaveBeenCalledWith({
      kind: 'rates_updated',
      title: "Today's rates are updated",
      body: "Today's rates are updated — Silver ₹98/g, Gold 22K ₹7,150/g. Prices across the shop now reflect today's rate.",
      route: '/',
    });
  });

  it('stays silent for a correction later the same day, and for a back-filled past day', async () => {
    const created = new Date('2026-12-07T04:35:00Z');
    const upsert = jest.spyOn(MetalRateRepository.prototype, 'upsertRate')
      .mockResolvedValueOnce(row('SILVER', 99, created, new Date('2026-12-07T06:00:00Z')));
    const notify = jest.spyOn(notificationService, 'notifyAllCustomers').mockResolvedValue(undefined);

    await new MetalRateService().upsertRate({ date: today, metal: 'SILVER', karat: null, ratePerGram: 99 });
    upsert.mockResolvedValueOnce(row('SILVER', 99, created, created));
    await new MetalRateService().upsertRate({ date: '2026-11-10', metal: 'SILVER', karat: null, ratePerGram: 99 });
    await flush();

    expect(notify).not.toHaveBeenCalled();
  });

  it('reports updatedAt as null rather than the 1970 placeholder', async () => {
    jest.spyOn(MetalRateRepository.prototype, 'findToday').mockResolvedValue([row('GOLD', 7150, new Date(0), new Date(0))] as never);
    const [rate] = await new MetalRateService().getTodayRates('GOLD');
    expect(rate.updatedAt).toBeNull();
  });
});
