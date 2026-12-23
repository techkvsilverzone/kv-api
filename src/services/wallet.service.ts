import { WalletRepository, IRewardConfig } from '../repositories/wallet.repository';
import { UserRepository } from '../repositories/user.repository';
import { notificationService } from './notification.service';
import { AppError } from '../utils/appError';
import Logger from '../utils/logger';

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/**
 * Wallet rewards, switched on/off (and sized) in admin Settings:
 * - joining bonus: credited to every new account, once per mobile number;
 * - referral reward: credited to the referrer on the referred friend's first paid
 *   online order, in-store sale or scheme payment (once per friend).
 * Wallet money is spent only on online orders (PaymentService) and is never paid out as cash.
 */
export class WalletService {
  private wallet = new WalletRepository();
  private users = new UserRepository();

  public getRewardConfig() {
    return this.wallet.getRewardConfig();
  }

  public async saveRewardConfig(input: Partial<IRewardConfig>): Promise<IRewardConfig> {
    const current = await this.wallet.getRewardConfig();
    const amount = (v: unknown, fallback: number) => {
      if (v === undefined) return fallback;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 100000) throw new AppError('Reward amounts must be between ₹0 and ₹1,00,000', 400);
      return Math.round(n * 100) / 100;
    };
    return this.wallet.saveRewardConfig({
      referralEnabled: input.referralEnabled === undefined ? current.referralEnabled : input.referralEnabled === true,
      referralAmount: amount(input.referralAmount, current.referralAmount),
      joiningBonusEnabled: input.joiningBonusEnabled === undefined ? current.joiningBonusEnabled : input.joiningBonusEnabled === true,
      joiningBonusAmount: amount(input.joiningBonusAmount, current.joiningBonusAmount),
    });
  }

  public async getWallet(userId: string) {
    const [balance, transactions] = await Promise.all([
      this.wallet.getBalance(userId),
      this.wallet.getTransactions(userId),
    ]);
    return { balance, transactions };
  }

  public getBalance(userId: string) {
    return this.wallet.getBalance(userId);
  }

  public getBalances() {
    return this.wallet.getBalances();
  }

  /** Admin correction (+ or -); never takes the balance below zero. */
  public async adjust(userId: string, amount: number, note: string, adminId: string) {
    if (!Number.isFinite(amount) || amount === 0) throw new AppError('Enter a non-zero amount', 400);
    if (!String(note || '').trim()) throw new AppError('Add a note saying why', 400);
    const balance = await this.wallet.getBalance(userId);
    if (balance + amount < 0) throw new AppError(`The balance is only ${inr(balance)}`, 400);
    await this.wallet.credit({
      userId,
      amount: Math.round(amount * 100) / 100,
      kind: 'ADJUSTMENT',
      note: String(note).trim().slice(0, 300),
      createdBy: adminId,
    });
    return this.getWallet(userId);
  }

  /** New account: best-effort, a failure never blocks the sign-up. */
  public async grantJoiningBonus(user: { _id: string; phone?: string | null }): Promise<number> {
    try {
      const config = await this.wallet.getRewardConfig();
      if (!config.joiningBonusEnabled || config.joiningBonusAmount <= 0) return 0;
      // One bonus per mobile number, so new accounts on the same number don't each earn one.
      if (user.phone && (await this.wallet.phoneHadJoiningBonus(user.phone, user._id))) return 0;
      const credited = await this.wallet.credit({
        userId: user._id,
        amount: config.joiningBonusAmount,
        kind: 'JOINING_BONUS',
        note: 'Welcome bonus for joining KV Silver Zone',
      });
      if (!credited) return 0;
      await notificationService.notifyUser(user._id, {
        kind: 'general',
        title: 'Welcome bonus added',
        body: `${inr(config.joiningBonusAmount)} has been added to your wallet. Use it on your first order.`,
        route: '/profile',
      });
      return config.joiningBonusAmount;
    } catch (error) {
      Logger.error(`[wallet] joining bonus for user ${user._id} failed: ${String(error)}`);
      return 0;
    }
  }

  /**
   * The customer just paid (order, in-store sale or scheme payment): if someone referred them and
   * hasn't been rewarded yet, credit the referrer. Best-effort; the unique index makes it once only.
   */
  public async rewardReferrer(customerId: string | null | undefined): Promise<void> {
    if (!customerId) return;
    try {
      const config = await this.wallet.getRewardConfig();
      if (!config.referralEnabled || config.referralAmount <= 0) return;
      const customer = await this.users.findById(String(customerId));
      if (!customer?.referredByPhone || customer.referredByPhone === customer.phone) return;
      const referrer = await this.users.findByPhone(customer.referredByPhone);
      if (!referrer || referrer._id === customer._id || referrer.isActive === false) return;
      const credited = await this.wallet.credit({
        userId: referrer._id,
        amount: config.referralAmount,
        kind: 'REFERRAL',
        note: `Referral reward: ${customer.name || 'your friend'} made their first purchase`,
        relatedUserId: customer._id,
      });
      if (!credited) return;
      await notificationService.notifyUser(referrer._id, {
        kind: 'general',
        title: 'Referral reward added',
        body: `${inr(config.referralAmount)} added to your wallet: ${customer.name || 'your friend'} made their first purchase.`,
        route: '/profile',
      });
    } catch (error) {
      Logger.error(`[wallet] referral reward for customer ${customerId} failed: ${String(error)}`);
    }
  }
}

export const walletService = new WalletService();
