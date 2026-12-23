import { PoolClient } from 'pg';
import { query, queryOne, queryRows, withTransaction } from '../infrastructure/postgres/pool';
import { toBigIntParam, toDate, toNum } from '../infrastructure/postgres/mapping';
import { addStockInTx } from './inventory.repository';

export interface ISupplier {
  _id: string;
  name: string;
  gstin: string | null;
  phone: string | null;
  address: string | null;
  billCount?: number;
  totalPurchased?: number;
}

export interface IPurchaseBillItem {
  _id: string;
  productId: string | null;
  productName: string | null;
  description: string;
  quantity: number;
  weight: number;
  ratePerGram: number;
  amount: number;
  gstPercent: number;
  gstAmount: number;
}

export interface IPurchaseBill {
  _id: string;
  supplier: ISupplier;
  billNumber: string;
  /** YYYY-MM-DD */
  billDate: string;
  subtotal: number;
  taxAmount: number;
  total: number;
  paymentStatus: 'PAID' | 'UNPAID';
  notes: string | null;
  createdByName: string | null;
  createdAt: Date | null;
  items: IPurchaseBillItem[];
}

/** A validated bill, totals already computed by PurchaseService. */
export interface NewPurchaseBill {
  supplier: { name: string; gstin: string | null; phone: string | null; address: string | null };
  billNumber: string;
  billDate: string;
  subtotal: number;
  taxAmount: number;
  total: number;
  paymentStatus: 'PAID' | 'UNPAID';
  notes: string | null;
  createdBy: string;
  items: Omit<IPurchaseBillItem, '_id' | 'productName'>[];
  /** False when the caller already set the stock (a new product's opening quantity). */
  addStock: boolean;
}

const ITEMS_JSON = `
  COALESCE((
    SELECT json_agg(json_build_object(
      '_id', i.id::text, 'productId', i.product_id::text, 'productName', p.name,
      'description', i.description, 'quantity', i.quantity, 'weight', i.weight::float8,
      'ratePerGram', i.rate_per_gram::float8, 'amount', i.amount::float8,
      'gstPercent', i.gst_percent::float8, 'gstAmount', i.gst_amount::float8
    ) ORDER BY i.id)
    FROM purchase_bill_items i LEFT JOIN products p ON p.id = i.product_id
    WHERE i.bill_id = b.id
  ), '[]'::json) AS items`;

const BILL_SELECT = `
  SELECT b.id, b.bill_number, b.bill_date::text AS bill_date, b.subtotal, b.tax_amount, b.total,
         b.payment_status, b.notes, b.created_at, cu.name AS created_by_name,
         s.id AS supplier_id, s.name AS supplier_name, s.gstin AS supplier_gstin,
         s.phone AS supplier_phone, s.address AS supplier_address, ${ITEMS_JSON}
  FROM purchase_bills b
  JOIN suppliers s ON s.id = b.supplier_id
  LEFT JOIN users cu ON cu.id = b.created_by`;

interface BillRow {
  id: string;
  bill_number: string;
  bill_date: string;
  subtotal: number;
  tax_amount: number;
  total: number;
  payment_status: string;
  notes: string | null;
  created_at: Date | null;
  created_by_name: string | null;
  supplier_id: string;
  supplier_name: string;
  supplier_gstin: string | null;
  supplier_phone: string | null;
  supplier_address: string | null;
  items: Record<string, any>[] | null;
}

const mapBill = (r: BillRow): IPurchaseBill => ({
  _id: String(r.id),
  supplier: {
    _id: String(r.supplier_id),
    name: r.supplier_name,
    gstin: r.supplier_gstin,
    phone: r.supplier_phone,
    address: r.supplier_address,
  },
  billNumber: r.bill_number,
  billDate: r.bill_date,
  subtotal: toNum(r.subtotal),
  taxAmount: toNum(r.tax_amount),
  total: toNum(r.total),
  paymentStatus: r.payment_status === 'PAID' ? 'PAID' : 'UNPAID',
  notes: r.notes,
  createdByName: r.created_by_name,
  createdAt: toDate(r.created_at),
  items: (r.items ?? []).map((i) => ({
    _id: String(i._id),
    productId: i.productId ?? null,
    productName: i.productName ?? null,
    description: String(i.description ?? ''),
    quantity: toNum(i.quantity),
    weight: toNum(i.weight),
    ratePerGram: toNum(i.ratePerGram),
    amount: toNum(i.amount),
    gstPercent: toNum(i.gstPercent),
    gstAmount: toNum(i.gstAmount),
  })),
});

