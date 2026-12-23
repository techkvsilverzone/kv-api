import { EventEmitter } from 'events';

// Capture what would be POSTed to Meta; the first call (template) is refused, the second accepted.
const sent: any[] = [];
let refuseTemplate = true;
jest.mock('https', () => ({
  request: (_opts: unknown, cb: (res: any) => void) => {
    const req = new EventEmitter() as any;
    req.write = (body: string) => sent.push(JSON.parse(body));
    req.end = () => {
      const res = new EventEmitter() as any;
      const isTemplate = sent[sent.length - 1]?.type === 'template';
      res.statusCode = isTemplate && refuseTemplate ? 400 : 200;
      cb(res);
      res.emit('data', res.statusCode === 200 ? '{"messages":[{"id":"wamid.x"}]}' : '{"error":{"code":132001}}');
      res.emit('end');
    };
    return req;
  },
}));
jest.mock('../utils/messageLog', () => ({ recordMessage: jest.fn() }));
jest.mock('../config', () => {
  const actual = jest.requireActual('../config');
  return { config: { ...actual.config, whatsappProvider: 'meta', whatsappToken: 't', whatsappPhoneId: 'p', rateAlertRecipient: '+918825649680' } };
});

import { sendAdminAlert, sendSavingsPaymentSuccess } from '../utils/whatsapp';
import { WHATSAPP_TEMPLATES, WhatsAppTemplate, paramCount, toMetaTemplate } from '../utils/whatsappTemplates';

describe('admin WhatsApp alerts', () => {
  beforeEach(() => { sent.length = 0; });

  it('sends the approved template with the text flattened to one line', async () => {
    refuseTemplate = false;
    const r = await sendAdminAlert('New order INV-1:\n ₹819.50   paid', 'admin_order_placed');
    expect(r.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: '918825649680',
      type: 'template',
      template: { name: 'kv_admin_alert', components: [{ type: 'body', parameters: [{ type: 'text', text: 'New order INV-1: ₹819.50 paid' }] }] },
    });
  });

  it('falls back to free text when the template is refused (e.g. not approved yet)', async () => {
    refuseTemplate = true;
    const r = await sendAdminAlert('Silver rate set to ₹190/g', 'admin_rate_updated');
    expect(r.sent).toBe(true);
    expect(sent.map((m) => m.type)).toEqual(['template', 'text']);
    expect(sent[1].text.body).toBe('KV Silver Zone admin alert: Silver rate set to ₹190/g. Please check the admin panel for details.\n\nKV Silver Zone');
  });

  it('customer messages use their template (with the passbook button) and fall back to the same copy', async () => {
    refuseTemplate = true;
    const r = await sendSavingsPaymentSuccess('9876543210', { passbookNumber: 'KVG-0042', amount: 5000, totalPaid: 25000 });
    expect(r.sent).toBe(true);
    expect(sent[0]).toMatchObject({
      to: '919876543210',
      template: {
        name: 'kv_savings_payment',
        components: [
          { type: 'body', parameters: [{ text: '5,000' }, { text: 'KVG-0042' }, { text: '25,000' }] },
          // Signed link: the passbook opens from WhatsApp without signing in (utils/shareToken.ts).
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ text: expect.stringMatching(/^KVG-0042_[0-9a-f]{20}$/) }] },
        ],
      },
    });
    expect(sent[1].text.body).toBe(
      'We have received ₹5,000 for your savings passbook KVG-0042. Your total savings so far are ₹25,000. Thank you for saving with KV Silver Zone.\n\nKV Silver Zone',
    );
  });
});

describe('WhatsApp template registry', () => {
  const templates = Object.values(WHATSAPP_TEMPLATES);

  it('has unique names in Meta format', () => {
    const names = templates.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    names.forEach((n) => expect(n).toMatch(/^kv_[a-z0-9_]+$/));
  });

  it.each(templates.map((t) => [t.name, t] as const))('%s follows Meta body rules', (_name, t) => {
    const numbers = Array.from(t.body.matchAll(/\{\{(\d+)\}\}/g), (m) => Number(m[1]));
    expect(numbers).toEqual(numbers.map((_n, i) => i + 1)); // {{1}}..{{n}} in order, each once
    expect(paramCount(t.body)).toBe(t.examples.length);
    expect(t.body.length).toBeLessThanOrEqual(1024);
    if (t.category !== 'AUTHENTICATION') {
      expect(t.body.trim()).not.toMatch(/^\{\{/);
      expect(t.body.trim()).not.toMatch(/\}\}$/);
      expect(t.body).not.toMatch(/\}\}\s*\{\{/);
    }
    const button = ('button' in t ? t.button : undefined) as WhatsAppTemplate['button'];
    if (button?.url.includes('{{1}}')) expect(button.example).toMatch(/^https:\/\/kvsilverzone\.com\//);
    expect(toMetaTemplate(t)).toMatchObject({ name: t.name, category: t.category });
  });
});
