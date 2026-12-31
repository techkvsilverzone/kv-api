import { config } from '../config';

/**
 * Every WhatsApp message the shop sends, as a Meta message template. One registry serves three
 * jobs: the senders in utils/whatsapp.ts (name, language, button), the `whatsapp:templates`
 * script that submits them to Meta, and docs/whatsapp-templates.md for the owner.
 *
 * Meta rules the copy follows: params are numbered {{1}}..{{n}} in order, never start or end
 * the body, never sit next to each other, the body stays under 1024 characters, every param
 * has an example, and UTILITY templates carry no promotion.
 */
export type TemplateCategory = 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';

export interface WhatsAppTemplate {
  name: string;
  category: TemplateCategory;
  language: string;
  /** When the shop sends it, in plain English (for the owner's review doc). */
  when: string;
  /** DOCUMENT = an attached file (the Excel reports). */
  header?: 'DOCUMENT';
  body: string;
  examples: string[];
  /** One URL button. A trailing {{1}} in the url is filled per message (`buttonParam`). */
  button?: { text: string; url: string; example?: string };
  /** Defined for later use; nothing sends it yet. */
  notSent?: boolean;
}

const SITE = 'https://kvsilverzone.com';
export const TEMPLATE_FOOTER = 'KV Silver Zone';