/** Same supplier name (any case) reuses the row; GSTIN/phone/address fill in when given. */
async function upsertSupplier(client: PoolClient, s: NewPurchaseBill['supplier']): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO suppliers (name, gstin, phone, address) VALUES ($1, $2, $3, $4)
     ON CONFLICT (LOWER(name)) DO UPDATE SET
       gstin = COALESCE(EXCLUDED.gstin, suppliers.gstin),
       phone = COALESCE(EXCLUDED.phone, suppliers.phone),
       address = COALESCE(EXCLUDED.address, suppliers.address),
       updated_at = NOW()
     RETURNING id`,
    [s.name, s.gstin, s.phone, s.address],
  );
  return String(rows[0].id);
}

export class PurchaseRepository {
  /** Bill, its lines and the stock-in are one transaction: a half-recorded bill would leave stock wrong. */
  public async create(bill: NewPurchaseBill): Promise<IPurchaseBill> {
    const createdBy = toBigIntParam(bill.createdBy);
    const id = await withTransaction(async (client) => {
      const supplierId = await upsertSupplier(client, bill.supplier);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO purchase_bills
           (supplier_id, bill_number, bill_date, subtotal, tax_amount, total, payment_status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [supplierId, bill.billNumber, bill.billDate, bill.subtotal, bill.taxAmount, bill.total, bill.paymentStatus, bill.notes, createdBy],
      );
      const billId = String(inserted.rows[0].id);
      for (const item of bill.items) {
        // eslint-disable-next-line no-await-in-loop
        await client.query(
          `INSERT INTO purchase_bill_items
             (bill_id, product_id, description, quantity, weight, rate_per_gram, amount, gst_percent, gst_amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [billId, toBigIntParam(item.productId), item.description, item.quantity, item.weight, item.ratePerGram, item.amount, item.gstPercent, item.gstAmount],
        );
      }
      if (bill.addStock && createdBy) {
        await addStockInTx(
          client,
          bill.items.filter((i) => i.productId).map((i) => ({ productId: String(i.productId), quantity: i.quantity })),
          `Purchase bill ${bill.billNumber} — ${bill.supplier.name}`,
          createdBy,
        );
      }
      return billId;
    });
    return (await this.findById(id))!;
  }

  public async findById(id: string): Promise<IPurchaseBill | null> {
    const billId = toBigIntParam(id);
    if (!billId) return null;
    const row = await queryOne<BillRow>(`${BILL_SELECT} WHERE b.id = $1`, [billId]);
    return row ? mapBill(row) : null;
  }

  /** Newest first; `from`/`to` are YYYY-MM-DD bill dates (inclusive). */
  public async findAll(filters: { from?: string | null; to?: string | null; supplierId?: string | null } = {}): Promise<IPurchaseBill[]> {
    const rows = await queryRows<BillRow>(
      `${BILL_SELECT}
       WHERE ($1::date IS NULL OR b.bill_date >= $1::date)
         AND ($2::date IS NULL OR b.bill_date <= $2::date)
         AND ($3::bigint IS NULL OR b.supplier_id = $3::bigint)
       ORDER BY b.bill_date DESC, b.id DESC
       LIMIT 2000`,
      [filters.from || null, filters.to || null, toBigIntParam(filters.supplierId)],
    );
    return rows.map(mapBill);
  }

  public async existsForSupplier(supplierName: string, billNumber: string): Promise<boolean> {
    const row = await queryOne(
      `SELECT 1 FROM purchase_bills b JOIN suppliers s ON s.id = b.supplier_id
       WHERE LOWER(s.name) = LOWER($1) AND LOWER(b.bill_number) = LOWER($2)`,
      [supplierName, billNumber],
    );
    return row !== null;
  }

  /** Only the payment status and notes change after recording; stock and amounts stay as billed. */
  public async update(id: string, data: { paymentStatus?: 'PAID' | 'UNPAID'; notes?: string | null }): Promise<IPurchaseBill | null> {
    const billId = toBigIntParam(id);
    if (!billId) return null;
    await query(
      `UPDATE purchase_bills SET
         payment_status = COALESCE($2, payment_status),
         notes = CASE WHEN $3::boolean THEN $4 ELSE notes END,
         updated_at = NOW()
       WHERE id = $1`,
      [billId, data.paymentStatus ?? null, data.notes !== undefined, data.notes ?? null],
    );
    return this.findById(billId);
  }

  public async findSuppliers(): Promise<ISupplier[]> {
    const rows = await queryRows<{
      id: string; name: string; gstin: string | null; phone: string | null; address: string | null;
      bill_count: number; total_purchased: number;
    }>(
      `SELECT s.id, s.name, s.gstin, s.phone, s.address,
              COUNT(b.id)::int AS bill_count, COALESCE(SUM(b.total), 0)::float8 AS total_purchased
       FROM suppliers s LEFT JOIN purchase_bills b ON b.supplier_id = s.id
       GROUP BY s.id ORDER BY s.name`,
    );
    return rows.map((r) => ({
      _id: String(r.id),
      name: r.name,
      gstin: r.gstin,
      phone: r.phone,
      address: r.address,
      billCount: toNum(r.bill_count),
      totalPurchased: toNum(r.total_purchased),
    }));
  }
}
