import ExcelJS from 'exceljs';
import { ReportRepository, Row } from '../repositories/report.repository';
import { ActivityReportRepository } from '../repositories/activityReport.repository';
import { ActivityReportService } from './activityReport.service';
import { PricingService, metalOf } from './pricing.service';
import { AppError } from '../utils/appError';
import { istDayKey, istMidnightUtc } from '../utils/time';
import { sendEmail } from '../utils/email';
import { sendDocument } from '../utils/whatsapp';
import { isIndianMobile, toIndianMobile } from '../utils/phone';
import { config } from '../config';
import Logger from '../utils/logger';

export type ColumnType = 'text' | 'number' | 'money' | 'grams' | 'date' | 'percent';
export interface ReportColumn {
  key: string;
  label: string;
  type: ColumnType;
  /** Numeric columns are totalled unless this is false (e.g. a weight per piece). */
  total?: boolean;
}
export interface ReportData {
  key: string;
  title: string;
  from: string;
  to: string;
  columns: ReportColumn[];
  rows: Row[];
  totals: Record<string, number>;
  summary: Array<{ label: string; value: string }>;
}
type Range = { from: string; to: string };
interface ReportDef {
  key: string;
  name: string;
  description: string;
  group: 'Sales' | 'Savings schemes' | 'Stock' | 'Purchases' | 'Daily';
  columns: ReportColumn[];
  /** Stock-style reports describe "now" and ignore the date range. */
  snapshot?: boolean;
  /** What one row is, for the summary line ("Invoices: 42"). */
  rowLabel: string;
  /** Totalled columns repeated in the summary. */
  summaryKeys: string[];
  load: (start: Date, end: Date, range: Range) => Promise<Row[]>;
}

const repo = new ReportRepository();
const activity = new ActivityReportService();
const pricing = new PricingService();

const col = (key: string, label: string, type: ColumnType, total?: boolean): ReportColumn => ({ key, label, type, ...(total === false ? { total } : {}) });

