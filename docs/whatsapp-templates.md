# WhatsApp message templates

Every WhatsApp message KV Silver Zone sends goes out as a Meta-approved **message template**, so it
reaches the customer at any time (free text only delivers within 24 hours of the customer's last
message). If a template is not approved yet, the server sends the same wording as plain text, so
nothing stops working while templates are in review.

The single source of truth is `src/utils/whatsappTemplates.ts`. This page is generated from it:
change the wording there, then update this table.

Every template ends with the footer **KV Silver Zone**. Bold text in the examples is the part
filled in for each message.

## Categories

- **UTILITY**: about something the customer did or owns (an order, a payment, their passbook). Cheaper, and Meta rejects any promotion in them.
- **MARKETING**: wishes and offers. Customers can mute these, and Meta charges more for them.
- **AUTHENTICATION**: login codes. Meta writes the wording itself.

## Templates

| Name | Category | Language | When it is sent | Body and example |
|---|---|---|---|---|
| `kv_otp` | AUTHENTICATION | en_US | Login, phone verification and scheme enrolment codes (when WhatsApp OTP is switched on). | {{1}} is your verification code. For your security, do not share this code.<br><br>Example: **482913** is your verification code. For your security, do not share this code. |
| `kv_admin_alert` | UTILITY | en | To the shop number: new orders, savings payments, return requests, rate saved, rate not updated by 10 AM, rates live. | KV Silver Zone admin alert: {{1}}. Please check the admin panel for details.<br><br>Example: KV Silver Zone admin alert: **New order INV-2026-000123: ₹12,450 paid online, 2 item(s), for Priya (9876543210), Chennai**. Please check the admin panel for details. |
| `kv_activity_report` | UTILITY | en | To the shop number every day at 9 PM (and on demand): the activity workbook. | Your KV Silver Zone activity report is attached. {{1}} Open the Excel file for every order, payment and stock movement.<br><br>Example: Your KV Silver Zone activity report is attached. **07 Dec 2026: 12 orders (₹84,300), 5 scheme payments (₹25,000), 2 enrolments.** Open the Excel file for every order, payment and stock movement.<br>Header: Excel file |
| `kv_report_document` | UTILITY | en | Admin taps "Share on WhatsApp" on any report in the Reports menu. | Here is your KV Silver Zone report: {{1}} for {{2}}. The full details are in the attached Excel file.<br><br>Example: Here is your KV Silver Zone report: **Sales summary** for **01 Dec 2026 to 07 Dec 2026**. The full details are in the attached Excel file.<br>Header: Excel file |
| `kv_payment_success` | UTILITY | en | To the customer right after an online order is paid. | Thank you for shopping with KV Silver Zone! We have received your payment of ₹{{1}} for invoice {{2}} ({{3}}). We will keep you posted as your order is packed and shipped.<br><br>Example: Thank you for shopping with KV Silver Zone! We have received your payment of ₹**12,450** for invoice **INV-2026-000123** (**UPI**). We will keep you posted as your order is packed and shipped.<br>Button: "View order" → https://kvsilverzone.com/order/{{1}} |
| `kv_order_shipped` | UTILITY | en | To the customer when an online order is marked Shipped in the admin panel. | Good news! Your KV Silver Zone order {{1}} has been shipped and is on its way to you. Tap below to see your order details.<br><br>Example: Good news! Your KV Silver Zone order **INV-2026-000123** has been shipped and is on its way to you. Tap below to see your order details.<br>Button: "View order" → https://kvsilverzone.com/order/{{1}} |
| `kv_order_delivered` | UTILITY | en | To the customer when an online order is marked Delivered in the admin panel. | Your KV Silver Zone order {{1}} has been delivered. We hope you love it! If anything is not right, call us on (+91) 88256 49680.<br><br>Example: Your KV Silver Zone order **INV-2026-000123** has been delivered. We hope you love it! If anything is not right, call us on (+91) 88256 49680.<br>Button: "View order" → https://kvsilverzone.com/order/{{1}} |
| `kv_order_cancelled` | UTILITY | en | To the customer when an online order is marked Cancelled in the admin panel. | Your KV Silver Zone order {{1}} has been cancelled. Any payment you made will be refunded to your original payment method. For help, call us on (+91) 88256 49680.<br><br>Example: Your KV Silver Zone order **INV-2026-000123** has been cancelled. Any payment you made will be refunded to your original payment method. For help, call us on (+91) 88256 49680.<br>Button: "View order" → https://kvsilverzone.com/order/{{1}} |
| `kv_savings_payment` | UTILITY | en | To the customer when a savings scheme payment is recorded (online or at the counter). | We have received ₹{{1}} for your savings passbook {{2}}. Your total savings so far are ₹{{3}}. Thank you for saving with KV Silver Zone.<br><br>Example: We have received ₹**5,000** for your savings passbook **KVG-0042**. Your total savings so far are ₹**25,000**. Thank you for saving with KV Silver Zone.<br>Button: "View passbook" → https://kvsilverzone.com/savings-scheme/passbook/{{1}} |
| `kv_savings_reminder_due` | UTILITY | en | To the customer 1 day after a monthly savings instalment falls due. | Gentle reminder: your savings instalment of ₹{{1}} for {{2}} is now due. You can pay online or at our store to keep your plan on track.<br><br>Example: Gentle reminder: your savings instalment of ₹**5,000** for **passbook KVG-0042** is now due. You can pay online or at our store to keep your plan on track.<br>Button: "Pay now" → https://kvsilverzone.com/savings-scheme |
| `kv_savings_reminder_5days` | UTILITY | en | To the customer 5 days after the instalment falls due, if still unpaid. | Reminder: your savings instalment of ₹{{1}} for {{2}} is 5 days overdue. Please pay online or at our store at your earliest convenience.<br><br>Example: Reminder: your savings instalment of ₹**5,000** for **passbook KVG-0042** is 5 days overdue. Please pay online or at our store at your earliest convenience.<br>Button: "Pay now" → https://kvsilverzone.com/savings-scheme |
| `kv_savings_reminder_10days` | UTILITY | en | To the customer 10 days after the instalment falls due, if still unpaid. | Final reminder: your savings instalment of ₹{{1}} for {{2}} is 10 days overdue. Please pay soon so that your plan benefits are not affected.<br><br>Example: Final reminder: your savings instalment of ₹**5,000** for **passbook KVG-0042** is 10 days overdue. Please pay soon so that your plan benefits are not affected.<br>Button: "Pay now" → https://kvsilverzone.com/savings-scheme |
| `kv_savings_missed` | UTILITY | en | To the customer when this month's instalment was missed. | We noticed that this month's savings instalment of ₹{{1}} for {{2}} was missed. Please pay online or contact our store and we will help you stay on track.<br><br>Example: We noticed that this month's savings instalment of ₹**5,000** for **passbook KVG-0042** was missed. Please pay online or contact our store and we will help you stay on track.<br>Button: "Pay now" → https://kvsilverzone.com/savings-scheme |
| `kv_deepavali_scheme_discontinued` | UTILITY | en | To the customer when a Deepavali scheme is discontinued after missed payments. | Your Deepavali savings scheme ({{1}}) has been discontinued because of missed monthly payments. The amount you have paid can be redeemed as jewellery at our store. Please contact us and we will help you.<br><br>Example: Your Deepavali savings scheme (**passbook KVD-0007**) has been discontinued because of missed monthly payments. The amount you have paid can be redeemed as jewellery at our store. Please contact us and we will help you. |
| `kv_deepavali_scheme_completed` | UTILITY | en | To the shop number when a Deepavali scheme has collected every instalment. | Deepavali scheme {{1}} has collected all instalments, ₹{{2}} in total. Please compute the redemption payout in the admin panel.<br><br>Example: Deepavali scheme **passbook KVD-0007** has collected all instalments, ₹**55,000** in total. Please compute the redemption payout in the admin panel. |
| `kv_deepavali_redemption_ready` | UTILITY | en | To the customer once the admin computes their Deepavali redemption. | Good news! Your Deepavali savings scheme (passbook {{1}}) is ready to redeem: {{2}} g gold worth ₹{{3}}, {{4}} g silver and gifts worth ₹{{5}}. Please visit our store to collect them.<br><br>Example: Good news! Your Deepavali savings scheme (passbook **KVD-0007**) is ready to redeem: **4.2** g gold worth ₹**52,000**, **20** g silver and gifts worth ₹**1,500**. Please visit our store to collect them.<br>Button: "View passbook" → https://kvsilverzone.com/savings-scheme/passbook/{{1}} |
| `kv_birthday_wish` | MARKETING | en | To the customer on their birthday (9 AM). | Happy birthday, {{1}}! Wishing you a joyful year filled with happiness and sparkle. Warm wishes from all of us at KV Silver Zone.<br><br>Example: Happy birthday, **Priya**! Wishing you a joyful year filled with happiness and sparkle. Warm wishes from all of us at KV Silver Zone. |
| `kv_anniversary_wish` | MARKETING | en | To the customer on their wedding anniversary (9 AM). | Happy anniversary, {{1}}! May your bond keep shining brighter every year. Warm wishes from all of us at KV Silver Zone.<br><br>Example: Happy anniversary, **Priya**! May your bond keep shining brighter every year. Warm wishes from all of us at KV Silver Zone. |
| `kv_shop_announcement` | MARKETING | en | Admin sends a festival or offer announcement to all customers (WhatsApp broadcast). | Greetings from KV Silver Zone! {{1}} Visit our store or shop online any time.<br><br>Example: Greetings from KV Silver Zone! **This Deepavali, enjoy 10% off making charges on all silver jewellery till 31 October.** Visit our store or shop online any time.<br>Button: "Shop now" → https://kvsilverzone.com/ |
| `kv_rates_updated` | MARKETING | en | Not sent yet: for customers who opt in to daily rate updates. | Today's rates at KV Silver Zone: silver ₹{{1}}/g and gold 22K ₹{{2}}/g. Prices across our shop now reflect today's rate.<br><br>Example: Today's rates at KV Silver Zone: silver ₹**98**/g and gold 22K ₹**7,150**/g. Prices across our shop now reflect today's rate.<br>Button: "Shop now" → https://kvsilverzone.com/<br>_Defined, not sent yet_ |

