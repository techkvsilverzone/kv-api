import { queryRows } from '../infrastructure/postgres/pool';

/** One sheet's rows: plain objects keyed by column header, already formatted for Excel. */
export type ReportRows = Record<string, string | number | null>[];

const IST = (col: string) => `to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`;

/**
 * Read-only queries behind the admin activity report (business item 16). Every query takes the
 * half-open window [from, to) as timestamptz parameters $1, $2.
 */
export class ActivityReportRepository {
  public async orders(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT o.invoice_number AS "Invoice", ${IST('o.created_at')} AS "Date",
              CASE o.source WHEN 'APP' THEN 'App' WHEN 'WEB' THEN 'Website'
                WHEN 'STORE' THEN 'In-store' ELSE CASE WHEN o.channel = 'OFFLINE' THEN 'In-store' ELSE 'Online' END END AS "Placed via",
              COALESCE(u.name, o.shipping_name) AS "Customer", COALESCE(NULLIF(o.shipping_phone, ''), u.phone) AS "Phone",
              o.payment_method AS "Payment method", o.payment_status AS "Payment status", o.status AS "Order status",
              o.subtotal::float8 AS "Subtotal", o.coupon_code AS "Coupon", o.coupon_discount::float8 AS "Discount",
              o.tax_amount::float8 AS "GST", o.delivery_fee::float8 AS "Delivery", o.grand_total::float8 AS "Grand total",
              s.name AS "Sold by", o.sale_location AS "Location", o.razorpay_payment_id AS "Razorpay payment"
       FROM orders o
       LEFT JOIN users u ON u.id = o.user_id
       LEFT JOIN users s ON s.id = o.sold_by
       WHERE o.created_at >= $1 AND o.created_at < $2
       ORDER BY o.created_at`,
      [from, to],
    );
  }

  public async orderItems(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT o.invoice_number AS "Invoice", ${IST('o.created_at')} AS "Date", i.product_name AS "Product",
              i.product_group_code AS "Code", i.quantity AS "Qty", i.weight::float8 AS "Weight (g)",
              i.unit_price::float8 AS "Unit price", i.total_price::float8 AS "Line total"
       FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE o.created_at >= $1 AND o.created_at < $2
       ORDER BY o.created_at, i.id`,
      [from, to],
    );
  }

  public async schemeEnrolments(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT ${IST('s.created_at')} AS "Enrolled", s.passbook_number AS "Passbook", u.name AS "Customer",
              u.phone AS "Phone", s.plan_name AS "Plan", s.monthly_amount::float8 AS "Monthly amount",
              s.duration AS "Months", s.status AS "Status"
       FROM savings_accounts s JOIN users u ON u.id = s.user_id
       WHERE s.created_at >= $1 AND s.created_at < $2
       ORDER BY s.created_at`,
      [from, to],
    );
  }

  public async schemePayments(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT ${IST('p.paid_at')} AS "Paid at", p.id::text AS "Receipt", s.passbook_number AS "Passbook",
              u.name AS "Customer", s.plan_name AS "Plan", p.month AS "Entry", p.amount::float8 AS "Amount",
              p.method AS "Method", p.material_rate::float8 AS "Rate / g", p.material_weight::float8 AS "Grams",
              p.devident_amount::float8 AS "Bonus (₹)", r.name AS "Recorded by", p.razorpay_payment_id AS "Razorpay payment"
       FROM savings_payments p
       JOIN savings_accounts s ON s.id = p.savings_account_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN users r ON r.id = p.recorded_by
       WHERE p.paid_at >= $1 AND p.paid_at < $2
       ORDER BY p.paid_at`,
      [from, to],
    );
  }

  /** Schemes edited, cancelled or completed in the window (not just enrolled). */
  public async schemeChanges(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT ${IST('s.updated_at')} AS "Changed at", s.passbook_number AS "Passbook", u.name AS "Customer",
              s.plan_name AS "Plan", s.status AS "Status", s.total_paid::float8 AS "Total paid",
              c.penalty_amount::float8 AS "Exit penalty", c.net_redeemable::float8 AS "Net redeemable", c.note AS "Note"
       FROM savings_accounts s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN savings_cancellations c ON c.savings_account_id = s.id
       WHERE s.updated_at >= $1 AND s.updated_at < $2 AND s.created_at < $1
       ORDER BY s.updated_at`,
      [from, to],
    );
  }

  public async rateChanges(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT * FROM (
         SELECT ${IST('updated_at')} AS "Changed at", rate_date::text AS "Rate date", 'Silver ' || purity AS "Metal",
                rate_per_gram::float8 AS "Rate / g", updated_by AS "By", updated_at AS sort_key
         FROM silver_rates WHERE updated_at >= $1 AND updated_at < $2
         UNION ALL
         SELECT ${IST('updated_at')}, rate_date::text, initcap(metal) || COALESCE(' ' || karat || 'K', ''),
                rate_per_gram::float8, updated_by, updated_at
         FROM metal_rates WHERE updated_at >= $1 AND updated_at < $2
       ) r ORDER BY sort_key`,
      [from, to],
    ).then((rows) => rows.map(({ sort_key: _sortKey, ...row }) => row));
  }

  public async productChanges(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT ${IST('updated_at')} AS "Changed at", CASE WHEN created_at >= $1 THEN 'Added' ELSE 'Edited' END AS "Change",
              product_group_code AS "Code", name AS "Product", category AS "Category", weight::float8 AS "Weight (g)",
              price::float8 AS "Listed price", quantity AS "Stock", is_active AS "Active"
       FROM products WHERE updated_at >= $1 AND updated_at < $2
       ORDER BY updated_at`,
      [from, to],
    );
  }

  public async stockMovements(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT ${IST('t.date')} AS "Date", t.type AS "Type", p.name AS "Product", t.quantity AS "Qty",
              t.reason AS "Reason", u.name AS "By"
       FROM inventory_transactions t
       LEFT JOIN products p ON p.id = t.product_id
       LEFT JOIN users u ON u.id = t.performed_by
       WHERE t.date >= $1 AND t.date < $2
       ORDER BY t.date`,
      [from, to],
    );
  }

  public async newCustomers(from: Date, to: Date): Promise<ReportRows> {
    return queryRows(
      `SELECT ${IST('created_at')} AS "Joined", name AS "Name", email AS "Email", phone AS "Phone"
       FROM users WHERE created_at >= $1 AND created_at < $2 AND NOT is_admin AND COALESCE(role, '') <> 'staff'
       ORDER BY created_at`,
      [from, to],
    );
  }

  /** Where the report goes: every active admin with an email address. */
  public async adminEmails(): Promise<string[]> {
    const rows = await queryRows<{ email: string }>(
      `SELECT email FROM users WHERE is_admin AND is_active AND email LIKE '%@%'`,
    );
    return rows.map((r) => r.email);
  }
}