export const WHATSAPP_TEMPLATES = {
  otp: {
    name: config.whatsappOtpTemplate,
    category: 'AUTHENTICATION',
    language: config.whatsappOtpTemplateLanguage,
    when: 'Login, phone verification and scheme enrolment codes (when WhatsApp OTP is switched on).',
    // Meta writes the body of authentication templates itself; this is what the customer sees.
    body: '{{1}} is your verification code. For your security, do not share this code.',
    examples: ['482913'],
  },
  adminAlert: {
    name: config.whatsappAdminTemplate,
    category: 'UTILITY',
    language: config.whatsappAdminTemplateLanguage,
    when: 'To the shop number: new orders, savings payments, return requests, rate saved, rate not updated by 10 AM, rates live.',
    body: 'KV Silver Zone admin alert: {{1}}. Please check the admin panel for details.',
    examples: ['New order INV-2026-000123: ₹12,450 paid online, 2 item(s), for Priya (9876543210), Chennai'],
  },
  activityReport: {
    name: config.whatsappReportTemplate,
    category: 'UTILITY',
    language: config.whatsappAdminTemplateLanguage,
    header: 'DOCUMENT',
    when: 'To the shop number every day at 9 PM (and on demand): the activity workbook.',
    body: 'Your KV Silver Zone activity report is attached. {{1}} Open the Excel file for every order, payment and stock movement.',
    examples: ['07 Dec 2026: 12 orders (₹84,300), 5 scheme payments (₹25,000), 2 enrolments.'],
  },
  reportDocument: {
    name: 'kv_report_document',
    category: 'UTILITY',
    language: 'en',
    header: 'DOCUMENT',
    when: 'Admin taps "Share on WhatsApp" on any report in the Reports menu.',
    body: 'Here is your KV Silver Zone report: {{1}} for {{2}}. The full details are in the attached Excel file.',
    examples: ['Sales summary', '01 Dec 2026 to 07 Dec 2026'],
  },
  paymentSuccess: {
    name: 'kv_payment_success',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer right after an online order is paid.',
    body:
      'Thank you for shopping with KV Silver Zone! We have received your payment of ₹{{1}} for invoice {{2}} ({{3}}). ' +
      'We will keep you posted as your order is packed and shipped.',
    examples: ['12,450', 'INV-2026-000123', 'UPI'],
    button: { text: 'View order', url: `${SITE}/order/{{1}}`, example: `${SITE}/order/123` },
  },
  orderShipped: {
    name: 'kv_order_shipped',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer when an online order is marked Shipped in the admin panel.',
    body: 'Good news! Your KV Silver Zone order {{1}} has been shipped and is on its way to you. Tap below to see your order details.',
    examples: ['INV-2026-000123'],
    button: { text: 'View order', url: `${SITE}/order/{{1}}`, example: `${SITE}/order/123` },
  },
  orderDelivered: {
    name: 'kv_order_delivered',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer when an online order is marked Delivered in the admin panel.',
    body:
      'Your KV Silver Zone order {{1}} has been delivered. We hope you love it! ' +
      'If anything is not right, call us on (+91) 88256 49680.',
    examples: ['INV-2026-000123'],
    button: { text: 'View order', url: `${SITE}/order/{{1}}`, example: `${SITE}/order/123` },
  },
  orderCancelled: {
    name: 'kv_order_cancelled',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer when an online order is marked Cancelled in the admin panel.',
    body:
      'Your KV Silver Zone order {{1}} has been cancelled. Any payment you made will be refunded to your original ' +
      'payment method. For help, call us on (+91) 88256 49680.',
    examples: ['INV-2026-000123'],
    button: { text: 'View order', url: `${SITE}/order/{{1}}`, example: `${SITE}/order/123` },
  },
  savingsPayment: {
    name: 'kv_savings_payment',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer when a savings scheme payment is recorded (online or at the counter).',
    body:
      'We have received ₹{{1}} for your savings passbook {{2}}. Your total savings so far are ₹{{3}}. ' +
      'Thank you for saving with KV Silver Zone.',
    examples: ['5,000', 'KVG-0042', '25,000'],
    button: { text: 'View passbook', url: `${SITE}/savings-scheme/passbook/{{1}}`, example: `${SITE}/savings-scheme/passbook/KVG-0042` },
  },
  savingsDue: {
    name: 'kv_savings_reminder_due',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer 1 day after a monthly savings instalment falls due.',
    body:
      'Gentle reminder: your savings instalment of ₹{{1}} for {{2}} is now due. ' +
      'You can pay online or at our store to keep your plan on track.',
    examples: ['5,000', 'passbook KVG-0042'],
    button: { text: 'Pay now', url: `${SITE}/savings-scheme` },
  },
  savingsDay5: {
    name: 'kv_savings_reminder_5days',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer 5 days after the instalment falls due, if still unpaid.',
    body:
      'Reminder: your savings instalment of ₹{{1}} for {{2}} is 5 days overdue. ' +
      'Please pay online or at our store at your earliest convenience.',
    examples: ['5,000', 'passbook KVG-0042'],
    button: { text: 'Pay now', url: `${SITE}/savings-scheme` },
  },
  savingsDay10: {
    name: 'kv_savings_reminder_10days',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer 10 days after the instalment falls due, if still unpaid.',
    body:
      'Final reminder: your savings instalment of ₹{{1}} for {{2}} is 10 days overdue. ' +
      'Please pay soon so that your plan benefits are not affected.',
    examples: ['5,000', 'passbook KVG-0042'],
    button: { text: 'Pay now', url: `${SITE}/savings-scheme` },
  },
  savingsMissed: {
    name: 'kv_savings_missed',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer when this month\'s instalment was missed.',
    body:
      'We noticed that this month\'s savings instalment of ₹{{1}} for {{2}} was missed. ' +
      'Please pay online or contact our store and we will help you stay on track.',
    examples: ['5,000', 'passbook KVG-0042'],
    button: { text: 'Pay now', url: `${SITE}/savings-scheme` },
  },
  deepavaliDropped: {
    name: 'kv_deepavali_scheme_discontinued',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer when a Deepavali scheme is discontinued after missed payments.',
    body:
      'Your Deepavali savings scheme ({{1}}) has been discontinued because of missed monthly payments. ' +
      'The amount you have paid can be redeemed as jewellery at our store. Please contact us and we will help you.',
    examples: ['passbook KVD-0007'],
  },
  deepavaliCompleted: {
    name: 'kv_deepavali_scheme_completed',
    category: 'UTILITY',
    language: 'en',
    when: 'To the shop number when a Deepavali scheme has collected every instalment.',
    body:
      'Deepavali scheme {{1}} has collected all instalments, ₹{{2}} in total. ' +
      'Please compute the redemption payout in the admin panel.',
    examples: ['passbook KVD-0007', '55,000'],
  },
  deepavaliRedemption: {
    name: 'kv_deepavali_redemption_ready',
    category: 'UTILITY',
    language: 'en',
    when: 'To the customer once the admin computes their Deepavali redemption.',
    body:
      'Good news! Your Deepavali savings scheme (passbook {{1}}) is ready to redeem: {{2}} g gold worth ₹{{3}}, ' +
      '{{4}} g silver and gifts worth ₹{{5}}. Please visit our store to collect them.',
    examples: ['KVD-0007', '4.2', '52,000', '20', '1,500'],
    button: { text: 'View passbook', url: `${SITE}/savings-scheme/passbook/{{1}}`, example: `${SITE}/savings-scheme/passbook/KVD-0007` },
  },
  birthday: {
    name: 'kv_birthday_wish',
    category: 'MARKETING',
    language: 'en',
    when: 'To the customer on their birthday (9 AM).',
    body: 'Happy birthday, {{1}}! Wishing you a joyful year filled with happiness and sparkle. Warm wishes from all of us at KV Silver Zone.',
    examples: ['Priya'],
  },
  anniversary: {
    name: 'kv_anniversary_wish',
    category: 'MARKETING',
    language: 'en',
    when: 'To the customer on their wedding anniversary (9 AM).',
    body: 'Happy anniversary, {{1}}! May your bond keep shining brighter every year. Warm wishes from all of us at KV Silver Zone.',
    examples: ['Priya'],
  },
  broadcast: {
    name: 'kv_shop_announcement',
    category: 'MARKETING',
    language: 'en',
    when: 'Admin sends a festival or offer announcement to all customers (WhatsApp broadcast).',
    body: 'Greetings from KV Silver Zone! {{1}} Visit our store or shop online any time.',
    examples: ['This Deepavali, enjoy 10% off making charges on all silver jewellery till 31 October.'],
    button: { text: 'Shop now', url: `${SITE}/` },
  },
  ratesUpdated: {
    name: 'kv_rates_updated',
    category: 'MARKETING',
    language: 'en',
    when: 'Not sent yet: for customers who opt in to daily rate updates.',
    body: 'Today\'s rates at KV Silver Zone: silver ₹{{1}}/g and gold 22K ₹{{2}}/g. Prices across our shop now reflect today\'s rate.',
    examples: ['98', '7,150'],
    button: { text: 'Shop now', url: `${SITE}/` },
    notSent: true,
  },
} satisfies Record<string, WhatsAppTemplate>;

