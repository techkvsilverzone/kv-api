import request from 'supertest';
import app from '../app';
import { SavingsService } from '../services/savings.service';

jest.mock('../middlewares/auth.middleware', () => ({
  protect: (req: any, _res: unknown, next: () => void) => {
    req.user = { _id: { toString: () => 'staff1' }, role: 'staff', isAdmin: false };
    next();
  },
  admin: (_req: unknown, _res: unknown, next: () => void) => next(),
  adminOrStaff: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

describe('POST /admin/users/:id/savings/enroll', () => {
  afterEach(() => jest.restoreAllMocks());

  it('enrols the customer in the path, not the signed-in staff member', async () => {
    const spy = jest.spyOn(SavingsService.prototype, 'enrollForCustomer').mockResolvedValue({ _id: 's1' } as never);
    const body = { schemeType: 'SILVER_11_1', monthlyAmount: 1000, holderName: 'Meena' };

    const res = await request(app).post('/api/v1/admin/users/7/savings/enroll').set('Authorization', 'Bearer t').send(body);

    expect(res.status).toBe(201);
    expect(spy).toHaveBeenCalledWith('7', body);
  });
});
