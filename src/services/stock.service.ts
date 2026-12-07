import { InventoryRepository } from '../repositories/inventory.repository';
import { PricedLineItem } from './pricing.service';
import { AppError } from '../utils/appError';
import Logger from '../utils/logger';
import { IOrder } from '../domain/order';

/**
 * Enforces product stock at order creation (I9). The `Inventory.currentStock`
 * collection is the single source of truth for stock; it is lazily seeded from
 * the product's listed quantity the first time a product is checked out.
 * Decrements are atomic and conditional, so concurrent checkouts cannot
 * oversell; a partial reservation is rolled back on the first failure.
 */
export class StockService {
  private inventoryRepository: InventoryRepository;

  constructor() {
    this.inventoryRepository = new InventoryRepository();
  }

  /**
   * Reserve (decrement) stock for every physical line item. Throws AppError 409
   * with the offending product name if any item is unavailable, after rolling
   * back any items already decremented in this call. The ledger rows are written
   * by `recordSale` once the order (and so its invoice number) exists.
   */
  public async reserveForOrder(items: PricedLineItem[]): Promise<void> {
    const physicalItems = items.filter((i) => !i.isGiftVoucher);
    const reserved: Array<{ productId: string; qty: number }> = [];

    for (const item of physicalItems) {
      // Lazy-seed the inventory doc from the product's listed quantity so legacy
      // products (created before inventory tracking) can still be sold.
      await this.inventoryRepository.ensureStock(item.product, item.stockAvailable ?? 0);

      const ok = await this.inventoryRepository.decrementStockAtomic(item.product, item.quantity);
      if (!ok) {
        await this.rollback(reserved);
        throw new AppError(
          `${item.name} is out of stock or the requested quantity is unavailable`,
          409,
        );
      }
      reserved.push({ productId: item.product, qty: item.quantity });
    }
  }

  /**
   * Best-effort OUT ledger rows for a sale whose stock `reserveForOrder` already took, e.g.
   * reason "Online order INV-…". Never throws: a log write must not fail a placed order.
   */
  public async recordSale(items: PricedLineItem[], userId: string, reason: string): Promise<void> {
    for (const item of items.filter((i) => !i.isGiftVoucher)) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await this.inventoryRepository.createTransaction({
          type: 'OUT',
          productId: item.product,
          quantity: item.quantity,
          reason,
          performedBy: userId,
        });
      } catch (error) {
        Logger.error(
          `Inventory ledger write failed for ${item.product}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * A cancelled order's physical items go back into stock with IN rows
   * "Order cancelled INV-…". The caller guarantees this runs once per cancellation.
   */
  public async restockCancelledOrder(order: IOrder, performedBy: string): Promise<void> {
    const items = (order.items ?? [])
      .filter((i) => !i.isGiftVoucher && i.productId)
      .map((i) => ({ productId: String(i.productId), quantity: Number(i.quantity) || 0 }));
    await this.inventoryRepository.restock(items, `Order cancelled ${order.invoiceNumber || `#${order._id}`}`, performedBy);
  }

  /**
   * Release previously-reserved stock (e.g. when order persistence fails after
   * a successful reservation). Public compensation counterpart to reserveForOrder.
   */
  public async releaseForOrder(items: PricedLineItem[], _userId: string): Promise<void> {
    const reserved = items
      .filter((i) => !i.isGiftVoucher)
      .map((i) => ({ productId: i.product, qty: i.quantity }));
    await this.rollback(reserved);
  }

  private async rollback(reserved: Array<{ productId: string; qty: number }>): Promise<void> {
    for (const r of reserved) {
      try {
        await this.inventoryRepository.incrementStock(r.productId, r.qty);
      } catch (error) {
        Logger.error(
          `Stock rollback failed for ${r.productId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