export type TemplateKey = keyof typeof WHATSAPP_TEMPLATES;

/** Number of body params, from the highest {{n}}. */
export const paramCount = (text: string): number =>
  Math.max(0, ...Array.from(text.matchAll(/\{\{(\d+)\}\}/g), (m) => Number(m[1])));

/** The body with params filled in: the free-text fallback reads exactly like the template. */
export const renderBody = (t: WhatsAppTemplate, params: string[]): string =>
  `${t.body.replace(/\{\{(\d+)\}\}/g, (_m, n) => params[Number(n) - 1] ?? '')}\n\n${TEMPLATE_FOOTER}`;

/** The create-template payload for POST /{waba-id}/message_templates. */
export const toMetaTemplate = (t: WhatsAppTemplate, headerHandle?: string): Record<string, unknown> => {
  if (t.category === 'AUTHENTICATION') {
    return {
      name: t.name,
      language: t.language,
      category: t.category,
      components: [
        { type: 'BODY', add_security_recommendation: true },
        { type: 'FOOTER', code_expiration_minutes: 10 },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
      ],
    };
  }
  const components: Record<string, unknown>[] = [];
  // A media header needs example.header_handle: a sample file from Meta's resumable upload
  // (the templates script uploads one and passes its handle).
  if (t.header === 'DOCUMENT') {
    components.push({ type: 'HEADER', format: 'DOCUMENT', ...(headerHandle ? { example: { header_handle: [headerHandle] } } : {}) });
  }
  components.push({ type: 'BODY', text: t.body, example: { body_text: [t.examples] } });
  components.push({ type: 'FOOTER', text: TEMPLATE_FOOTER });
  if (t.button) {
    components.push({
      type: 'BUTTONS',
      buttons: [
        {
          type: 'URL',
          text: t.button.text,
          url: t.button.url,
          ...(t.button.url.includes('{{1}}') ? { example: [t.button.example] } : {}),
        },
      ],
    });
  }
  return { name: t.name, language: t.language, category: t.category, components };
};
