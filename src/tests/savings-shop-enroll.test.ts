import { SavingsService } from '../services/savings.service';
import { SavingsRepository } from '../repositories/savings.repository';
import { SchemePlanRepository } from '../repositories/schemePlan.repository';
import { UserRepository } from '../repositories/user.repository';
import { OtpService } from '../services/otp.service';
import * as whatsapp from '../utils/whatsapp';

// Owner (2026-12-23): the shop enrols an existing customer; no customer code is needed.
describe('SavingsService — enrolling a customer at the shop', () => {
  beforeEach(() => {
    jest.spyOn(whatsapp, 'notifyAdmin').mockImplementation(() => undefined as never);
  });
  afterEach(() => jest.restoreAllMocks());

  const customer = { _id: '7', name: 'Account Name', phone: '+919999999999', isActive: true };

  it('refuses an unknown or deactivated customer', async () => {
    jest.spyOn(UserRepository.prototype, 'findById').mockResolvedValueOnce(null);
    await expect(new SavingsService().enrollForCustomer('8', { holderName: 'Meena' })).rejects.toThrow('Customer not found');

    jest.spyOn(UserRepository.prototype, 'findById').mockResolvedValue({ ...customer, isActive: false } as never);
    await expect(new SavingsService().enrollForCustomer('7', { holderName: 'Meena' })).rejects.toThrow(/deactivated/);
  });

  it('requires the holder name, skips the code and creates the scheme for that customer', async () => {
    jest.spyOn(UserRepository.prototype, 'findById').mockResolvedValue(customer as never);
    await expect(new SavingsService().enrollForCustomer('7', { schemeType: 'GOLD_11_1', monthlyAmount: 5000 }))
      .rejects.toThrow(/name of the person/);

    jest.spyOn(SchemePlanRepository.prototype, 'findByType').mockResolvedValue({
      _id: '100', type: 'GOLD_11_1', isActive: true, metal: 'GOLD', name: 'Gold 11+1',
      durationMonths: 11, bonusMonths: 1, monthlyAmounts: [5000],
    } as never);
    const verify = jest.spyOn(OtpService.prototype, 'verifyEnrollmentOtp').mockResolvedValue(undefined);
    const create = jest.spyOn(SavingsRepository.prototype, 'create').mockResolvedValue({ holderName: 'Meena' } as never);

    await new SavingsService().enrollForCustomer('7', { schemeType: 'GOLD_11_1', monthlyAmount: 5000, holderName: 'Meena' });

    expect(verify).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      user: '7', holderName: 'Meena', startDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    }));
  });
});
