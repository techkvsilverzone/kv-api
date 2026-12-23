import https from 'https';
import { shareParam } from './shareToken';
import { config } from '../config';
import Logger from './logger';
import { toIndianMobile } from './phone';
import { recordMessage } from './messageLog';
import { WHATSAPP_TEMPLATES, TemplateKey, renderBody } from './whatsappTemplates';

export interface WhatsAppSendResult {
  sent: boolean;
  messageId?: string;
  skippedReason?: string;
}

/**
 * Send a plain-text WhatsApp message via the Meta WhatsApp Cloud API.
 *
 * No SDK — a single native HTTPS POST (mirrors how payments use native crypto
 * and email uses Nodemailer directly). Best-effort: missing config or transport
 * failures are logged and returned as `{ sent: false }`, never thrown, so the
 * caller (the daily cron) is not derailed by a delivery problem.
 *
 * NOTE: outside the 24-hour customer-care window WhatsApp requires an approved
 * message template; free-form text only delivers inside that window.
 */
export async function sendWhatsAppText(to: string, body: string, kind: string): Promise<WhatsAppSendResult> {
  return sendWhatsAppMessage(to, { type: 'text', text: { preview_url: false, body } }, kind, body);
}

/**
 * OTP via the approved AUTHENTICATION template (`config.whatsappOtpTemplate`). Unlike free-form
 * text this delivers outside the 24h window. Meta fixes the body copy ("<code> is your
 * verification code…"), so one template serves login, phone-verify and enrollment codes alike.
 */
async function sendOtpTemplate(to: string, code: string, kind: string): Promise<WhatsAppSendResult> {
  const message = {
    type: 'template',
    template: {
      name: config.whatsappOtpTemplate,
      language: { code: config.whatsappOtpTemplateLanguage },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ],
    },
  };
  // The code itself is deliberately kept out of the message log.
  return sendWhatsAppMessage(to, message, kind, `template:${config.whatsappOtpTemplate}`);
}

/** Every outbound WhatsApp message goes through here, so every one lands in `message_log`. */
async function sendWhatsAppMessage(
  to: string,
  message: Record<string, unknown>,
  kind: string,
  logBody: string,
): Promise<WhatsAppSendResult> {
  // Meta expects international format without "+"; customers type bare 10-digit Indian mobiles.
  const local = toIndianMobile(to);
  const recipient = local.length === 10 ? `91${local}` : local;
  const result = await postToMeta(recipient, message);
  await recordMessage({
    channel: 'whatsapp',
    kind,
    recipient,
    status: result.sent ? 'sent' : 'failed',
    providerMessageId: result.messageId,
    body: logBody,
    error: result.skippedReason,
  });
  return result;
}