const REPORTS: ReportDef[] = [
  {
    key: 'sales-summary', name: 'Daily sales', group: 'Sales', rowLabel: 'Days with sales',
    description: 'Sales for each day: orders, items, discount, GST, delivery and the total, split by website, app and in-store. Cancelled orders are not counted.',
    columns: [
      col('date', 'Date', 'date'), col('orders', 'Orders', 'number'), col('items', 'Items', 'number'),
      col('subtotal', 'Item value', 'money'), col('discount', 'Discount', 'money'), col('gst', 'GST', 'money'),
      col('delivery', 'Delivery', 'money'), col('total', 'Total sales', 'money'),
      col('website', 'Website', 'money'), col('app', 'App', 'money'), col('inStore', 'In-store', 'money'),
    ],
    summaryKeys: ['orders', 'total', 'gst'],
    load: (s, e) => repo.salesSummary(s, e),
  },
  {
    key: 'sales-by-product', name: 'Sales by product', group: 'Sales', rowLabel: 'Products sold',
    description: 'Which products sold: pieces, grams and money taken for each, best sellers first.',
    columns: [
      col('product', 'Product', 'text'), col('code', 'Code', 'text'), col('category', 'Category', 'text'),
      col('quantity', 'Pieces sold', 'number'), col('grams', 'Grams sold', 'grams'),
      col('revenue', 'Sales value', 'money'), col('share', 'Share of sales', 'percent'),
    ],
    summaryKeys: ['quantity', 'grams', 'revenue'],
    load: (s, e) => repo.salesByProduct(s, e),
  },
  {
    key: 'sales-by-category', name: 'Sales by category', group: 'Sales', rowLabel: 'Categories',
    description: 'Sales for each category (anklets, chains, coins…): orders, pieces, grams and value.',
    columns: [
      col('category', 'Category', 'text'), col('orders', 'Orders', 'number', false), col('quantity', 'Pieces sold', 'number'),
      col('grams', 'Grams sold', 'grams'), col('revenue', 'Sales value', 'money'), col('share', 'Share of sales', 'percent'),
    ],
    summaryKeys: ['quantity', 'revenue'],
    load: (s, e) => repo.salesByCategory(s, e),
  },
  {
    key: 'sales-by-channel', name: 'Sales by channel and payment', group: 'Sales', rowLabel: 'Combinations',
    description: 'Where customers bought (website, app, in-store) and how they paid (UPI, card, cash, online).',
    columns: [
      col('channel', 'Bought through', 'text'), col('paymentMethod', 'Paid by', 'text'), col('orders', 'Orders', 'number'),
      col('total', 'Total sales', 'money'), col('share', 'Share of sales', 'percent'),
    ],
    summaryKeys: ['orders', 'total'],
    load: (s, e) => repo.salesByChannel(s, e),
  },
  {
    key: 'gst-summary', name: 'GST summary', group: 'Sales', rowLabel: 'Invoices',
    description: 'Every tax invoice with its taxable value and GST, for filing returns. Estimates (sales billed without GST) are left out.',
    columns: [
      col('invoice', 'Invoice no.', 'text'), col('date', 'Date', 'date'), col('customer', 'Customer', 'text'),
      col('channel', 'Bought through', 'text'), col('taxable', 'Taxable value', 'money'), col('gst', 'GST', 'money'),
      col('total', 'Invoice total', 'money'),
    ],
    summaryKeys: ['taxable', 'gst', 'total'],
    load: (s, e) => repo.gstSummary(s, e),
  },
  {
    key: 'top-customers', name: 'Top customers', group: 'Sales', rowLabel: 'Customers',
    description: 'The 100 customers who spent the most in the period, with their last purchase.',
    columns: [
      col('customer', 'Customer', 'text'), col('phone', 'Mobile', 'text'), col('orders', 'Orders', 'number'),
      col('spend', 'Total spent', 'money'), col('lastPurchase', 'Last purchase', 'date'),
    ],
    summaryKeys: ['spend'],
    load: (s, e) => repo.topCustomers(s, e),
  },
  {
    key: 'staff-sales', name: 'In-store sales by staff', group: 'Sales', rowLabel: 'Staff and counters',
    description: 'In-store billing by each staff member and counter/stall, with cash and UPI/card totals.',
    columns: [
      col('staff', 'Sold by', 'text'), col('location', 'Counter / stall', 'text'), col('sales', 'Bills', 'number'),
      col('items', 'Items', 'number'), col('cash', 'Cash', 'money'), col('upiCard', 'UPI / card', 'money'),
      col('total', 'Total sales', 'money'),
    ],
    summaryKeys: ['sales', 'total'],
    load: (s, e) => repo.staffSales(s, e),
  },
  {
    key: 'coupon-usage', name: 'Coupon usage', group: 'Sales', rowLabel: 'Coupons used',
    description: 'How often each coupon was used, the discount given and the sales it brought in.',
    columns: [
      col('coupon', 'Coupon', 'text'), col('uses', 'Times used', 'number'), col('discount', 'Discount given', 'money'),
      col('sales', 'Sales with coupon', 'money'), col('lastUsed', 'Last used', 'date'),
    ],
    summaryKeys: ['uses', 'discount'],
    load: (s, e) => repo.couponUsage(s, e),
  },
  {
    key: 'scheme-collections', name: 'Scheme collections', group: 'Savings schemes', rowLabel: 'Plans',
    description: 'Money collected for each savings plan, cash and online, with grams credited and bonus.',
    columns: [
      col('plan', 'Plan', 'text'), col('payments', 'Payments', 'number'), col('cash', 'Cash', 'money'),
      col('online', 'Online', 'money'), col('total', 'Total collected', 'money'), col('grams', 'Grams credited', 'grams'),
      col('bonus', 'Bonus', 'money'),
    ],
    summaryKeys: ['payments', 'total'],
    load: (s, e) => repo.schemeCollections(s, e),
  },
  {
    key: 'scheme-active', name: 'Active savings accounts', group: 'Savings schemes', rowLabel: 'Active accounts', snapshot: true,
    description: 'Every running savings account today: customer, plan, payments made, total paid, bonus so far and maturity date.',
    columns: [
      col('passbook', 'Passbook', 'text'), col('customer', 'Customer', 'text'), col('phone', 'Mobile', 'text'),
      col('plan', 'Plan', 'text'), col('monthlyAmount', 'Monthly amount', 'money', false), col('paid', 'Payments made', 'number', false),
      col('totalPaid', 'Total paid', 'money'), col('bonus', 'Bonus so far', 'money'),
      col('startDate', 'Started on', 'date'), col('maturityDate', 'Matures on', 'date'),
    ],
    summaryKeys: ['totalPaid', 'bonus'],
    load: () => repo.schemeActive(),
  },
  {
    key: 'stock-summary', name: 'Stock in hand', group: 'Stock', rowLabel: 'Products', snapshot: true,
    description: "Current stock of every product with its status, and an estimated metal value at today's rate (weight × rate, before making charges).",
    columns: [
      col('product', 'Product', 'text'), col('code', 'Code', 'text'), col('category', 'Category', 'text'),
      col('metal', 'Metal', 'text'), col('weight', 'Weight per piece', 'grams', false), col('stock', 'In stock', 'number'),
      col('threshold', 'Low-stock alert at', 'number', false), col('status', 'Status', 'text'), col('active', 'On sale', 'text'),
      col('value', "Metal value at today's rate (estimate)", 'money'),
    ],
    summaryKeys: ['stock', 'value'],
    load: () => stockSummary(),
  },
  {
    key: 'stock-movements', name: 'Stock movements', group: 'Stock', rowLabel: 'Movements',
    description: 'Every stock in and out: sales, cancellations, new stock, corrections and who made them.',
    columns: [
      col('date', 'Date and time', 'date'), col('type', 'In / out', 'text'), col('product', 'Product', 'text'),
      col('code', 'Code', 'text'), col('quantity', 'Pieces', 'number', false), col('reason', 'Reason', 'text'), col('by', 'By', 'text'),
    ],
    summaryKeys: [],
    load: (s, e) => repo.stockMovements(s, e),
  },
  {
    key: 'purchase-register', name: 'Purchase register', group: 'Purchases', rowLabel: 'Bills',
    description: 'Every supplier bill by bill date: supplier, GSTIN, pieces, grams, taxable value, GST (input credit) and whether it is paid.',
    columns: [
      col('date', 'Bill date', 'date'), col('supplier', 'Supplier', 'text'), col('gstin', 'Supplier GSTIN', 'text'),
      col('billNumber', 'Bill no.', 'text'), col('pieces', 'Pieces', 'number'), col('grams', 'Grams', 'grams'),
      col('taxable', 'Taxable value', 'money'), col('gst', 'GST', 'money'), col('total', 'Bill total', 'money'),
      col('paid', 'Paid', 'text'),
    ],
    summaryKeys: ['taxable', 'gst', 'total'],
    load: (_s, _e, range) => repo.purchaseRegister(range.from, range.to),
  },
  {
    key: 'activity', name: 'Daily activity', group: 'Daily', rowLabel: 'Activities',
    description: 'Everything that happened: orders, scheme enrolments and payments, rate changes, product edits, stock and new customers. The download has one tab each.',
    columns: [col('item', 'Activity', 'text'), col('count', 'Count', 'number', false), col('amount', 'Amount', 'money', false)],
    summaryKeys: [],
    load: async (_s, _e, range) =>
      (await activity.summaryRows(range)).map((r) => ({ item: r.Item, count: r.Count, amount: r['Amount (₹)'] })),
  },
];

