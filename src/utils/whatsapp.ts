import https from 'https';
import { config } from '../config';
import Logger from './logger';
import { toIndianMobile } from './phone';
import { recordMessage } from './messageLog';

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

/**
 * Ops alert to the admin number (`config.rateAlertRecipient`) through the approved UTILITY
 * template `config.whatsappAdminTemplate`, so it delivers outside the 24h window. Falls back to
 * free text if the template send is refused (e.g. not approved yet). Never throws.
 */
export async function sendAdminAlert(summary: string, kind: string): Promise<WhatsAppSendResult> {
  // Template parameters may not contain newlines, tabs or runs of 4+ spaces.
  const text = summary.replace(/\s+/g, ' ').trim().slice(0, 900);
  const template = {
    type: 'template',
    template: {
      name: config.whatsappAdminTemplate,
      language: { code: config.whatsappAdminTemplateLanguage },
      components: [{ type: 'body', parameters: [{ type: 'text', text }] }],
    },
  };
  const result = await sendWhatsAppMessage(config.rateAlertRecipient, template, kind, text);
  return result.sent ? result : sendWhatsAppText(config.rateAlertRecipient, `KV Silver Zone admin alert: ${text}`, kind);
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
 * Sends a file (the daily activity workbook) to the admin number: the approved template
 * `config.whatsappReportTemplate` (document header) so it delivers any time, falling back to a
 * plain document message, which Meta only delivers inside the 24h customer-service window.
 */
export async function sendAdminDocument(file: Buffer, filename: string, caption: string, kind: string): Promise<WhatsAppSendResult> {
  const media = await uploadMedia(file, filename, XLSX_MIME);
  if (!media.id) {
    Logger.warn(`[whatsapp] ${kind}: ${media.error}`);
    return { sent: false, skippedReason: media.error };
  }
  const text = caption.replace(/\s+/g, ' ').trim().slice(0, 900);
  const template = {
    type: 'template',
    template: {
      name: config.whatsappReportTemplate,
      language: { code: config.whatsappAdminTemplateLanguage },
      components: [
        { type: 'header', parameters: [{ type: 'document', document: { id: media.id, filename } }] },
        { type: 'body', parameters: [{ type: 'text', text }] },
      ],
    },
  };
  const result = await sendWhatsAppMessage(config.rateAlertRecipient, template, kind, `${filename}: ${text}`);
  if (result.sent) return result;
  return sendWhatsAppMessage(
    config.rateAlertRecipient,
    { type: 'document', document: { id: media.id, filename, caption: text } },
    kind,
    `${filename}: ${text}`,
  );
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
  input: { invoiceNumber: string; amount: number; paymentMethod: string },
): Promise<WhatsAppSendResult> {
  const body =
    `✅ KV Silver Zone: Payment received for Invoice #${input.invoiceNumber} — ₹${input.amount.toLocaleString('en-IN')} ` +
    `(${input.paymentMethod.toUpperCase()}). Thank you for shopping with us!`;
  return sendWhatsAppText(phone, body, 'payment_success');
}

/** A savings installment was recorded — sent to the customer's phone. */
export async function sendSavingsPaymentSuccess(
  phone: string,
  input: { passbookNumber: string; amount: number; totalPaid: number },
): Promise<WhatsAppSendResult> {
  const body =
    `✅ KV Silver Zone: ₹${input.amount.toLocaleString('en-IN')} received for Passbook #${input.passbookNumber}. ` +
    `Total saved so far: ₹${input.totalPaid.toLocaleString('en-IN')}.`;
  return sendWhatsAppText(phone, body, 'savings_payment_success');
}

export type SavingsReminderKind = 'day1' | 'day5' | 'day10' | 'missed';

const SAVINGS_REMINDER_COPY: Record<SavingsReminderKind, string> = {
  day1: 'Your savings scheme installment is due. Please pay at your earliest convenience.',
  day5: 'Reminder: your savings scheme installment is still pending (5 days overdue).',
  day10: 'Final reminder: your savings scheme installment is 10 days overdue. Please pay to avoid disruption.',
  missed: 'You have missed this month\'s savings scheme installment. Please contact us or pay online to stay on track.',
};

/**
 * Installment-due / overdue reminder for a savings scheme. `passbookNumber` is absent for
 * the very first installment (a passbook isn't issued until that payment lands), so the
 * message refers to "your savings enrollment" instead of a passbook number in that case.
 */
export async function sendSavingsReminder(
  phone: string,
  kind: SavingsReminderKind,
  input: { passbookNumber?: string | null; monthlyAmount: number },
): Promise<WhatsAppSendResult> {
  const label = input.passbookNumber ? `Passbook #${input.passbookNumber}` : 'your savings enrollment';
  const body =
    `🔔 KV Silver Zone — ${label}: ${SAVINGS_REMINDER_COPY[kind]} ` +
    `Amount due: ₹${input.monthlyAmount.toLocaleString('en-IN')}.`;
  return sendWhatsAppText(phone, body, `savings_reminder_${kind}`);
}

/** Birthday wish, sent on the customer's date of birth. */
export async function sendBirthdayWish(phone: string, name: string): Promise<WhatsAppSendResult> {
  const body = `🎉 Happy Birthday, ${name}! Wishing you a wonderful year ahead, from all of us at KV Silver Zone.`;
  return sendWhatsAppText(phone, body, 'birthday_wish');
}

/** Wedding-anniversary wish, sent on the customer's anniversary date. */
export async function sendAnniversaryWish(phone: string, name: string): Promise<WhatsAppSendResult> {
  const body = `💍 Happy Anniversary, ${name}! Wishing you many more years of happiness, from KV Silver Zone.`;
  return sendWhatsAppText(phone, body, 'anniversary_wish');
}

/** Login, phone-verification and enrollment OTPs. Gated by `config.whatsappOtpEnabled` at the call site. */
export async function sendOtpWhatsApp(phone: string, code: string, purpose: string): Promise<WhatsAppSendResult> {
  return sendOtpTemplate(phone, code, `otp_${purpose}`);
}

/** A Diwali scheme has collected all its installments and is ready for the redemption payout
 * to be computed — sent to the ops number, since that's a manual admin action (unlike
 * Gold/Silver 11+1, whose bonus grams are credited automatically with no further step). */
export async function sendDiwaliSchemeCompleted(
  passbookNumber: string | null | undefined,
  totalPaid: number,
): Promise<WhatsAppSendResult> {
  const body =
    `🪔 KV Silver Zone: Diwali scheme ${passbookNumber ? `#${passbookNumber}` : '(no passbook yet)'} has collected all ` +
    `installments — ₹${totalPaid.toLocaleString('en-IN')} total. Compute the redemption payout in the admin panel when ready.`;
  return sendWhatsAppText(config.rateAlertRecipient, body, 'diwali_scheme_completed');
}

/** The Diwali redemption payout has been computed — sent to the customer. */
export async function sendDiwaliRedemptionReady(
  phone: string,
  input: { passbookNumber: string; goldGrams: number; goldCoinValue: number; silverGrams: number; giftsValue: number },
): Promise<WhatsAppSendResult> {
  const body =
    `🪔 KV Silver Zone: Your Diwali scheme (Passbook #${input.passbookNumber}) redemption is ready — ` +
    `${input.goldGrams}g gold (₹${input.goldCoinValue.toLocaleString('en-IN')}), ${input.silverGrams}g silver, and a ` +
    `₹${input.giftsValue.toLocaleString('en-IN')} gift hamper. Visit the store to collect it.`;
  return sendWhatsAppText(phone, body, 'diwali_redemption_ready');
}

/** Admin-authored festival/promotional broadcast to a list of customer phone numbers. */
export async function sendBroadcast(phones: string[], message: string): Promise<{ to: string; result: WhatsAppSendResult }[]> {
  const results: { to: string; result: WhatsAppSendResult }[] = [];
  for (const phone of phones) {
    // Sequential, not Promise.all — a burst of parallel sends is more likely to
    // hit the WhatsApp Cloud API's per-second rate limit for a broadcast-sized list.
    // eslint-disable-next-line no-await-in-loop
    const result = await sendWhatsAppText(phone, message, 'broadcast');
    results.push({ to: phone, result });
  }
  return results;
}
