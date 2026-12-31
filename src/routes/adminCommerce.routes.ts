import { Router, Response, NextFunction } from 'express';
import { protect, admin, adminOrStaff, AuthRequest } from '../middlewares/auth.middleware';
import { PurchaseService } from '../services/purchase.service';
import { walletService } from '../services/wallet.service';
import { SavingsService } from '../services/savings.service';
import { UserService } from '../services/user.service';

/**
 * Admin-only: purchase bills and suppliers, wallet balances and the reward settings.
 * Admin or staff: adding a customer, and enrolling an existing customer in a savings scheme.
 * Mounted at /admin ahead of admin.routes.ts (each route carries its own guards).
 */
const router = Router();
const purchases = new PurchaseService();
const savings = new SavingsService();
const users = new UserService();

type Handler = (req: AuthRequest) => Promise<unknown>;
const handle = (fn: Handler, status = 200) => async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.status(status).json(await fn(req));
  } catch (error) {
    next(error);
  }
};

/**
 * @swagger
 * /admin/purchases:
 *   get:
 *     tags: [Admin - Purchases]
 *     summary: Purchase bills, newest first (admin)
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: supplierId, schema: { type: string } }
 *     responses: { 200: { description: Bills with supplier and lines } }
 *   post:
 *     tags: [Admin - Purchases]
 *     summary: Record a supplier's bill; each product line's quantity is added to stock (admin)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [supplier, billNumber, billDate, items]
 *             properties:
 *               supplier: { type: object, properties: { name: { type: string }, gstin: { type: string }, phone: { type: string }, address: { type: string } } }
 *               billNumber: { type: string }
 *               billDate: { type: string, format: date }
 *               paymentStatus: { type: string, enum: [PAID, UNPAID] }
 *               notes: { type: string }
 *               items:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [quantity, amount]
 *                   properties:
 *                     productId: { type: string, description: 'Catalogue product; its stock goes up by quantity' }
 *                     description: { type: string, description: 'Required when there is no productId' }
 *                     quantity: { type: integer }
 *                     weight: { type: number, description: Total grams on the line }
 *                     ratePerGram: { type: number }
 *                     amount: { type: number, description: Taxable value of the line }
 *                     gstPercent: { type: number }
 *     responses:
 *       201: { description: The recorded bill }
 *       409: { description: This supplier's bill number is already recorded }
 */
router.get('/purchases', protect, admin, handle((req) => purchases.list({
  from: req.query.from as string | undefined,
  to: req.query.to as string | undefined,
  supplierId: req.query.supplierId as string | undefined,
})));
router.post('/purchases', protect, admin, handle((req) => purchases.create(req.body ?? {}, String(req.user!._id)), 201));

/**
 * @swagger
 * /admin/purchases/{id}:
 *   get:
 *     tags: [Admin - Purchases]
 *     summary: One purchase bill (admin)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses: { 200: { description: The bill }, 404: { description: Not found } }
 *   put:
 *     tags: [Admin - Purchases]
 *     summary: Mark a bill paid/unpaid or change its notes; amounts and stock don't change (admin)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { paymentStatus: { type: string, enum: [PAID, UNPAID] }, notes: { type: string } } }
 *     responses: { 200: { description: The bill } }
 */
router.get('/purchases/:id', protect, admin, handle((req) => purchases.get(String(req.params.id))));
router.put('/purchases/:id', protect, admin, handle((req) => purchases.update(String(req.params.id), req.body ?? {})));

/**
 * @swagger
 * /admin/suppliers:
 *   get:
 *     tags: [Admin - Purchases]
 *     summary: Suppliers with their bill count and total bought (admin)
 *     responses: { 200: { description: Suppliers } }
 */
router.get('/suppliers', protect, admin, handle(() => purchases.suppliers()));

/**
 * @swagger
 * /admin/rewards-config:
 *   get:
 *     tags: [Admin - Wallet]
 *     summary: Referral and joining-bonus settings (admin)
 *     responses: { 200: { description: '{ referralEnabled, referralAmount, joiningBonusEnabled, joiningBonusAmount }' } }
 *   put:
 *     tags: [Admin - Wallet]
 *     summary: Turn the referral reward / joining bonus on or off and set the amounts (admin)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               referralEnabled: { type: boolean }
 *               referralAmount: { type: number }
 *               joiningBonusEnabled: { type: boolean }
 *               joiningBonusAmount: { type: number }
 *     responses: { 200: { description: The saved settings } }
 */
router.get('/rewards-config', protect, admin, handle(() => walletService.getRewardConfig()));
router.put('/rewards-config', protect, admin, handle((req) => walletService.saveRewardConfig(req.body ?? {})));

