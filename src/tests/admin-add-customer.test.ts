import { UserService } from '../services/user.service';
import { UserRepository } from '../repositories/user.repository';
import { walletService } from '../services/wallet.service';
import { isPlaceholderEmail, sendEmail } from '../utils/email';

// Owner (2026-12-23): the shop adds a customer with name + mobile; email optional, no password.
describe('UserService.addCustomerByShop', () => {
  beforeEach(() => {
    jest.spyOn(walletService, 'grantJoiningBonus').mockResolvedValue(0);
  });
  afterEach(() => jest.restoreAllMocks());

  const created = (over: object = {}) => ({ _id: '9', name: 'Meena R', email: 'x', phone: '9876543210', isActive: true, ...over });

  it('creates the customer with a placeholder email and the 10-digit mobile', async () => {
    jest.spyOn(UserRepository.prototype, 'findByPhone').mockResolvedValue(null);
    const create = jest.spyOn(UserRepository.prototype, 'create').mockResolvedValue(created() as never);

    await new UserService().addCustomerByShop({ name: '  Meena   R ', phone: '+91 98765 43210' });

    const arg = create.mock.calls[0][0];
    expect(arg).toMatchObject({ name: 'Meena R', phone: '9876543210', email: '9876543210@no-email.invalid' });
    expect(arg.password).toHaveLength(48);
    expect(isPlaceholderEmail(arg.email)).toBe(true);
  });

  it('refuses a mobile that is already registered, a bad mobile, a short name and a taken email', async () => {
    const s = new UserService();
    jest.spyOn(UserRepository.prototype, 'findByPhone').mockResolvedValueOnce(created() as never);
    await expect(s.addCustomerByShop({ name: 'Meena', phone: '9876543210' })).rejects.toThrow(/already exists/);
    await expect(s.addCustomerByShop({ name: 'Meena', phone: '12345' })).rejects.toThrow(/10-digit/);
    await expect(s.addCustomerByShop({ name: 'M', phone: '9876543210' })).rejects.toThrow(/name/);

    jest.spyOn(UserRepository.prototype, 'findByPhone').mockResolvedValue(null);
    await expect(s.addCustomerByShop({ name: 'Meena', phone: '9876543210', email: 'not-an-email' })).rejects.toThrow(/valid email/);
    jest.spyOn(UserRepository.prototype, 'findByEmail').mockResolvedValue(created() as never);
    await expect(s.addCustomerByShop({ name: 'Meena', phone: '9876543210', email: 'a@b.com' })).rejects.toThrow(/email already exists/);
  });

  it('never sends mail to a placeholder address', async () => {
    await expect(sendEmail({ to: [{ email: '9876543210@no-email.invalid' }], subject: 'x' })).resolves.toEqual({});
  });
});
