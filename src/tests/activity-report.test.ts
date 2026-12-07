import ExcelJS from 'exceljs';
import { ActivityReportService } from '../services/activityReport.service';
import { ActivityReportRepository } from '../repositories/activityReport.repository';
import * as whatsapp from '../utils/whatsapp';
import * as email from '../utils/email';

describe('ActivityReportService', () => {
  afterEach(() => jest.restoreAllMocks());

  const stubRepository = () => {
    const empty = jest.fn().mockResolvedValue([]);
    for (const m of ['orderItems', 'schemeEnrolments', 'schemeChanges', 'rateChanges', 'productChanges', 'stockMovements', 'newCustomers'] as const) {
      jest.spyOn(ActivityReportRepository.prototype, m).mockImplementation(empty);
    }
    const orders = jest.spyOn(ActivityReportRepository.prototype, 'orders').mockResolvedValue([
      { Invoice: 'INV-1', 'Placed via': 'Website', 'Grand total': 1000 },
      { Invoice: 'INV-2', 'Placed via': 'App', 'Grand total': 2500 },
      { Invoice: 'INV-3', 'Placed via': 'In-store', 'Grand total': 400 },
    ]);
    jest.spyOn(ActivityReportRepository.prototype, 'schemePayments').mockResolvedValue([{ Receipt: '9', Amount: 3000 }]);
    return { orders };
  };

  it('validates the date range', () => {
    const service = new ActivityReportService();
    expect(service.resolveRange('2026-12-01', '2026-12-07')).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(service.resolveRange('2026-12-01')).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    expect(() => service.resolveRange('2026-12-07', '2026-12-01')).toThrow(/before/);
    expect(() => service.resolveRange('07-12-2026')).toThrow(/YYYY-MM-DD/);
    expect(() => service.resolveRange('2024-01-01', '2026-12-01')).toThrow(/at most/);
  });

  it('builds one tab per activity with a summary split by where orders were placed', async () => {
    const { orders } = stubRepository();
    const { buffer, filename, summary } = await new ActivityReportService().build({ from: '2026-12-07', to: '2026-12-07' });

    // The IST day 2026-12-07 is [2026-12-06T18:30Z, 2026-12-07T18:30Z).
    expect(orders).toHaveBeenCalledWith(new Date('2026-12-06T18:30:00Z'), new Date('2026-12-07T18:30:00Z'));
    expect(filename).toBe('kv-activity-2026-12-07.xlsx');
    expect(summary).toContain('3 orders');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as never);
    expect(workbook.worksheets.map((w) => w.name)).toEqual([
      'Summary', 'Orders', 'Order items', 'Scheme enrolments', 'Scheme payments', 'Scheme changes',
      'Rate changes', 'Products', 'Stock movements', 'New customers',
    ]);
    const summarySheet = workbook.getWorksheet('Summary')!;
    expect(summarySheet.getRow(2).values).toEqual([undefined, 'Website orders', 1, 1000]);
    expect(summarySheet.getRow(3).values).toEqual([undefined, 'App orders', 1, 2500]);
    expect(workbook.getWorksheet('Order items')!.getRow(1).getCell(1).value).toBe('No entries in this period');
  });

  it('emails every admin and WhatsApps the workbook', async () => {
    stubRepository();
    jest.spyOn(ActivityReportRepository.prototype, 'adminEmails').mockResolvedValue(['owner@example.com']);
    const mail = jest.spyOn(email, 'sendEmail').mockResolvedValue({ messageId: 'm1' });
    const doc = jest.spyOn(whatsapp, 'sendAdminDocument').mockResolvedValue({ sent: true });

    const result = await new ActivityReportService().send({ from: '2026-12-07', to: '2026-12-07' });

    expect(result).toEqual(expect.objectContaining({ emailedTo: ['owner@example.com'], whatsappSent: true }));
    expect(mail.mock.calls[0][0].attachments?.[0].name).toBe('kv-activity-2026-12-07.xlsx');
    expect(doc).toHaveBeenCalledWith(expect.any(Buffer), 'kv-activity-2026-12-07.xlsx', expect.any(String), 'admin_activity_report');
  });
});