async function postToMeta(recipient: string, message: Record<string, unknown>): Promise<WhatsAppSendResult> {
  if (config.whatsappProvider !== 'meta') {
    const reason = `unsupported WHATSAPP_PROVIDER "${config.whatsappProvider}" (only "meta" implemented)`;
    Logger.warn(`[whatsapp] ${reason}`);
    return { sent: false, skippedReason: reason };
  }

  if (!config.whatsappToken || !config.whatsappPhoneId) {
    const reason = 'WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID not configured';
    Logger.warn(`[whatsapp] ${reason} — skipping send`);
    return { sent: false, skippedReason: reason };
  }

  const payload = JSON.stringify({
    messaging_product: 'whatsapp',
    to: recipient,
    ...message,
  });

  const path = `/${config.whatsappApiVersion}/${config.whatsappPhoneId}/messages`;
  Logger.debug(`[whatsapp] POST graph.facebook.com${path} to ${recipient}`);

  try {
    const result = await new Promise<WhatsAppSendResult>((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'graph.facebook.com',
          path,
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.whatsappToken}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            Logger.debug(`[whatsapp] Meta responded ${status}: ${data}`);
            if (status >= 200 && status < 300) {
              let messageId: string | undefined;
              try {
                messageId = JSON.parse(data)?.messages?.[0]?.id;
              } catch {
                /* ignore parse issues — delivery already succeeded */
              }
              resolve({ sent: true, messageId });
            } else {
              reject(new Error(`WhatsApp API responded ${status}: ${data}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });

    Logger.info(`[whatsapp] message sent to ${recipient} — id: ${result.messageId ?? 'n/a'}`);
    return result;
  } catch (error) {
    Logger.error(`[whatsapp] send to ${recipient} failed: ${String(error)}`);
    return { sent: false, skippedReason: String(error) };
  }
}

/** Template params may not contain newlines, tabs or runs of 4+ spaces, nor be empty. */
const param = (value: unknown, max = 900): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || '-';

const inr = (n: number): string => Number(n || 0).toLocaleString('en-IN');

/**
 * Sends a registry template (utils/whatsappTemplates.ts) so it delivers outside the 24h window.
 * If Meta refuses it (e.g. not approved yet), falls back to the same copy as free text, or to
 * `fallback` (a document message) when given. Never throws; every attempt lands in message_log.
 */
async function sendTemplate(
  to: string,
  key: TemplateKey,
  kind: string,
  opts: { params?: unknown[]; buttonParam?: string; document?: { id: string; filename: string }; fallback?: Record<string, unknown> } = {},
): Promise<WhatsAppSendResult> {
  const t = WHATSAPP_TEMPLATES[key];
  const params = (opts.params ?? []).map((p) => param(p));
  const components: Record<string, unknown>[] = [];
  if (opts.document) components.push({ type: 'header', parameters: [{ type: 'document', document: opts.document }] });
  if (params.length) components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) });
  if ('button' in t && t.button.url.includes('{{1}}')) {
    components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: param(opts.buttonParam, 200) }] });
  }
  const text = renderBody(t, params);
  const logBody = opts.document ? `${opts.document.filename}: ${text}` : text;
  const message = { type: 'template', template: { name: t.name, language: { code: t.language }, components } };
  const result = await sendWhatsAppMessage(to, message, kind, logBody);
  if (result.sent) return result;
  return sendWhatsAppMessage(to, opts.fallback ?? { type: 'text', text: { preview_url: false, body: text } }, kind, logBody);
}

/**
 * Ops alert to the admin number (`config.rateAlertRecipient`) through the approved UTILITY
 * template `config.whatsappAdminTemplate`, so it delivers outside the 24h window. Falls back to
 * free text if the template send is refused (e.g. not approved yet). Never throws.
 */
export async function sendAdminAlert(summary: string, kind: string): Promise<WhatsAppSendResult> {
  return sendTemplate(config.rateAlertRecipient, 'adminAlert', kind, { params: [summary] });
}

/** Uploads a file to Meta's media store; returns the media id, or why it couldn't. */
async function uploadMedia(file: Buffer, filename: string, mimeType: string): Promise<{ id?: string; error?: string }> {
  if (config.whatsappProvider !== 'meta' || !config.whatsappToken || !config.whatsappPhoneId) {
    return { error: 'WhatsApp is not configured' };
  }
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([new Uint8Array(file)], { type: mimeType }), filename);
    const res = await fetch(
      `https://graph.facebook.com/${config.whatsappApiVersion}/${config.whatsappPhoneId}/media`,
      { method: 'POST', headers: { Authorization: `Bearer ${config.whatsappToken}` }, body: form },
    );
    const body = (await res.json().catch(() => ({}))) as { id?: string };
    return res.ok && body.id ? { id: body.id } : { error: `media upload responded ${res.status}: ${JSON.stringify(body)}` };
  } catch (error) {
    return { error: String(error) };
  }
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Sends an Excel file through a DOCUMENT-header template (`activityReport` or `reportDocument`)
 * so it delivers any time, falling back to a plain document message, which Meta only delivers
 * inside the 24h customer-service window. `to` defaults to the admin number.
 */
export async function sendDocument(
  file: Buffer,
  filename: string,
  opts: { to?: string; template: 'activityReport' | 'reportDocument'; params: unknown[]; caption: string; kind: string },
): Promise<WhatsAppSendResult> {
  const media = await uploadMedia(file, filename, XLSX_MIME);
  if (!media.id) {
    Logger.warn(`[whatsapp] ${opts.kind}: ${media.error}`);
    return { sent: false, skippedReason: media.error };
  }
  const document = { id: media.id, filename };
  return sendTemplate(opts.to ?? config.rateAlertRecipient, opts.template, opts.kind, {
    params: opts.params,
    document,
    fallback: { type: 'document', document: { ...document, caption: param(opts.caption) } },
  });
}

/** The daily activity workbook to the admin number (template `config.whatsappReportTemplate`). */
export async function sendAdminDocument(file: Buffer, filename: string, caption: string, kind: string): Promise<WhatsAppSendResult> {
  return sendDocument(file, filename, { template: 'activityReport', params: [caption], caption, kind });
}

/** Fire-and-forget `sendAdminAlert` for request handlers: the customer never waits on it. */
export function notifyAdmin(summary: string, kind: string): void {
  void sendAdminAlert(summary, kind).catch((error) => Logger.error(`[whatsapp] admin alert failed: ${String(error)}`));
}

/**
 * Build and send the daily "rate not updated" reminder for the given stale metals.
 */
export async function sendRateUpdateReminder(staleMetals: string[]): Promise<WhatsAppSendResult> {
  const metals = staleMetals
    .map((m) => m.charAt(0).toUpperCase() + m.slice(1).toLowerCase())
    .join(' & ');
  return sendAdminAlert(
    `⚠️ Today's ${metals} rate has not been updated; the admin panel stays locked for admin/staff until it is recorded`,
    'rate_update_reminder',
  );
}

/**
 * Confirm to the ops number that today's metal rates were updated on time —
 * the success counterpart to `sendRateUpdateReminder`, sent once the 10 AM
 * guard finds every metal fresh.
 */
export async function sendRateUpdateSuccessNotice(rates: { metal: string; ratePerGram: number }[]): Promise<WhatsAppSendResult> {
  const list = rates
    .map((r) => `${r.metal.charAt(0).toUpperCase() + r.metal.slice(1).toLowerCase()} ₹${r.ratePerGram}/g`)
    .join(', ');
  return sendAdminAlert(`✅ Today's rates are live: ${list}`, 'rate_update_success');
}

/** Order payment confirmed — sent to the customer's phone from their shipping address. */
export async function sendPaymentSuccessMessage(
  phone: string,
  input: { invoiceNumber: string; amount: number; paymentMethod: string; orderId?: string },
): Promise<WhatsAppSendResult> {
  return sendTemplate(phone, 'paymentSuccess', 'payment_success', {
    params: [inr(input.amount), input.invoiceNumber, input.paymentMethod.toUpperCase()],
    buttonParam: input.orderId ? shareParam('order', input.orderId) : '',
  });
}

const ORDER_STATUS_TEMPLATES = { Shipped: 'orderShipped', Delivered: 'orderDelivered', Cancelled: 'orderCancelled' } as const;

/**
 * An online order moved to Shipped, Delivered or Cancelled: sent to the customer's phone from
 * their shipping address. Other statuses have no message (skippedReason says so).
 */
export async function sendOrderStatusMessage(
  phone: string,
  input: { status: string; invoiceNumber: string; orderId: string },
): Promise<WhatsAppSendResult> {
  const template = ORDER_STATUS_TEMPLATES[input.status as keyof typeof ORDER_STATUS_TEMPLATES];
  if (!template) return { sent: false, skippedReason: `no WhatsApp message for status ${input.status}` };
  return sendTemplate(phone, template, `order_${input.status.toLowerCase()}`, {
    params: [input.invoiceNumber],
    buttonParam: shareParam('order', input.orderId),
  });
}

/** A savings installment was recorded — sent to the customer's phone. */
export async function sendSavingsPaymentSuccess(
  phone: string,
  input: { passbookNumber: string; amount: number; totalPaid: number },
): Promise<WhatsAppSendResult> {
  return sendTemplate(phone, 'savingsPayment', 'savings_payment_success', {
    params: [inr(input.amount), input.passbookNumber, inr(input.totalPaid)],
    buttonParam: encodeURIComponent(shareParam('passbook', input.passbookNumber)),
  });
}

export type SavingsReminderKind = 'day1' | 'day5' | 'day10' | 'missed';

const SAVINGS_REMINDER_TEMPLATE: Record<SavingsReminderKind, TemplateKey> = {
  day1: 'savingsDue',
  day5: 'savingsDay5',
  day10: 'savingsDay10',
  missed: 'savingsMissed',
};

/**
 * Installment-due / overdue reminder for a savings scheme. `passbookNumber` is absent for
 * the very first installment (a passbook isn't issued until that payment lands), so the
 * message refers to "your savings enrolment" instead of a passbook number in that case.
 */
export async function sendSavingsReminder(
  phone: string,
  kind: SavingsReminderKind,
  input: { passbookNumber?: string | null; monthlyAmount: number },
): Promise<WhatsAppSendResult> {
  const label = input.passbookNumber ? `passbook ${input.passbookNumber}` : 'your savings enrolment';
  return sendTemplate(phone, SAVINGS_REMINDER_TEMPLATE[kind], `savings_reminder_${kind}`, {
    params: [inr(input.monthlyAmount), label],
  });
}

/** A Deepavali scheme was discontinued after missed payments — sent to the customer. */
export async function sendDeepavaliSchemeDropped(phone: string, passbookNumber?: string | null): Promise<WhatsAppSendResult> {
  return sendTemplate(phone, 'deepavaliDropped', 'diwali_scheme_dropped', {
    params: [passbookNumber ? `passbook ${passbookNumber}` : 'enrolment'],
  });
}

/** Birthday wish, sent on the customer's date of birth. */
export async function sendBirthdayWish(phone: string, name: string): Promise<WhatsAppSendResult> {
  return sendTemplate(phone, 'birthday', 'birthday_wish', { params: [name] });
}

/** Wedding-anniversary wish, sent on the customer's anniversary date. */
export async function sendAnniversaryWish(phone: string, name: string): Promise<WhatsAppSendResult> {
  return sendTemplate(phone, 'anniversary', 'anniversary_wish', { params: [name] });
}

/** Login, phone-verification and enrollment OTPs. Gated by `config.whatsappOtpEnabled` at the call site. */
export async function sendOtpWhatsApp(phone: string, code: string, purpose: string): Promise<WhatsAppSendResult> {
  return sendOtpTemplate(phone, code, `otp_${purpose}`);
}

/** A Deepavali scheme has collected all its installments and is ready for the redemption payout
 * to be computed — sent to the ops number, since that's a manual admin action (unlike
 * Gold/Silver 11+1, whose bonus grams are credited automatically with no further step). */
export async function sendDiwaliSchemeCompleted(
  passbookNumber: string | null | undefined,
  totalPaid: number,
): Promise<WhatsAppSendResult> {
  return sendTemplate(config.rateAlertRecipient, 'deepavaliCompleted', 'diwali_scheme_completed', {
    params: [passbookNumber ? `passbook ${passbookNumber}` : '(no passbook yet)', inr(totalPaid)],
  });
}

/** The Deepavali redemption payout has been computed — sent to the customer. */
export async function sendDiwaliRedemptionReady(
  phone: string,
  input: { passbookNumber: string; goldGrams: number; goldCoinValue: number; silverGrams: number; giftsValue: number },
): Promise<WhatsAppSendResult> {
  return sendTemplate(phone, 'deepavaliRedemption', 'diwali_redemption_ready', {
    params: [input.passbookNumber, input.goldGrams, inr(input.goldCoinValue), input.silverGrams, inr(input.giftsValue)],
    buttonParam: encodeURIComponent(shareParam('passbook', input.passbookNumber)),
  });
}

/** Admin-authored festival/promotional broadcast (MARKETING template) to customer phone numbers. */
export async function sendBroadcast(phones: string[], message: string): Promise<{ to: string; result: WhatsAppSendResult }[]> {
  const results: { to: string; result: WhatsAppSendResult }[] = [];
  for (const phone of phones) {
    // Sequential, not Promise.all — a burst of parallel sends is more likely to
    // hit the WhatsApp Cloud API's per-second rate limit for a broadcast-sized list.
    // eslint-disable-next-line no-await-in-loop
    const result = await sendTemplate(phone, 'broadcast', 'broadcast', { params: [message] });
    results.push({ to: phone, result });
  }
  return results;
}