`kv_otp`, `kv_admin_alert` and `kv_activity_report` were submitted earlier and are already in use.
Their names can be changed through `WHATSAPP_OTP_TEMPLATE`, `WHATSAPP_ADMIN_TEMPLATE` and
`WHATSAPP_REPORT_TEMPLATE`. Keep their single `{{1}}` body parameter: the server sends exactly one.

**Not on WhatsApp:** the "today's rates are updated" message goes to customers as an in-app and push
notification only (kind `rates_updated`), at most once per metal per day. A daily WhatsApp to every
customer would read as spam. `kv_rates_updated` is defined for a future opt-in list.

## Submitting and checking

Run these from `kv-api` with `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_BUSINESS_ACCOUNT_ID` set:

```bash
npm run whatsapp:templates               # print the payloads (no network)
npm run whatsapp:templates -- --status   # each template's status on Meta: APPROVED / PENDING / REJECTED / NOT SUBMITTED
npm run whatsapp:templates -- --apply    # submit the ones Meta doesn't have yet (never edits existing ones)
```

`--apply` skips the two templates with an **Excel file header** (`kv_activity_report`,
`kv_report_document`), because Meta needs a sample file uploaded with them. Create those in
**WhatsApp Manager → Message templates → Create template**: category Utility, language English,
header *Document*, then paste the body and footer from the table above with the example values.

Meta usually reviews a template within minutes to a day. When one is rejected, `--status` shows
REJECTED: adjust the wording in `src/utils/whatsappTemplates.ts`, give it a new name (a rejected
name can't be reused for 30 days), and run `--apply` again.
