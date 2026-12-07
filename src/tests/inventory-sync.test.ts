import request from 'supertest';
import * as pool from '../infrastructure/postgres/pool';
import { ProductService } from '../services/product.service';
import { ProductRepository } from '../repositories/product.repository';
import { OrderService } from '../services/order.service';
import { OrderRepository } from '../repositories/order.repository';
import { InventoryRepository } from '../repositories/inventory.repository';

jest.mock('../middlewares/auth.middleware', () => ({
  protect: (_req: unknown, _res: unknown, next: () => void) => next(),
  admin: (_req: unknown, _res: unknown, next: () => void) => next(),
  adminOrStaff: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../services/customerNotifications', () => ({
  notifyOrderStatus: jest.fn(),
  notifyOrderPlaced: jest.fn(),
}));

import app from '../app';

describe('inventory sync', () => {
  afterEach(() => jest.restoreAllMocks());

  /** Runs withTransaction callbacks against a client that records every statement. */
  const mockTransaction = (currentStock: number | null) => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    jest.spyOn(pool, 'withTransaction').mockImplementation(async (work: any) =>
      work({
        query: async (sql: string, params: unknown[] = []) => {
          statements.push({ sql, params });
          if (/FOR UPDATE/.test(sql)) {
            return currentStock === null ? { rows: [], rowCount: 0 } : { rows: [{ current_stock: currentStock }], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
      }),
    );
    return statements;
  };

  it('editing a product quantity sets inventory (mirrored to products) and logs the difference', async () => {
    jest.spyOn(ProductRepository.prototype, 'update').mockResolvedValue({ _id: '7', quantity: 3 } as never);
    const statements = mockTransaction(5);

    await new ProductService().updateProduct('7', { quantity: 3 }, '9');

    const write = statements.find((s) => /INSERT INTO inventory \(/.test(s.sql))!;
    expect(write.sql).toMatch(/UPDATE products p SET quantity = inv.current_stock/);
    expect(write.params).toEqual(['7', 3]);
    const ledger = statements.find((s) => /INSERT INTO inventory_transactions/.test(s.sql))!;
    expect(ledger.params).toEqual(['OUT', '7', 2, 'Stock edited on product', '9']);
  });

  it('an unchanged quantity writes no ledger row; a product update without quantity skips inventory', async () => {
    jest.spyOn(ProductRepository.prototype, 'update').mockResolvedValue({ _id: '7' } as never);
    const statements = mockTransaction(4);
    await new ProductService().updateProduct('7', { quantity: 4 }, '9');
    expect(statements.some((s) => /inventory_transactions/.test(s.sql))).toBe(false);

    const setStock = jest.spyOn(InventoryRepository.prototype, 'setStock');
    await new ProductService().updateProduct('7', { name: 'Anklet' }, '9');
    expect(setStock).not.toHaveBeenCalled();
  });

  it('a new product gets an "Opening stock" IN row for its starting quantity', async () => {
    jest.spyOn(ProductRepository.prototype, 'create').mockResolvedValue({ _id: '8', quantity: 6 } as never);
    const statements = mockTransaction(null);

    await new ProductService().createProduct({ name: 'Ring', category: 'Jewellery', weightGm: 5, price: 900, quantity: 6, image: 'data:x' }, '9');

    const ledger = statements.find((s) => /INSERT INTO inventory_transactions/.test(s.sql))!;
    expect(ledger.params).toEqual(['IN', '8', 6, 'Opening stock', '9']);
  });

  describe('order cancellation', () => {
    const order = {
      _id: '50',
      invoiceNumber: 'INV-2026-000050',
      status: 'Cancelled',
      items: [
        { productId: '7', quantity: 2, isGiftVoucher: false },
        { productId: null, quantity: 1, isGiftVoucher: true },
      ],
    };

    it('restocks once, even when cancelled twice', async () => {
      jest
        .spyOn(OrderRepository.prototype, 'updateStatus')
        .mockResolvedValueOnce({ order, previousStatus: 'Processing' } as never)
        .mockResolvedValueOnce({ order, previousStatus: 'Cancelled' } as never);
      const restock = jest.spyOn(InventoryRepository.prototype, 'restock').mockResolvedValue(undefined);

      await new OrderService().updateOrderStatus('50', 'Cancelled', '1');
      await new OrderService().updateOrderStatus('50', 'Cancelled', '1');

      expect(restock).toHaveBeenCalledTimes(1);
      expect(restock).toHaveBeenCalledWith([{ productId: '7', quantity: 2 }], 'Order cancelled INV-2026-000050', '1');
    });

    it('refuses to reopen a cancelled order', async () => {
      jest.spyOn(OrderRepository.prototype, 'updateStatus').mockResolvedValue(null);
      jest.spyOn(OrderRepository.prototype, 'findById').mockResolvedValue(order as never);
      await expect(new OrderService().updateOrderStatus('50', 'Processing', '1')).rejects.toMatchObject({ statusCode: 400 });
    });

    it('reads the replaced status under a row lock and never reopens a cancelled order in SQL', async () => {
      const one = jest.spyOn(pool, 'queryOne').mockResolvedValueOnce({ previous_status: 'Pending' } as never).mockResolvedValue(null);
      await new OrderRepository().updateStatus('50', 'Cancelled');
      const [sql, params] = one.mock.calls[0];
      expect(sql).toMatch(/FOR UPDATE/);
      expect(sql).toMatch(/old.status <> 'Cancelled' OR \$2 = 'Cancelled'/);
      expect(params).toEqual(['50', 'Cancelled']);
    });

    it('restock adds the quantity back and writes an IN row in one transaction', async () => {
      const statements = mockTransaction(0);
      await new InventoryRepository().restock([{ productId: '7', quantity: 2 }], 'Order cancelled INV-1', '1');
      expect(statements[0].sql).toMatch(/current_stock = inventory.current_stock \+ EXCLUDED.current_stock/);
      expect(statements[1].params).toEqual(['7', 2, 'Order cancelled INV-1', '1']);
    });
  });

  it('GET /admin/inventory/stock lists every product with its stock status', async () => {
    jest.spyOn(pool, 'queryRows').mockResolvedValue([
      { id: '7', name: 'Anklet', product_group_code: 'ANK1', category: 'Jewellery', weight: 12.5, is_active: true, current_stock: 2, threshold: 5, last_movement_at: new Date('2026-12-07T04:30:00Z') },
      { id: '8', name: 'Coin', product_group_code: 'C10', category: 'Coins', weight: 10, is_active: false, current_stock: 0, threshold: 5, last_movement_at: null },
      { id: '9', name: 'Ring', product_group_code: 'R1', category: 'Jewellery', weight: 4, is_active: true, current_stock: 9, threshold: 5, last_movement_at: null },
    ] as never);

    const res = await request(app).get('/api/v1/admin/inventory/stock');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('success');
    expect(res.body.data[0]).toEqual({
      productId: '7', name: 'Anklet', code: 'ANK1', category: 'Jewellery', weight: 12.5, isActive: true,
      currentStock: 2, threshold: 5, status: 'LOW', lastMovementAt: '2026-12-07T04:30:00.000Z',
    });
    expect(res.body.data.map((r: any) => r.status)).toEqual(['LOW', 'OUT', 'IN_STOCK']);
  });
});
