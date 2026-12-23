import { PurchaseRepository, NewPurchaseBill } from '../repositories/purchase.repository';
import { ProductRepository } from '../repositories/product.repository';
import { AppError } from '../utils/appError';
import { istDayKey } from '../utils/time';

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const text = (v: unknown, max: number) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

/**
 * Purchase bills (stock bought from suppliers): the buy side of the books, next to the sales
 * invoices. Recording a bill adds each product line's quantity to stock with a ledger row
 * "Purchase bill <no> — <supplier>", so inventory movement traces back to the supplier's bill.
 * Amounts are the supplier's figures (taxable value per line + GST %); totals are computed here.
 */
export class PurchaseService {
  private purchases = new PurchaseRepository();
  private products = new ProductRepository();

  /** Validates and prices a bill from the admin form (or the new-product form). */
  public async validate(input: any, createdBy: string, opts: { addStock: boolean } = { addStock: true }): Promise<NewPurchaseBill> {
    const supplierName = text(input?.supplier?.name ?? input?.supplierName, 200);
    if (supplierName.length < 2) throw new AppError('Enter the supplier name', 400);
    const gstinRaw = text(input?.supplier?.gstin ?? input?.supplierGstin, 15).toUpperCase().replace(/\s/g, '');
    if (gstinRaw && !GSTIN.test(gstinRaw)) throw new AppError('Supplier GSTIN is not valid (15 characters, e.g. 33ABCDE1234F1Z5)', 400);

    const billNumber = text(input?.billNumber, 100);
    if (!billNumber) throw new AppError('Enter the supplier\'s bill number', 400);
    const billDate = String(input?.billDate ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate) || Number.isNaN(Date.parse(billDate))) {
      throw new AppError('Enter the bill date', 400);
    }
    if (billDate > istDayKey(new Date())) throw new AppError('The bill date cannot be in the future', 400);
    if (await this.purchases.existsForSupplier(supplierName, billNumber)) {
      throw new AppError(`Bill ${billNumber} from ${supplierName} is already recorded`, 409);
    }

    const rawItems: any[] = Array.isArray(input?.items) ? input.items : [];
    if (rawItems.length === 0) throw new AppError('Add at least one item to the bill', 400);
    if (rawItems.length > 200) throw new AppError('A bill can have at most 200 lines', 400);

    const items: NewPurchaseBill['items'] = [];
    for (const [index, raw] of rawItems.entries()) {
      const line = `Line ${index + 1}`;
      const productId = raw?.productId ? String(raw.productId) : null;
      let description = text(raw?.description, 300);
      if (productId) {
        // eslint-disable-next-line no-await-in-loop
        const product = await this.products.findById(productId);
        if (!product) throw new AppError(`${line}: product not found`, 400);
        description = description || product.name;
      }
      if (!description) throw new AppError(`${line}: pick a product or describe the item`, 400);
      const quantity = Number(raw?.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) throw new AppError(`${line}: quantity must be a whole number of at least 1`, 400);
      const weight = Number(raw?.weight ?? 0);
      const ratePerGram = Number(raw?.ratePerGram ?? 0);
      const amount = Number(raw?.amount);
      const gstPercent = Number(raw?.gstPercent ?? 0);
      if (!Number.isFinite(weight) || weight < 0) throw new AppError(`${line}: weight cannot be negative`, 400);
      if (!Number.isFinite(ratePerGram) || ratePerGram < 0) throw new AppError(`${line}: rate cannot be negative`, 400);
      if (!Number.isFinite(amount) || amount < 0) throw new AppError(`${line}: enter the amount (before GST)`, 400);
      if (!Number.isFinite(gstPercent) || gstPercent < 0 || gstPercent > 28) throw new AppError(`${line}: GST % must be between 0 and 28`, 400);
      items.push({
        productId,
        description,
        quantity,
        weight: round3(weight),
        ratePerGram: round2(ratePerGram),
        amount: round2(amount),
        gstPercent,
        gstAmount: round2((amount * gstPercent) / 100),
      });
    }

    const subtotal = round2(items.reduce((s, i) => s + i.amount, 0));
    const taxAmount = round2(items.reduce((s, i) => s + i.gstAmount, 0));
    return {
      supplier: {
        name: supplierName,
        gstin: gstinRaw || null,
        phone: text(input?.supplier?.phone, 20) || null,
        address: text(input?.supplier?.address, 500) || null,
      },
      billNumber,
      billDate,
      subtotal,
      taxAmount,
      total: round2(subtotal + taxAmount),
      paymentStatus: input?.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID',
      notes: text(input?.notes, 1000) || null,
      createdBy,
      items,
      addStock: opts.addStock,
    };
  }

  public async create(input: any, createdBy: string) {
    return this.purchases.create(await this.validate(input, createdBy));
  }

  /** Record an already-validated bill (the new-product form validates before creating the product). */
  public record(bill: NewPurchaseBill) {
    return this.purchases.create(bill);
  }

  public list(filters: { from?: string; to?: string; supplierId?: string }) {
    return this.purchases.findAll(filters);
  }

  public async get(id: string) {
    const bill = await this.purchases.findById(id);
    if (!bill) throw new AppError('Purchase bill not found', 404);
    return bill;
  }

  public async update(id: string, data: any) {
    const paymentStatus = data?.paymentStatus === undefined ? undefined : data.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID';
    const notes = data?.notes === undefined ? undefined : text(data.notes, 1000) || null;
    const bill = await this.purchases.update(id, { paymentStatus, notes });
    if (!bill) throw new AppError('Purchase bill not found', 404);
    return bill;
  }

  public suppliers() {
    return this.purchases.findSuppliers();
  }
}
