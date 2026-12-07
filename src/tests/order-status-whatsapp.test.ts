import { OrderService } from '../services/order.service';
import { OrderRepository } from '../repositories/order.repository';
import { InventoryRepository } from '../repositories/inventory.repository';
import { sendOrderStatusMessage } from '../utils/whatsapp';
import { WHATSAPP_TEMPLATES } from '../utils/whatsappTemplates';

jest.mock('../services/customerNotifications', () => ({ notifyOrderStatus: jest.fn(), notifyOrderPlaced: jest.fn() }));
jest.mock('../utils/whatsapp', () => ({
  ...jest.requireActual('../utils/whatsapp'),
  sendOrderStatusMessage: jest.fn().mockResolvedValue({ sent: true }),
}));

const order = (over: Record<string, unknown> = {}) => ({
  _id: '50',
  invoiceNumber: 'INV-2026-000050',
  channel: 'ONLINE',
  status: 'Shipped',
  items: [],
  shippingAddress: { phone: '9876543210' },
  ...over,
});

describe('order status WhatsApp', () => {
  const send = sendOrderStatusMessage as jest.Mock;
  beforeEach(() => {
    send.mockClear();
    jest.spyOn(InventoryRepository.prototype, 'restock').mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('messages the customer when an online order changes status', async () => {
    jest.spyOn(OrderRepository.prototype, 'updateStatus').mockResolvedValue({ order: order(), previousStatus: 'Pending' } as never);
    await new OrderService().updateOrderStatus('50', 'Shipped', '1');
    expect(send).toHaveBeenCalledWith('9876543210', { status: 'Shipped', invoiceNumber: 'INV-2026-000050', orderId: '50' });
  });

  it('stays quiet when the status did not change, for in-store sales, and without a phone', async () => {
    const update = jest.spyOn(OrderRepository.prototype, 'updateStatus');
    update.mockResolvedValueOnce({ order: order(), previousStatus: 'Shipped' } as never);
    update.mockResolvedValueOnce({ order: order({ channel: 'OFFLINE', status: 'Cancelled' }), previousStatus: 'Delivered' } as never);
    update.mockResolvedValueOnce({ order: order({ shippingAddress: { phone: '' } }), previousStatus: 'Pending' } as never);
    const service = new OrderService();
    await service.updateOrderStatus('50', 'Shipped', '1');
    await service.updateOrderStatus('50', 'Cancelled', '1');
    await service.updateOrderStatus('50', 'Shipped', '1');
    expect(send).not.toHaveBeenCalled();
  });

  it('a failed WhatsApp send never fails the status update', async () => {
    jest.spyOn(OrderRepository.prototype, 'updateStatus').mockResolvedValue({ order: order(), previousStatus: 'Pending' } as never);
    send.mockRejectedValueOnce(new Error('meta down'));
    await expect(new OrderService().updateOrderStatus('50', 'Shipped', '1')).resolves.toMatchObject({ _id: '50' });
  });

  it('has one template per customer-facing status and none for Pending', async () => {
    const real = jest.requireActual('../utils/whatsapp') as typeof import('../utils/whatsapp');
    expect(await real.sendOrderStatusMessage('9876543210', { status: 'Pending', invoiceNumber: 'X', orderId: '1' })).toEqual({
      sent: false,
      skippedReason: 'no WhatsApp message for status Pending',
    });
    expect([WHATSAPP_TEMPLATES.orderShipped.name, WHATSAPP_TEMPLATES.orderDelivered.name, WHATSAPP_TEMPLATES.orderCancelled.name]).toEqual([
      'kv_order_shipped',
      'kv_order_delivered',
      'kv_order_cancelled',
    ]);
  });
});
