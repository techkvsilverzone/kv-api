import { PoolClient } from 'pg';
import { query, queryOne, queryRows } from '../infrastructure/postgres/pool';
import { toBigIntParam, toBool, toDate, toNum } from '../infrastructure/postgres/mapping';
import { AppError } from '../utils/appError';

export type WalletKind = 'JOINING_BONUS' | 'REFERRAL' | 'ORDER' | 'ADJUSTMENT' | 'BIRTHDAY' | 'ANNIVERSARY';

export interface IWalletTransaction {
  _id: string;
  amount: number;
  kind: WalletKind;
  note: string;
  orderId: string | null;
  createdAt: Date | null;
}

export interface IRewardConfig {
  referralEnabled: boolean;
  referralAmount: number;
  joiningBonusEnabled: boolean;
  joiningBonusAmount: number;
  /** Wallet money added with the birthday / anniversary wish; 0 = the wish only. */
  birthdayAmount: number;
  anniversaryAmount: number;
}

interface TxRow {
  id: string;
  amount: number;
  kind: WalletKind;
  note: string;
  order_id: string | null;
  created_at: Date | null;
}

const mapTx = (r: TxRow): IWalletTransaction => ({
  _id: String(r.id),
  amount: toNum(r.amount),
  kind: r.kind,
  note: r.note,
  orderId: r.order_id ? String(r.order_id) : null,
  createdAt: toDate(r.created_at),
});

const DEFAULT_REWARDS: IRewardConfig = {
  referralEnabled: false,
  referralAmount: 100,
  joiningBonusEnabled: false,
  joiningBonusAmount: 100,
  birthdayAmount: 0,
  anniversaryAmount: 0,
};

/**
 * Spend wallet balance on an order, inside the caller's transaction (the order insert), so the
 * debit and the order commit or roll back together. Locks the customer row so two checkouts
 * can't spend the same balance.
 */
export async function debitWalletInTx(
  client: PoolClient,
  userId: string,
  amount: number,
  orderId: string,
  note: string,
): Promise<void> {
  await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
  const { rows } = await client.query<{ balance: number }>(
    'SELECT COALESCE(SUM(amount), 0)::float8 AS balance FROM wallet_transactions WHERE user_id = $1',
    [userId],
  );
  if (toNum(rows[0]?.balance) + 0.001 < amount) {
    throw new AppError('Your wallet balance changed. Please review the order and try again.', 409);
  }
  await client.query(
    `INSERT INTO wallet_transactions (user_id, amount, kind, note, order_id) VALUES ($1, $2, 'ORDER', $3, $4)`,
    [userId, -amount, note, orderId],
  );
}

export class WalletRepository {
  public async getBalance(userId: string): Promise<number> {
    const id = toBigIntParam(userId);
    if (!id) return 0;
    const row = await queryOne<{ balance: number }>(
      'SELECT COALESCE(SUM(amount), 0)::float8 AS balance FROM wallet_transactions WHERE user_id = $1',
      [id],
    );
    return Math.round(toNum(row?.balance) * 100) / 100;
  }

  /** Balance of every customer with wallet activity, for the admin customers grid. */
  public async getBalances(): Promise<Record<string, number>> {
    const rows = await queryRows<{ user_id: string; balance: number }>(
      'SELECT user_id, COALESCE(SUM(amount), 0)::float8 AS balance FROM wallet_transactions GROUP BY user_id',
    );
    return Object.fromEntries(rows.map((r) => [String(r.user_id), Math.round(toNum(r.balance) * 100) / 100]));
  }

  public async getTransactions(userId: string): Promise<IWalletTransaction[]> {
    const id = toBigIntParam(userId);
    if (!id) return [];
    const rows = await queryRows<TxRow>(
      `SELECT id, amount, kind, note, order_id, created_at FROM wallet_transactions
       WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
      [id],
    );
    return rows.map(mapTx);
  }

  /**
   * Credit a reward. Returns false when the unique index says it was already given
   * (one joining bonus per account, one referral reward per referred account).
   */
  public async credit(input: {
    userId: string;
    amount: number;
    kind: WalletKind;
    note: string;
    relatedUserId?: string | null;
    createdBy?: string | null;
  }): Promise<boolean> {
    const res = await query(
      `INSERT INTO wallet_transactions (user_id, amount, kind, note, related_user_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING`,
      [
        input.userId,
        input.amount,
        input.kind,
        input.note,
        toBigIntParam(input.relatedUserId),
        toBigIntParam(input.createdBy),
      ],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** True when this customer already got a credit of this kind in the last `days` days (one birthday gift a year). */
  public async hasRecentCredit(userId: string, kind: WalletKind, days: number): Promise<boolean> {
    const row = await queryOne<{ id: string }>(
      `SELECT id FROM wallet_transactions
       WHERE user_id = $1 AND kind = $2 AND created_at > NOW() - make_interval(days => $3::int)
       LIMIT 1`,
      [userId, kind, days],
    );
    return row !== null;
  }

  /** True when another account with this mobile already got a joining bonus. */
  public async phoneHadJoiningBonus(phone: string, exceptUserId: string): Promise<boolean> {
    const row = await queryOne(
      `SELECT 1 FROM wallet_transactions w JOIN users u ON u.id = w.user_id
       WHERE w.kind = 'JOINING_BONUS' AND u.phone = $1 AND u.id <> $2 LIMIT 1`,
      [phone, exceptUserId],
    );
    return row !== null;
  }

  public async getRewardConfig(): Promise<IRewardConfig> {
    const row = await queryOne<{
      referral_enabled: boolean;
      referral_amount: number;
      joining_bonus_enabled: boolean;
      joining_bonus_amount: number;
      birthday_amount: number;
      anniversary_amount: number;
    }>(
      `SELECT referral_enabled, referral_amount, joining_bonus_enabled, joining_bonus_amount,
              birthday_amount, anniversary_amount
       FROM reward_config WHERE key = 'global'`,
    );
    if (!row) return { ...DEFAULT_REWARDS };
    return {
      referralEnabled: toBool(row.referral_enabled),
      referralAmount: toNum(row.referral_amount),
      joiningBonusEnabled: toBool(row.joining_bonus_enabled),
      joiningBonusAmount: toNum(row.joining_bonus_amount),
      birthdayAmount: toNum(row.birthday_amount),
      anniversaryAmount: toNum(row.anniversary_amount),
    };
  }

  public async saveRewardConfig(c: IRewardConfig): Promise<IRewardConfig> {
    await query(
      `INSERT INTO reward_config (key, referral_enabled, referral_amount, joining_bonus_enabled, joining_bonus_amount,
                                  birthday_amount, anniversary_amount)
       VALUES ('global', $1, $2, $3, $4, $5, $6)
       ON CONFLICT (key) DO UPDATE SET
         referral_enabled = EXCLUDED.referral_enabled,
         referral_amount = EXCLUDED.referral_amount,
         joining_bonus_enabled = EXCLUDED.joining_bonus_enabled,
         joining_bonus_amount = EXCLUDED.joining_bonus_amount,
         birthday_amount = EXCLUDED.birthday_amount,
         anniversary_amount = EXCLUDED.anniversary_amount,
         updated_at = NOW()`,
      [c.referralEnabled, c.referralAmount, c.joiningBonusEnabled, c.joiningBonusAmount, c.birthdayAmount, c.anniversaryAmount],
    );
    return this.getRewardConfig();
  }
}
