import ExcelJS from 'exceljs';
import { ActivityReportRepository, ReportRows } from '../repositories/activityReport.repository';
import { AppError } from '../utils/appError';
import { istDayKey, istMidnightUtc } from '../utils/time';
import { sendEmail } from '../utils/email';
import { sendAdminDocument } from '../utils/whatsapp';
import Logger from '../utils/logger';

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

/** The day after `dayKey`, as a day key (UTC arithmetic on a date-only value, so no TZ drift). */
const nextDay = (dayKey: string): string => {
  const d = new Date(`${dayKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/**
 * Admin activity report (business item 16): every order (website, app, in-store), line item,
 * scheme enrolment, scheme payment, scheme change, rate change, product change, stock movement
 * and new customer in an IST date range, one tab each, plus a summary tab. Sent to admins daily.
 */
export class ActivityReportService {
  private repository = new ActivityReportRepository();

  /** Validates an inclusive IST day range; defaults to today. */
  public resolveRange(from?: unknown, to?: unknown): { from: string; to: string } {
    const today = istDayKey();
    const start = from ? String(from) : today;
    const end = to ? String(to) : start;
    if (!DAY_KEY.test(start) || !DAY_KEY.test(end)) throw new AppError('from and to must be YYYY-MM-DD dates', 400);
    if (end < start) throw new AppError('to must not be before from', 400);
    const days = (istMidnightUtc(end).getTime() - istMidnightUtc(start).getTime()) / 86_400_000 + 1;
    if (days > MAX_DAYS) throw new AppError(`The report covers at most ${MAX_DAYS} days`, 400);
    return { from: start, to: end };
  }

  /** The Summary tab on its own: what the Reports menu shows for the `activity` key. */
  public async summaryRows(range: { from: string; to: string }): Promise<ReportRows> {
    return (await this.gather(range)).summaryRows;
  }

  public async build(range: { from: string; to: string }): Promise<{ buffer: Buffer; filename: string; summary: string }> {
    const { summaryRows, orders, items, enrolments, payments, schemeChanges, rates, products, stock, customers } =
      await this.gather(range);
    const sum = (rows: ReportRows, key: string) => rows.reduce((t, row) => t + (Number(row[key]) || 0), 0);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'KV Silver Zone';
    const addSheet = (name: string, rows: ReportRows) => {
      const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      const headers = rows.length ? Object.keys(rows[0]) : ['No entries in this period'];
      sheet.columns = headers.map((h) => ({ header: h, key: h, width: Math.min(Math.max(h.length + 4, 12), 40) }));
      sheet.getRow(1).font = { bold: true };
      rows.forEach((row) => sheet.addRow(row));
    };
    addSheet('Summary', summaryRows);
    addSheet('Orders', orders);
    addSheet('Order items', items);
    addSheet('Scheme enrolments', enrolments);
    addSheet('Scheme payments', payments);
    addSheet('Scheme changes', schemeChanges);
    addSheet('Rate changes', rates);
    addSheet('Products', products);
    addSheet('Stock movements', stock);
    addSheet('New customers', customers);

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const period = range.from === range.to ? range.from : `${range.from}_to_${range.to}`;
    const summary =
      `KV Silver Zone activity ${period.replace('_to_', ' to ')}: ${orders.length} orders ` +
      `(₹${sum(orders, 'Grand total').toLocaleString('en-IN')}), ${payments.length} scheme payments ` +
      `(₹${sum(payments, 'Amount').toLocaleString('en-IN')}), ${enrolments.length} enrolments.`;
    return { buffer, filename: `kv-activity-${period}.xlsx`, summary };
  }

  private async gather(range: { from: string; to: string }) {
    const start = istMidnightUtc(range.from);
    const end = istMidnightUtc(nextDay(range.to));
    const r = this.repository;
    const [orders, items, enrolments, payments, schemeChanges, rates, products, stock, customers] = await Promise.all([
      r.orders(start, end),
      r.orderItems(start, end),
      r.schemeEnrolments(start, end),
      r.schemePayments(start, end),
      r.schemeChanges(start, end),
      r.rateChanges(start, end),
      r.productChanges(start, end),
      r.stockMovements(start, end),
      r.newCustomers(start, end),
    ]);

    const sum = (rows: ReportRows, key: string) => rows.reduce((t, row) => t + (Number(row[key]) || 0), 0);
    const by = (via: string) => orders.filter((o) => o['Placed via'] === via);
    const summaryRows: ReportRows = [
      { Item: 'Website orders', Count: by('Website').length, 'Amount (₹)': sum(by('Website'), 'Grand total') },
      { Item: 'App orders', Count: by('App').length, 'Amount (₹)': sum(by('App'), 'Grand total') },
      { Item: 'Online orders (source not recorded)', Count: by('Online').length, 'Amount (₹)': sum(by('Online'), 'Grand total') },
      { Item: 'In-store sales', Count: by('In-store').length, 'Amount (₹)': sum(by('In-store'), 'Grand total') },
      { Item: 'Scheme enrolments', Count: enrolments.length, 'Amount (₹)': null },
      { Item: 'Scheme payments', Count: payments.length, 'Amount (₹)': sum(payments, 'Amount') },
      { Item: 'Scheme changes', Count: schemeChanges.length, 'Amount (₹)': null },
      { Item: 'Rate changes', Count: rates.length, 'Amount (₹)': null },
      { Item: 'Products added / edited', Count: products.length, 'Amount (₹)': null },
      { Item: 'Stock movements', Count: stock.length, 'Amount (₹)': null },
      { Item: 'New customers', Count: customers.length, 'Amount (₹)': null },
    ];
    return { summaryRows, orders, items, enrolments, payments, schemeChanges, rates, products, stock, customers };
  }

  /** Builds the report and sends it to every admin's email and the admin WhatsApp number. */
  public async send(range: { from: string; to: string }): Promise<{ emailedTo: string[]; whatsappSent: boolean; summary: string }> {
    const { buffer, filename, summary } = await this.build(range);
    const emails = await this.repository.adminEmails();
    let emailedTo: string[] = [];
    if (emails.length > 0) {
      try {
        await sendEmail({
          to: emails.map((email) => ({ email })),
          subject: `KV Silver Zone activity report — ${filename.replace(/^kv-activity-|\.xlsx$/g, '').replace('_to_', ' to ')}`,
          textContent: `${summary}\n\nThe full report is attached as an Excel workbook, one tab per activity.`,
          attachments: [{ name: filename, content: buffer.toString('base64') }],
        });
        emailedTo = emails;
      } catch (error) {
        Logger.error(`[activity-report] email failed: ${String(error)}`);
      }
    }
    const whatsapp = await sendAdminDocument(buffer, filename, summary, 'admin_activity_report');
    return { emailedTo, whatsappSent: whatsapp.sent, summary };
  }

  /** The 9 PM job: today's activity. */
  public async sendDaily(now: Date = new Date()): Promise<void> {
    const day = istDayKey(now);
    const result = await this.send({ from: day, to: day });
    Logger.info(`[activity-report] ${day}: emailed ${result.emailedTo.length}, WhatsApp ${result.whatsappSent ? 'sent' : 'not sent'}`);
  }
}
