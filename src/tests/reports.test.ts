import request from 'supertest';
import ExcelJS from 'exceljs';
import * as pool from '../infrastructure/postgres/pool';
import * as whatsapp from '../utils/whatsapp';
import * as email from '../utils/email';
import { ActivityReportRepository } from '../repositories/activityReport.repository';
import { ReportService } from '../services/report.service';
import { ActivityReportService } from '../services/activityReport.service';

jest.mock('../middlewares/auth.middleware', () => ({
  protect: (_req: unknown, _res: unknown, next: () => void) => next(),
  admin: (_req: unknown, _res: unknown, next: () => void) => next(),
  adminOrStaff: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import app from '../app';

const DAY = [{ date: '2026-12-07', orders: 2, items: 3, subtotal: 4500, discount: 100, gst: 132, delivery: 0, total: 4532, website: 0, app: 2987, inStore: 1545 }];

describe('owner reports', () => {
  afterEach(() => jest.restoreAllMocks());

  it('GET /admin/reports lists every report with key, name, description and group', async () => {
    const res = await request(app).get('/api/v1/admin/reports');
    expect(res.status).toBe(200);
    const keys = res.body.data.map((r: any) => r.key);
    expect(keys).toEqual(expect.arrayContaining([
      'sales-summary', 'sales-by-product', 'sales-by-category', 'sales-by-channel', 'gst-summary', 'top-customers',
      'staff-sales', 'scheme-collections', 'scheme-active', 'stock-summary', 'stock-movements', 'coupon-usage', 'activity',
    ]));
    res.body.data.forEach((r: any) => expect(Object.keys(r).sort()).toEqual(['description', 'group', 'key', 'name']));
  });

  it('GET /admin/reports/sales-summary queries the IST day window and returns columns, rows, totals and summary', async () => {
    const rows = jest.spyOn(pool, 'queryRows').mockResolvedValue(DAY as never);

    const res = await request(app).get('/api/v1/admin/reports/sales-summary?from=2026-12-07&to=2026-12-07');

    expect(res.status).toBe(200);
    const [sql, params] = rows.mock.calls[0];
    expect(params).toEqual([new Date('2026-12-06T18:30:00Z'), new Date('2026-12-07T18:30:00Z')]);
    expect(sql).toMatch(/o.status <> 'Cancelled'/);
    const data = res.body.data;
    expect(data).toMatchObject({ key: 'sales-summary', title: 'Daily sales', from: '2026-12-07', to: '2026-12-07', rows: DAY });
    expect(data.columns[0]).toEqual({ key: 'date', label: 'Date', type: 'date' });
    expect(data.totals).toMatchObject({ orders: 2, total: 4532, inStore: 1545 });
    expect(data.summary).toEqual(expect.arrayContaining([{ label: 'Total sales', value: '₹4,532.00' }, { label: 'Period', value: '07 Dec 2026' }]));
  });

  it('rejects an unknown report and a bad range', async () => {
    expect((await request(app).get('/api/v1/admin/reports/nope')).status).toBe(404);
    expect((await request(app).get('/api/v1/admin/reports/sales-summary?from=2026-12-07&to=2026-12-01')).status).toBe(400);
  });

  it('GET /admin/reports/:key/download returns one titled sheet with a totals row', async () => {
    jest.spyOn(pool, 'queryRows').mockResolvedValue(DAY as never);

    const res = await request(app)
      .get('/api/v1/admin/reports/sales-summary/download?from=2026-12-01&to=2026-12-07')
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers['content-disposition']).toBe('attachment; filename="kv-sales-summary-2026-12-01_to_2026-12-07.xlsx"');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    const sheet = workbook.worksheets[0];
    expect(String(sheet.getRow(1).getCell(1).value)).toContain('Daily sales — 01 Dec 2026 to 07 Dec 2026');
    expect(sheet.getRow(2).getCell(1).value).toBe('Date');
    expect(sheet.getRow(3).getCell(1).value).toBe('07-12-2026');
    expect(sheet.getRow(4).getCell(1).value).toBe('Total');
    expect(sheet.getRow(4).getCell(8).value).toBe(4532);
  });

  it('share defaults: email to every admin, WhatsApp to the shop number via kv_report_document', async () => {
    jest.spyOn(pool, 'queryRows').mockResolvedValue(DAY as never);
    jest.spyOn(ActivityReportRepository.prototype, 'adminEmails').mockResolvedValue(['owner@example.com', 'bad@example.com']);
    const mail = jest.spyOn(email, 'sendEmail').mockImplementation(async (input) => {
      if (input.to[0].email === 'bad@example.com') throw new Error('rejected');
      return { messageId: 'm' };
    });
    const doc = jest.spyOn(whatsapp, 'sendDocument').mockResolvedValue({ sent: true });

    const viaEmail = await request(app).post('/api/v1/admin/reports/sales-summary/share').send({ from: '2026-12-07', to: '2026-12-07', channel: 'email' });
    expect(viaEmail.body.data).toEqual({ sentTo: ['owner@example.com'], failed: ['bad@example.com'] });
    expect(mail.mock.calls[0][0].attachments?.[0].name).toBe('kv-sales-summary-2026-12-07.xlsx');

    const viaWhatsApp = await request(app).post('/api/v1/admin/reports/sales-summary/share').send({ from: '2026-12-07', channel: 'whatsapp' });
    expect(viaWhatsApp.body.data.sentTo).toHaveLength(1);
    expect(doc).toHaveBeenCalledWith(expect.any(Buffer), 'kv-sales-summary-2026-12-07.xlsx', expect.objectContaining({
      template: 'reportDocument', params: ['Daily sales', '07 Dec 2026'],
    }));
  });

  it('/admin/reports/activity: the old browser link still downloads the workbook, API calls get JSON', async () => {
    jest.spyOn(ActivityReportService.prototype, 'build').mockResolvedValue({ buffer: Buffer.from('x'), filename: 'kv-activity-2026-12-07.xlsx', summary: '' });
    jest.spyOn(ActivityReportService.prototype, 'summaryRows').mockResolvedValue([{ Item: 'App orders', Count: 1, 'Amount (₹)': 2500 }]);

    const link = await request(app).get('/api/v1/admin/reports/activity?from=2026-12-07').set('Accept', 'text/html,*/*;q=0.8');
    expect(link.headers['content-disposition']).toContain('kv-activity-2026-12-07.xlsx');

    const api = await request(app).get('/api/v1/admin/reports/activity?from=2026-12-07').set('Accept', '*/*');
    expect(api.body.data.rows).toEqual([{ item: 'App orders', count: 1, amount: 2500 }]);
  });

  it('share validates given recipients', async () => {
    const service = new ReportService();
    await expect(service.share('sales-summary', { from: '2026-12-07', to: '2026-12-07' }, 'whatsapp', ['12345'])).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.share('sales-summary', { from: '2026-12-07', to: '2026-12-07' }, 'email', ['not-an-email'])).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.share('sales-summary', { from: '2026-12-07', to: '2026-12-07' }, 'sms')).rejects.toMatchObject({ statusCode: 400 });
  });
});
