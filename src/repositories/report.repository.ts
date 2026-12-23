import { queryRows } from '../infrastructure/postgres/pool';

/** Rows keyed by the report's column keys. */
export type Row = Record<string, string | number | null>;

/**
 * A sale counts once it is paid, or delivered (cash on delivery), and was not cancelled.
 * Online orders are only created after payment, so this mainly drops cancellations.
 */
const SALE = `o.status <> 'Cancelled' AND (o.payment_status = 'Paid' OR o.status = 'Delivered')`;
const IN_RANGE = 'o.created_at >= $1 AND o.created_at < $2';
/** orders.source is WEB/APP/STORE; NULL on older rows, where channel OFFLINE means in-store. */
const CHANNEL = `CASE WHEN o.channel = 'OFFLINE' OR o.source = 'STORE' THEN 'In-store'
  WHEN o.source = 'APP' THEN 'App' WHEN o.source = 'WEB' THEN 'Website' ELSE 'Online (older order)' END`;
const IST_DAY = (col: string) => `to_char((${col}) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
const IST_TIME = (col: string) => `to_char((${col}) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`;

/**
 * Read-only queries behind the owner's Reports menu. Range reports take the half-open IST
 * window [from, to) as $1, $2; snapshot reports take nothing.
 */
export class ReportRepository {
  public async salesSummary(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `WITH s AS (
         SELECT o.*, ${IST_DAY('o.created_at')} AS day, ${CHANNEL} AS ch,
                (SELECT COALESCE(sum(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id) AS item_count
         FROM orders o WHERE ${IN_RANGE} AND ${SALE}
       )
       SELECT day AS date, count(*)::int AS orders, sum(item_count)::int AS items,
              sum(subtotal)::float8 AS subtotal, sum(coupon_discount)::float8 AS discount,
              sum(tax_amount)::float8 AS gst, sum(delivery_fee)::float8 AS delivery,
              sum(grand_total)::float8 AS total,
              COALESCE(sum(grand_total) FILTER (WHERE ch IN ('Website', 'Online (older order)')), 0)::float8 AS website,
              COALESCE(sum(grand_total) FILTER (WHERE ch = 'App'), 0)::float8 AS app,
              COALESCE(sum(grand_total) FILTER (WHERE ch = 'In-store'), 0)::float8 AS "inStore"
       FROM s GROUP BY day ORDER BY day`,
      [from, to],
    );
  }

  public async salesByProduct(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT max(i.product_name) AS product, max(i.product_group_code) AS code, COALESCE(max(p.category), '') AS category,
              sum(i.quantity)::int AS quantity, sum(i.weight * i.quantity)::float8 AS grams,
              sum(i.total_price)::float8 AS revenue,
              round(100 * sum(i.total_price) / NULLIF(sum(sum(i.total_price)) OVER (), 0), 1)::float8 AS share
       FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN products p ON p.id = i.product_id
       WHERE ${IN_RANGE} AND ${SALE} AND NOT i.is_gift_voucher
       GROUP BY COALESCE(i.product_id::text, i.product_group_code)
       ORDER BY revenue DESC`,
      [from, to],
    );
  }

  public async salesByCategory(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT COALESCE(p.category, 'Other') AS category, count(DISTINCT o.id)::int AS orders,
              sum(i.quantity)::int AS quantity, sum(i.weight * i.quantity)::float8 AS grams,
              sum(i.total_price)::float8 AS revenue,
              round(100 * sum(i.total_price) / NULLIF(sum(sum(i.total_price)) OVER (), 0), 1)::float8 AS share
       FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN products p ON p.id = i.product_id
       WHERE ${IN_RANGE} AND ${SALE} AND NOT i.is_gift_voucher
       GROUP BY 1 ORDER BY revenue DESC`,
      [from, to],
    );
  }

  public async salesByChannel(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT ${CHANNEL} AS channel, upper(o.payment_method) AS "paymentMethod", count(*)::int AS orders,
              sum(o.grand_total)::float8 AS total,
              round(100 * sum(o.grand_total) / NULLIF(sum(sum(o.grand_total)) OVER (), 0), 1)::float8 AS share
       FROM orders o WHERE ${IN_RANGE} AND ${SALE}
       GROUP BY 1, 2 ORDER BY 1, total DESC`,
      [from, to],
    );
  }

  /** Taxable value = item subtotal less gift-voucher lines and coupon discount (what GST was charged on). */
  public async gstSummary(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT o.invoice_number AS invoice, ${IST_DAY('o.created_at')} AS date,
              COALESCE(u.name, o.shipping_name) AS customer, ${CHANNEL} AS channel,
              GREATEST(o.subtotal - o.coupon_discount - COALESCE(
                (SELECT sum(i.total_price) FROM order_items i WHERE i.order_id = o.id AND i.is_gift_voucher), 0), 0)::float8 AS taxable,
              o.tax_amount::float8 AS gst, o.grand_total::float8 AS total
       FROM orders o LEFT JOIN users u ON u.id = o.user_id
       WHERE ${IN_RANGE} AND ${SALE} AND o.bill_type = 'INVOICE'
       ORDER BY o.created_at`,
      [from, to],
    );
  }

  /** Every supplier bill in the range (bill dates, inclusive), for the buy side of the books. */
  public async purchaseRegister(fromDay: string, toDay: string): Promise<Row[]> {
    return queryRows(
      `SELECT b.bill_date::text AS date, s.name AS supplier, COALESCE(s.gstin, '') AS gstin,
              b.bill_number AS "billNumber",
              (SELECT COALESCE(sum(i.quantity), 0)::int FROM purchase_bill_items i WHERE i.bill_id = b.id) AS pieces,
              (SELECT COALESCE(sum(i.weight), 0)::float8 FROM purchase_bill_items i WHERE i.bill_id = b.id) AS grams,
              b.subtotal::float8 AS taxable, b.tax_amount::float8 AS gst, b.total::float8 AS total,
              CASE b.payment_status WHEN 'PAID' THEN 'Paid' ELSE 'Not paid' END AS paid
       FROM purchase_bills b JOIN suppliers s ON s.id = b.supplier_id
       WHERE b.bill_date >= $1::date AND b.bill_date <= $2::date
       ORDER BY b.bill_date, b.id`,
      [fromDay, toDay],
    );
  }

  /** Walk-ins without a mobile number can't be told apart, so they are left out. */
  public async topCustomers(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT max(COALESCE(u.name, NULLIF(o.shipping_name, ''), 'Customer')) AS customer,
              max(COALESCE(NULLIF(o.shipping_phone, ''), u.phone)) AS phone,
              count(*)::int AS orders, sum(o.grand_total)::float8 AS spend,
              ${IST_DAY('max(o.created_at)')} AS "lastPurchase"
       FROM orders o LEFT JOIN users u ON u.id = o.user_id
       WHERE ${IN_RANGE} AND ${SALE}
         AND COALESCE(o.user_id::text, NULLIF(o.shipping_phone, '')) IS NOT NULL
       GROUP BY COALESCE('u' || o.user_id::text, 'p' || o.shipping_phone)
       ORDER BY spend DESC LIMIT 100`,
      [from, to],
    );
  }

  public async staffSales(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT COALESCE(s.name, 'Not recorded') AS staff, COALESCE(NULLIF(o.sale_location, ''), 'Shop') AS location,
              count(*)::int AS sales,
              sum(ic.n)::int AS items,
              COALESCE(sum(o.grand_total) FILTER (WHERE lower(o.payment_method) = 'cash'), 0)::float8 AS cash,
              COALESCE(sum(o.grand_total) FILTER (WHERE lower(o.payment_method) <> 'cash'), 0)::float8 AS "upiCard",
              sum(o.grand_total)::float8 AS total
       FROM orders o LEFT JOIN users s ON s.id = o.sold_by
       CROSS JOIN LATERAL (SELECT COALESCE(sum(i.quantity), 0) AS n FROM order_items i WHERE i.order_id = o.id) ic
       WHERE ${IN_RANGE} AND ${SALE} AND o.channel = 'OFFLINE'
       GROUP BY 1, 2 ORDER BY total DESC`,
      [from, to],
    );
  }

  public async schemeCollections(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT s.plan_name AS plan, count(*) FILTER (WHERE p.amount > 0)::int AS payments,
              COALESCE(sum(p.amount) FILTER (WHERE p.method = 'CASH'), 0)::float8 AS cash,
              COALESCE(sum(p.amount) FILTER (WHERE p.method <> 'CASH'), 0)::float8 AS online,
              sum(p.amount)::float8 AS total, sum(p.material_weight)::float8 AS grams,
              sum(p.devident_amount)::float8 AS bonus
       FROM savings_payments p JOIN savings_accounts s ON s.id = p.savings_account_id
       WHERE p.paid_at >= $1 AND p.paid_at < $2
       GROUP BY s.plan_name ORDER BY total DESC`,
      [from, to],
    );
  }

  public async schemeActive(): Promise<Row[]> {
    return queryRows(
      `SELECT s.passbook_number AS passbook, u.name AS customer, u.phone AS phone, s.plan_name AS plan,
              s.monthly_amount::float8 AS "monthlyAmount",
              (SELECT count(*) FROM savings_payments p WHERE p.savings_account_id = s.id AND p.amount > 0)::int AS paid,
              s.total_paid::float8 AS "totalPaid",
              (SELECT COALESCE(sum(p.devident_amount), 0) FROM savings_payments p WHERE p.savings_account_id = s.id)::float8 AS bonus,
              ${IST_DAY('s.start_date')} AS "startDate",
              ${IST_DAY("s.start_date + make_interval(months => s.duration)")} AS "maturityDate"
       FROM savings_accounts s JOIN users u ON u.id = s.user_id
       WHERE s.status = 'Active'
       ORDER BY s.start_date`,
    );
  }

  /** Stock snapshot; the service adds the metal value at today's rate. */
  public async stock(): Promise<Array<Row & { material: string | null }>> {
    return queryRows(
      `SELECT p.name AS product, p.product_group_code AS code, p.category, p.material, p.weight::float8 AS weight,
              COALESCE(i.current_stock, p.quantity)::int AS stock, COALESCE(i.stock_threshold, 5)::int AS threshold,
              p.is_active AS active
       FROM products p LEFT JOIN inventory i ON i.product_id = p.id
       ORDER BY p.name, p.id`,
    );
  }

  public async stockMovements(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT ${IST_TIME('t.date')} AS date, CASE t.type WHEN 'IN' THEN 'Stock in' ELSE 'Stock out' END AS type,
              p.name AS product, p.product_group_code AS code, t.quantity AS quantity, t.reason AS reason, u.name AS "by"
       FROM inventory_transactions t
       LEFT JOIN products p ON p.id = t.product_id
       LEFT JOIN users u ON u.id = t.performed_by
       WHERE t.date >= $1 AND t.date < $2
       ORDER BY t.date, t.id`,
      [from, to],
    );
  }

  public async couponUsage(from: Date, to: Date): Promise<Row[]> {
    return queryRows(
      `SELECT upper(o.coupon_code) AS coupon, count(*)::int AS uses, sum(o.coupon_discount)::float8 AS discount,
              sum(o.grand_total)::float8 AS sales, ${IST_DAY('max(o.created_at)')} AS "lastUsed"
       FROM orders o
       WHERE ${IN_RANGE} AND ${SALE} AND COALESCE(o.coupon_code, '') <> ''
       GROUP BY 1 ORDER BY uses DESC`,
      [from, to],
    );
  }
}
