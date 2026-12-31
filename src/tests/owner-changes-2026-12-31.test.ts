import { SavingsService } from '../services/savings.service';
import { SavingsRepository } from '../repositories/savings.repository';
import { UserService } from '../services/user.service';
import { UserRepository } from '../repositories/user.repository';
import { WalletService } from '../services/wallet.service';
import { WalletRepository } from '../repositories/wallet.repository';
import { OtpService } from '../services/otp.service';
import { OtpCodeRepository } from '../repositories/otpCode.repository';
import { notificationService } from '../services/notification.service';
import * as whatsapp from '../utils/whatsapp';

afterEach(() => jest.restoreAllMocks());

describe('backdated shop payments (owner 2026-12-31)', () => {
  const svc = new SavingsService() as any;
  beforeEach(() => {
    jest.spyOn(SavingsRepository.prototype, 'findById').mockResolvedValue({ startDate: new Date('2026-09-01T00:00:00Z') } as never);
  });

  it('turns a past day into noon IST that day; today means now', async () => {
    const d = await svc.backdatedPaidAt('1', '2026-10-15');
    expect(d.toISOString()).toBe('2026-10-15T06:30:00.000Z');
    expect(await svc.backdatedPaidAt('1', undefined)).toBeUndefined();
  });

  it('refuses a future date and a date before the scheme started', async () => {
    await expect(svc.backdatedPaidAt('1', '2999-01-01')).rejects.toThrow(/future/);
    await expect(svc.backdatedPaidAt('1', '2026-08-01')).rejects.toThrow(/before the scheme started/);
  });

  it('keeps who entered a row out of what the customer sees', () => {
    const out = svc.forCustomer({ payments: [{ amount: 500, recordedBy: '3', recordedByName: 'Staff', recordedAt: new Date(), updatedByName: 'Owner' }] });
    expect(out.payments[0]).toEqual({ amount: 500 });
  });
});

describe('wallet change needs the owners\' code (owner 2026-12-31)', () => {
  beforeEach(() => {
    jest.spyOn(WalletRepository.prototype, 'getBalance').mockResolvedValue(0);
  });

  it('sends the code to every owner number', async () => {
    jest.spyOn(OtpCodeRepository.prototype, 'create').mockResolvedValue({} as never);
    const send = jest.spyOn(whatsapp, 'sendOtpWhatsApp').mockResolvedValue({ sent: true });
    await new WalletService().requestAdjustOtp('5', 100, 'birthday gift');
    expect(send.mock.calls.map((c) => c[0])).toEqual(['+918825649680', '+919092224666']);
  });

  it('refuses the change without a code, and credits it with the right one', async () => {
    const credit = jest.spyOn(WalletRepository.prototype, 'credit').mockResolvedValue(true);
    jest.spyOn(WalletRepository.prototype, 'getTransactions').mockResolvedValue([]);
    await expect(new WalletService().adjust('5', 100, 'gift', '1')).rejects.toThrow(/approval code/);
    expect(credit).not.toHaveBeenCalled();

    const verify = jest.spyOn(OtpService.prototype, 'verifyWalletAdjustOtp').mockResolvedValue();
    await new WalletService().adjust('5', 100, 'gift', '1', '123456');
    expect(verify).toHaveBeenCalledWith('5', 100, '123456');
    expect(credit).toHaveBeenCalledWith(expect.objectContaining({ userId: '5', amount: 100, kind: 'ADJUSTMENT' }));
  });
});

describe('birthday / anniversary wallet gift (owner 2026-12-31)', () => {
  const config = { referralEnabled: false, referralAmount: 0, joiningBonusEnabled: false, joiningBonusAmount: 0, birthdayAmount: 0, anniversaryAmount: 50 };

  it('adds nothing at ₹0 and the set amount otherwise, once a year', async () => {
    jest.spyOn(WalletRepository.prototype, 'getRewardConfig').mockResolvedValue(config);
    jest.spyOn(notificationService, 'notifyUser').mockResolvedValue();
    const credit = jest.spyOn(WalletRepository.prototype, 'credit').mockResolvedValue(true);
    const recent = jest.spyOn(WalletRepository.prototype, 'hasRecentCredit').mockResolvedValue(false);
    expect(await new WalletService().creditCelebration('5', 'BIRTHDAY')).toBe(0);
    expect(await new WalletService().creditCelebration('5', 'ANNIVERSARY')).toBe(50);
    recent.mockResolvedValue(true);
    expect(await new WalletService().creditCelebration('5', 'ANNIVERSARY')).toBe(0);
    expect(credit).toHaveBeenCalledTimes(1);
  });
});

describe('customer records (owner 2026-12-31)', () => {
  it('never edits an admin account from the admin panel', async () => {
    jest.spyOn(UserRepository.prototype, 'findById').mockResolvedValue({ _id: '1', isAdmin: true } as never);
    const update = jest.spyOn(UserRepository.prototype, 'update');
    await expect(new UserService().adminUpdateUser('1', { name: 'X' })).rejects.toThrow(/Admin accounts/);
    await expect(new UserService().deleteUser('1')).rejects.toThrow(/Admin accounts/);
    expect(update).not.toHaveBeenCalled();
  });

  it('clears the anniversary when a customer is single', async () => {
    const update = jest.spyOn(UserRepository.prototype, 'update').mockResolvedValue({ _id: '2', addresses: [] } as never);
    await new UserService().updateProfile('2', { maritalStatus: 'single', anniversaryDate: '2020-05-01' });
    expect(update).toHaveBeenCalledWith('2', expect.objectContaining({ maritalStatus: 'SINGLE', anniversaryDate: null }));
    await expect(new UserService().updateProfile('2', { maritalStatus: 'divorced' })).rejects.toThrow(/Single or Married/);
  });
});
