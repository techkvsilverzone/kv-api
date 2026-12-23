import { Router, Request, Response, NextFunction } from 'express';
import { OrderRepository } from '../repositories/order.repository';
import { SavingsService } from '../services/savings.service';
import { verifyShareToken, ShareKind } from '../utils/shareToken';
import { AppError } from '../utils/appError';
import { walletService } from '../services/wallet.service';

/**
 * Bills opened from a WhatsApp/email link without signing in. `:key` is `<id>_<token>`
 * (utils/shareToken.ts); a wrong token is a 404, like a missing bill.
 */
const router = Router();
const orders = new OrderRepository();
const savings = new SavingsService();

const parse = (kind: ShareKind, raw: unknown): string => {
  const value = String(raw ?? '');
  const cut = value.lastIndexOf('_');
  const key = cut > 0 ? value.slice(0, cut) : '';
  if (!key || !verifyShareToken(kind, key, value.slice(cut + 1))) throw new AppError('This link is not valid', 404);
  return key;
};

/**
 * @swagger
 * /public/orders/{key}:
 *   get:
 *     tags: [Public]
 *     summary: An order's bill from a signed WhatsApp/email link (no sign-in)
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string }, description: '<orderId>_<token>' }
 *     responses:
 *       200: { description: The order, as GET /orders/{id} returns it }
 *       404: { description: Unknown order or bad token }
 */
router.get('/orders/:key', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const order = await orders.findById(parse('order', req.params.key));
    if (!order) throw new AppError('Order not found', 404);
    res.status(200).json(order);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /public/passbooks/{key}:
 *   get:
 *     tags: [Public]
 *     summary: A savings passbook from a signed WhatsApp link (no sign-in)
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string }, description: '<passbookNumber>_<token>' }
 *     responses:
 *       200: { description: The scheme, as GET /savings/passbook/{passbookNumber} returns it }
 *       404: { description: Unknown passbook or bad token }
 */
router.get('/passbooks/:key', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json(await savings.getByPassbookNumber('', true, parse('passbook', req.params.key)));
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /public/rewards-config:
 *   get:
 *     tags: [Public]
 *     summary: Which wallet rewards are on, for the sign-up and refer-a-friend copy
 *     responses: { 200: { description: '{ referralEnabled, referralAmount, joiningBonusEnabled, joiningBonusAmount }' } }
 */
router.get('/rewards-config', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json(await walletService.getRewardConfig());
  } catch (error) {
    next(error);
  }
});

export default router;