/**
 * @swagger
 * /admin/wallets:
 *   get:
 *     tags: [Admin - Wallet]
 *     summary: Wallet balance per customer id, for customers with any wallet activity (admin)
 *     responses: { 200: { description: '{ "<userId>": balance }' } }
 * /admin/users/{id}/wallet:
 *   get:
 *     tags: [Admin - Wallet]
 *     summary: A customer's wallet balance and history (admin)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses: { 200: { description: '{ balance, transactions }' } }
 * /admin/users/{id}/wallet/adjust/request-otp:
 *   post:
 *     tags: [Admin - Wallet]
 *     summary: Send the approval code for this wallet change to the owners' WhatsApp (admin)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, required: [amount, note], properties: { amount: { type: number }, note: { type: string } } }
 *     responses: { 200: { description: '{ message }' } }
 * /admin/users/{id}/wallet/adjust:
 *   post:
 *     tags: [Admin - Wallet]
 *     summary: Add to or take from a customer's wallet, with a reason and the owners' approval code (admin)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, required: [amount, note], properties: { amount: { type: number }, note: { type: string }, otp: { type: string } } }
 *     responses: { 200: { description: '{ balance, transactions }' } }
 */
router.get('/wallets', protect, admin, handle(() => walletService.getBalances()));
router.get('/users/:id/wallet', protect, admin, handle((req) => walletService.getWallet(String(req.params.id))));
router.post('/users/:id/wallet/adjust/request-otp', protect, admin, handle((req) =>
  walletService.requestAdjustOtp(String(req.params.id), Number(req.body?.amount), String(req.body?.note ?? ''))));
router.post('/users/:id/wallet/adjust', protect, admin, handle((req) =>
  walletService.adjust(String(req.params.id), Number(req.body?.amount), String(req.body?.note ?? ''), String(req.user!._id), req.body?.otp)));

/**
 * @swagger
 * /admin/users/{id}/savings/enroll:
 *   post:
 *     tags: [Admin - Savings]
 *     summary: Enrol an existing customer in a scheme at the shop, no confirmation code (admin or staff)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [schemeType, holderName]
 *             properties:
 *               schemeType: { type: string }
 *               monthlyAmount: { type: number }
 *               holderName: { type: string }
 *               startDate: { type: string, format: date }
 *     responses: { 201: { description: The new scheme (passbook is issued on the first payment) } }
 */
router.post('/users/:id/savings/enroll', protect, adminOrStaff, handle((req) =>
  savings.enrollForCustomer(String(req.params.id), req.body ?? {}), 201));

/**
 * @swagger
 * /admin/customers:
 *   post:
 *     tags: [Admin - Customers]
 *     summary: Add a customer at the shop; they sign in with a code sent to their mobile (admin or staff)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, phone]
 *             properties:
 *               name: { type: string }
 *               phone: { type: string, description: 10-digit Indian mobile }
 *               email: { type: string, description: Optional }
 *     responses: { 201: { description: The new customer }, 409: { description: Mobile or email already registered } }
 */
router.post('/customers', protect, adminOrStaff, handle((req) => users.addCustomerByShop(req.body ?? {}), 201));

/**
 * @swagger
 * /admin/users/{id}/addresses:
 *   post:
 *     tags: [Admin - Customers]
 *     summary: Add an address for a customer; isDefault makes it the primary address (admin or staff)
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses: { 201: { description: The saved address } }
 * /admin/users/{id}/addresses/{addressId}:
 *   put:
 *     tags: [Admin - Customers]
 *     summary: Edit a customer's address, or make it primary with { isDefault true } (admin or staff)
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: addressId, required: true, schema: { type: string } }
 *     responses: { 200: { description: The saved address } }
 *   delete:
 *     tags: [Admin - Customers]
 *     summary: Delete a customer's address (admin or staff)
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: addressId, required: true, schema: { type: string } }
 *     responses: { 200: { description: '{ status }' } }
 */
router.post('/users/:id/addresses', protect, adminOrStaff, handle((req) => users.shopSaveAddress(String(req.params.id), req.body ?? {}), 201));
router.put('/users/:id/addresses/:addressId', protect, adminOrStaff, handle((req) =>
  users.shopSaveAddress(String(req.params.id), req.body ?? {}, String(req.params.addressId))));
router.delete('/users/:id/addresses/:addressId', protect, adminOrStaff, handle(async (req) => {
  await users.shopDeleteAddress(String(req.params.id), String(req.params.addressId));
  return { status: 'success' };
}));

export default router;
