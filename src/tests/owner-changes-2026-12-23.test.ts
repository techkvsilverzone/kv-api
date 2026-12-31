import { resolveBuyerTaxId } from '../utils/buyerTaxId';
import { shareParam, verifyShareToken } from '../utils/shareToken';
import { WalletRepository } from '../repositories/wallet.repository';
import { UserRepository } from '../repositories/user.repository';
import { PurchaseRepository } from '../repositories/purchase.repository';
import { ProductRepository } from '../repositories/product.repository';
import { WalletService } from '../services/wallet.service';
import { PurchaseService } from '../services/purchase.service';
import { notificationService } from '../services/notification.service';

describe('buyer PAN / GSTIN above ₹50,000', () => {
  it('is optional up to ₹50,000 and required above it', () => {
    expect(resolveBuyerTaxId(undefined, 50000)).toBeNull();
    expect(() => resolveBuyerTaxId(undefined, 50000.01)).toThrow('PAN (individual) or GSTIN (company)');
  });

  it('normalises an individual PAN and rejects a bad one', () => {
    expect(resolveBuyerTaxId({ type: 'individual', pan: ' abcde 1234f ' }, 60000)).toEqual({
      type: 'INDIVIDUAL', pan: 'ABCDE1234F', gstin: null, company: null,
    });
    expect(() => resolveBuyerTaxId({ type: 'INDIVIDUAL', pan: 'ABCD1234F' }, 60000)).toThrow('valid 10-character PAN');
  });

  it('needs a valid GSTIN and the company name for a company', () => {
    expect(resolveBuyerTaxId({ type: 'COMPANY', gstin: '33abcde1234f1z5', company: 'KV Traders' }, 60000)).toEqual({
      type: 'COMPANY', gstin: '33ABCDE1234F1Z5', company: 'KV Traders', pan: 'ABCDE1234F',
    });
    expect(() => resolveBuyerTaxId({ type: 'COMPANY', gstin: '33ABCDE1234F1Z', company: 'X' }, 60000)).toThrow('GSTIN');
    expect(() => resolveBuyerTaxId({ type: 'COMPANY', gstin: '33ABCDE1234F1Z5' }, 60000)).toThrow('company name');
  });
});

describe('signed bill links', () => {
  it('verifies its own token and nothing else', () => {
    const param = shareParam('order', '123');
    const [key, token] = param.split('_');
    expect(key).toBe('123');
    expect(verifyShareToken('order', '123', token)).toBe(true);
    expect(verifyShareToken('order', '124', token)).toBe(false);
    expect(verifyShareToken('passbook', '123', token)).toBe(false);
    expect(verifyShareToken('order', '123', 'x')).toBe(false);
  });
});