const STATUS_LABEL = { OUT: 'Out of stock', LOW: 'Low', IN_STOCK: 'In stock' } as const;

async function stockSummary(): Promise<Row[]> {
  const [rows, silver, gold] = await Promise.all([
    repo.stock(),
    pricing.getCurrentRatePerGram('SILVER'),
    pricing.getCurrentRatePerGram('GOLD'),
  ]);
  return rows.map(({ material, active, ...r }) => {
    const metal = metalOf({ material });
    const rate = (metal === 'GOLD' ? gold : silver) ?? 0;
    const stock = Number(r.stock) || 0;
    const status = stock <= 0 ? 'OUT' : stock <= Number(r.threshold) ? 'LOW' : 'IN_STOCK';
    return {
      ...r,
      metal: metal === 'GOLD' ? 'Gold' : 'Silver',
      status: STATUS_LABEL[status],
      active: active ? 'Yes' : 'No',
      value: Math.round(Number(r.weight) * stock * rate * 100) / 100,
    };
  });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-12-07' → '07 Dec 2026'. */
const dayLabel = (day: string): string => `${day.slice(8, 10)} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nextDay = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RECIPIENTS = 20;
const NUMERIC: ColumnType[] = ['number', 'money', 'grams'];
const XLSX_FORMAT: Partial<Record<ColumnType, string>> = {
  money: '"₹"#,##0.00',
  grams: '#,##0.000',
  number: '#,##0',
  percent: '0.0"%"',
};

/** The owner's Reports menu: list, JSON preview, Excel download and share by email / WhatsApp. */
export class ReportService {
  public list() {
    return REPORTS.map(({ key, name, description, group }) => ({ key, name, description, group }));
  }

  private def(key: string): ReportDef {
    const def = REPORTS.find((r) => r.key === key);
    if (!def) throw new AppError(`Unknown report "${key}"`, 404);
    return def;
  }

  /** Same validation and IST-day defaults as the activity report (today, at most 366 days). */
  public resolveRange(from?: unknown, to?: unknown): Range {
    return activity.resolveRange(from, to);
  }

  public periodLabel(key: string, range: Range): string {
    if (this.def(key).snapshot) return `as on ${dayLabel(istDayKey())}`;
    return range.from === range.to ? dayLabel(range.from) : `${dayLabel(range.from)} to ${dayLabel(range.to)}`;
  }

  public async run(key: string, range: Range): Promise<ReportData> {
    const def = this.def(key);
    const rows = await def.load(istMidnightUtc(range.from), istMidnightUtc(nextDay(range.to)), range);
    const totals: Record<string, number> = {};
    for (const c of def.columns) {
      if (!NUMERIC.includes(c.type) || c.total === false) continue;
      totals[c.key] = Math.round(rows.reduce((t, r) => t + (Number(r[c.key]) || 0), 0) * 1000) / 1000;
    }
    const format = (c: ReportColumn) =>
      c.type === 'money' ? inr(totals[c.key]) : c.type === 'grams' ? `${totals[c.key].toLocaleString('en-IN')} g` : totals[c.key].toLocaleString('en-IN');
    const summary = [
      { label: def.snapshot ? 'As on' : 'Period', value: def.snapshot ? dayLabel(istDayKey()) : this.periodLabel(key, range) },
      { label: def.rowLabel, value: rows.length.toLocaleString('en-IN') },
      ...def.columns.filter((c) => def.summaryKeys.includes(c.key)).map((c) => ({ label: c.label, value: format(c) })),
    ];
    return { key, title: def.name, from: range.from, to: range.to, columns: def.columns, rows, totals, summary };
  }

  public filename(key: string, range: Range): string {
    const period = this.def(key).snapshot ? istDayKey() : range.from === range.to ? range.from : `${range.from}_to_${range.to}`;
    return `kv-${key}-${period}.xlsx`;
  }

  /** One sheet: title row, header, rows, totals row. `activity` keeps its multi-tab workbook. */
  public async download(key: string, range: Range): Promise<{ buffer: Buffer; filename: string; title: string }> {
    if (key === 'activity') {
      const { buffer } = await activity.build(range);
      return { buffer, filename: this.filename(key, range), title: this.def(key).name };
    }
    const report = await this.run(key, range);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'KV Silver Zone';
    const sheet = workbook.addWorksheet(report.title.slice(0, 31), { views: [{ state: 'frozen', ySplit: 2 }] });
    sheet.addRow([`KV Silver Zone — ${report.title} — ${this.periodLabel(key, range)}`]).font = { bold: true, size: 13 };
    sheet.addRow(report.columns.map((c) => c.label)).font = { bold: true };
    const excelValue = (c: ReportColumn, v: unknown) =>
      c.type === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)
        ? `${v.slice(8, 10)}-${v.slice(5, 7)}-${v.slice(0, 4)}${v.slice(10)}`
        : v ?? null;
    report.rows.forEach((r) => sheet.addRow(report.columns.map((c) => excelValue(c, r[c.key]))));
    if (report.rows.length === 0) sheet.addRow(['No entries in this period']);
    const totalRow = sheet.addRow(report.columns.map((c, i) => (i === 0 ? 'Total' : report.totals[c.key] ?? null)));
    totalRow.font = { bold: true };
    report.columns.forEach((c, i) => {
      const column = sheet.getColumn(i + 1);
      column.width = Math.min(Math.max(c.label.length + 4, c.type === 'text' ? 18 : 12), 45);
      if (XLSX_FORMAT[c.type]) column.numFmt = XLSX_FORMAT[c.type]!;
    });
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    return { buffer, filename: this.filename(key, range), title: report.title };
  }

  /**
   * Email (default: every active admin) or WhatsApp (default: the shop's admin number) the
   * Excel file. Each recipient is sent separately, so one bad address doesn't stop the rest.
   */
  public async share(key: string, range: Range, channel: unknown, recipients?: unknown): Promise<{ sentTo: string[]; failed: string[] }> {
    if (channel !== 'email' && channel !== 'whatsapp') throw new AppError("channel must be 'email' or 'whatsapp'", 400);
    let to: string[];
    if (recipients === undefined || recipients === null || (Array.isArray(recipients) && recipients.length === 0)) {
      to = channel === 'email' ? await new ActivityReportRepository().adminEmails() : [config.rateAlertRecipient];
    } else {
      if (!Array.isArray(recipients) || recipients.length > MAX_RECIPIENTS) {
        throw new AppError(`recipients must be a list of at most ${MAX_RECIPIENTS}`, 400);
      }
      to = recipients.map((r) => (channel === 'email' ? String(r).trim().toLowerCase() : toIndianMobile(r)));
      const bad = recipients.filter((_r, i) => (channel === 'email' ? !EMAIL.test(to[i]) : !isIndianMobile(to[i])));
      if (bad.length) {
        throw new AppError(
          channel === 'email' ? `Not a valid email address: ${bad.join(', ')}` : `Not a valid 10-digit Indian mobile number: ${bad.join(', ')}`,
          400,
        );
      }
      to = Array.from(new Set(to));
    }
    if (to.length === 0) throw new AppError('No recipients: add an email address', 400);

    const { buffer, filename, title } = await this.download(key, range);
    const period = this.periodLabel(key, range);
    const sentTo: string[] = [];
    const failed: string[] = [];
    for (const recipient of to) {
      let ok = false;
      if (channel === 'email') {
        try {
          // eslint-disable-next-line no-await-in-loop
          await sendEmail({
            to: [{ email: recipient }],
            subject: `KV Silver Zone — ${title} — ${period}`,
            textContent: `Please find the ${title} report for ${period} attached as an Excel file.\n\nKV Silver Zone`,
            attachments: [{ name: filename, content: buffer.toString('base64') }],
          });
          ok = true;
        } catch (error) {
          Logger.error(`[reports] email ${key} to ${recipient} failed: ${String(error)}`);
        }
      } else {
        // eslint-disable-next-line no-await-in-loop
        const result = await sendDocument(buffer, filename, {
          to: recipient,
          template: 'reportDocument',
          params: [title, period],
          caption: `KV Silver Zone — ${title} — ${period}`,
          kind: `report_${key}`,
        });
        ok = result.sent;
      }
      (ok ? sentTo : failed).push(recipient);
    }
    return { sentTo, failed };
  }
}