describe('WalletService rewards', () => {
  const on = { referralEnabled: true, referralAmount: 100, joiningBonusEnabled: true, joiningBonusAmount: 100, birthdayAmount: 0, anniversaryAmount: 0 };
  let credit: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(notificationService, 'notifyUser').mockResolvedValue();
    credit = jest.spyOn(WalletRepository.prototype, 'credit').mockResolvedValue(true);
  });
  afterEach(() => jest.restoreAllMocks());

  it('gives the joining bonus once per mobile, only while it is switched on', async () => {
    const config = jest.spyOn(WalletRepository.prototype, 'getRewardConfig').mockResolvedValue(on);
    const seen = jest.spyOn(WalletRepository.prototype, 'phoneHadJoiningBonus').mockResolvedValue(false);
    const service = new WalletService();

    expect(await service.grantJoiningBonus({ _id: '5', phone: '9876543210' })).toBe(100);
    expect(credit).toHaveBeenCalledWith(expect.objectContaining({ userId: '5', amount: 100, kind: 'JOINING_BONUS' }));

    seen.mockResolvedValue(true);
    expect(await service.grantJoiningBonus({ _id: '6', phone: '9876543210' })).toBe(0);

    config.mockResolvedValue({ ...on, joiningBonusEnabled: false });
    seen.mockResolvedValue(false);
    expect(await service.grantJoiningBonus({ _id: '7', phone: '9000000000' })).toBe(0);
    expect(credit).toHaveBeenCalledTimes(1);
  });

  it('credits the referrer (not the friend) when the referred friend pays', async () => {
    jest.spyOn(WalletRepository.prototype, 'getRewardConfig').mockResolvedValue(on);
    jest.spyOn(UserRepository.prototype, 'findById').mockResolvedValue({
      _id: '20', name: 'Friend', phone: '9000000001', referredByPhone: '9000000002',
    } as never);
    jest.spyOn(UserRepository.prototype, 'findByPhone').mockResolvedValue({ _id: '10', isActive: true } as never);

    await new WalletService().rewardReferrer('20');

    expect(credit).toHaveBeenCalledWith(expect.objectContaining({ userId: '10', amount: 100, kind: 'REFERRAL', relatedUserId: '20' }));
  });

  it('gives no referral reward while it is off, or without a referrer', async () => {
    const config = jest.spyOn(WalletRepository.prototype, 'getRewardConfig').mockResolvedValue({ ...on, referralEnabled: false });
    const findById = jest.spyOn(UserRepository.prototype, 'findById').mockResolvedValue({ _id: '20', referredByPhone: null } as never);

    await new WalletService().rewardReferrer('20');
    config.mockResolvedValue(on);
    await new WalletService().rewardReferrer('20');

    expect(findById).toHaveBeenCalledTimes(1);
    expect(credit).not.toHaveBeenCalled();
  });

  it('refuses an adjustment that would take the balance below zero', async () => {
    jest.spyOn(WalletRepository.prototype, 'getBalance').mockResolvedValue(50);
    await expect(new WalletService().adjust('5', -60, 'correction', '1')).rejects.toThrow('only ₹50');
    await expect(new WalletService().adjust('5', 10, ' ', '1')).rejects.toThrow('note');
  });
});

describe('PurchaseService.validate', () => {
  beforeEach(() => {
    jest.spyOn(PurchaseRepository.prototype, 'existsForSupplier').mockResolvedValue(false);
    jest.spyOn(ProductRepository.prototype, 'findById').mockResolvedValue({ _id: '3', name: 'Silver anklet' } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  const bill = {
    supplier: { name: '  Sri  Balaji Silvers ', gstin: '33abcde1234f1z5' },
    billNumber: 'SB/221',
    billDate: '2026-12-20',
    items: [
      { productId: '3', quantity: 10, weight: 250.5, ratePerGram: 95, amount: 23797.5, gstPercent: 3 },
      { description: 'Packing boxes', quantity: 50, amount: 500, gstPercent: 18 },
    ],
  };

  it('computes GST and totals and names product lines', async () => {
    const v = await new PurchaseService().validate(bill, '1');
    expect(v.supplier).toEqual({ name: 'Sri Balaji Silvers', gstin: '33ABCDE1234F1Z5', phone: null, address: null });
    expect(v.items[0]).toMatchObject({ description: 'Silver anklet', gstAmount: 713.93 });
    expect(v.items[1]).toMatchObject({ productId: null, gstAmount: 90 });
    expect(v).toMatchObject({ subtotal: 24297.5, taxAmount: 803.93, total: 25101.43, paymentStatus: 'UNPAID', addStock: true });
  });

  it('rejects a repeated bill number, a future date and empty lines', async () => {
    const service = new PurchaseService();
    await expect(service.validate({ ...bill, billDate: '2999-01-01' }, '1')).rejects.toThrow('future');
    await expect(service.validate({ ...bill, items: [] }, '1')).rejects.toThrow('at least one item');
    await expect(service.validate({ ...bill, items: [{ quantity: 0, amount: 1, description: 'x' }] }, '1')).rejects.toThrow('quantity');
    jest.spyOn(PurchaseRepository.prototype, 'existsForSupplier').mockResolvedValue(true);
    await expect(service.validate(bill, '1')).rejects.toThrow('already recorded');
  });
});
