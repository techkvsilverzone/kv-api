-- 2026-12-07 business change list (savings items 3, 10, 12). Idempotent: safe to re-run.
-- Apply with:
--   docker exec -i kvs-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" < this-file
BEGIN;

-- Item 10: KV Gold Smart Plan needs its own type. ck_scheme_plans_type exists on the server
-- (see docs/14-POSTGRES_SCHEMA.md header); savings_accounts.scheme_type has no CHECK.
ALTER TABLE scheme_plans DROP CONSTRAINT IF EXISTS ck_scheme_plans_type;
ALTER TABLE scheme_plans ADD CONSTRAINT ck_scheme_plans_type
  CHECK (type::text = ANY (ARRAY['GOLD_11_1','SILVER_11_1','DIWALI','GOLD_INCOME','SILVER_DEPOSIT','SILVER_SMART','GOLD_SMART']::text[]));

-- Item 10: admin-editable month-by-month bonus % for FLEXIBLE (Smart) plans. NULL = default table.
ALTER TABLE scheme_plans ADD COLUMN IF NOT EXISTS monthly_interest_percents numeric(6,3)[];

-- Item 3: each Deepavali denomination carries its own fixed gold value, silver grams and poster.
ALTER TABLE scheme_plan_monthly_amounts ADD COLUMN IF NOT EXISTS gold_value numeric(14,2);
ALTER TABLE scheme_plan_monthly_amounts ADD COLUMN IF NOT EXISTS silver_grams numeric(14,3);
ALTER TABLE scheme_plan_monthly_amounts ADD COLUMN IF NOT EXISTS image_url text;

-- Item 3: the gold value promised at enrolment. NULL on pre-2026-12 Diwali schemes, which keep
-- the old "gold = remainder after silver and gifts" payout.
ALTER TABLE savings_maturity_benefits ADD COLUMN IF NOT EXISTS fixed_gold_value numeric(14,2);

-- ── Data ──────────────────────────────────────────────────────────────────────

UPDATE scheme_plans SET name = 'KV Silver Smart Plan'
  WHERE type = 'SILVER_SMART' AND name = 'KV Smart Purchase Plan';
UPDATE scheme_plans SET monthly_interest_percents = ARRAY[7,7,6,6,5,4,4,3,3,2,1]::numeric(6,3)[]
  WHERE type = 'SILVER_SMART' AND monthly_interest_percents IS NULL;

INSERT INTO scheme_plans
  (type, name, description, is_active, metal, duration_months, bonus_months, payment_mode,
   min_payment_amount, passbook_prefix, payment_due_day_of_month, early_exit_penalty_percent,
   redemption_mode, sort_order, monthly_interest_percents)
SELECT 'GOLD_SMART', 'KV Gold Smart Plan',
       'Pay any amount, any time, as often as you like — for 11 months from enrollment. Every payment converts to gold grams at that day''s rate, and earns a bonus on the amount paid, credited when the plan completes.',
       TRUE, 'GOLD', 11, 0, 'FLEXIBLE',
       COALESCE((SELECT min_payment_amount FROM scheme_plans WHERE type = 'SILVER_SMART'), 100),
       'GSM', 10, 10, 'GOODS_ONLY', 5, ARRAY[7,7,6,6,5,4,4,3,3,2,1]::numeric(6,3)[]
WHERE NOT EXISTS (SELECT 1 FROM scheme_plans WHERE type = 'GOLD_SMART');

-- Item 12: Gold/Silver Purchase Plans take any whole amount from ₹1,000 (no fixed list).
DELETE FROM scheme_plan_monthly_amounts
  WHERE scheme_plan_id IN (SELECT id FROM scheme_plans WHERE type IN ('GOLD_11_1', 'SILVER_11_1'));
UPDATE scheme_plans SET min_payment_amount = 1000
  WHERE type IN ('GOLD_11_1', 'SILVER_11_1') AND min_payment_amount IS NULL;

-- Item 3: Deepavali Grand Savings Scheme 2027 — four tiers from the posters.
UPDATE scheme_plans SET
  name = 'Deepavali Grand Savings Scheme 2027',
  description = 'Pay a fixed amount every month for 11 months. On Deepavali, receive gold worth a fixed amount, a silver coin, sweets & snacks, crackers and one gift of your choice.',
  gifts = ARRAY['Sweets & Snacks', 'Crackers', 'Gift (any one)'],
  gifts_value = NULL,
  silver_coin_grams = NULL
WHERE type = 'DIWALI';

DELETE FROM scheme_plan_monthly_amounts
  WHERE scheme_plan_id = (SELECT id FROM scheme_plans WHERE type = 'DIWALI')
    AND amount NOT IN (3000, 5000, 10000, 15000);

INSERT INTO scheme_plan_monthly_amounts (scheme_plan_id, amount, sort_order, gold_value, silver_grams, image_url)
SELECT p.id, t.amount, t.sort_order, t.gold_value, t.silver_grams, t.image_url
FROM scheme_plans p
CROSS JOIN (VALUES
  (3000,  0, 31500,  10, '/images/products/schemes/deepavali-3000.jpg'),
  (5000,  1, 52000,  20, '/images/products/schemes/deepavali-5000.jpg'),
  (10000, 2, 104000, 40, '/images/products/schemes/deepavali-10000.jpg'),
  (15000, 3, 156000, 60, '/images/products/schemes/deepavali-15000.jpg')
) AS t(amount, sort_order, gold_value, silver_grams, image_url)
WHERE p.type = 'DIWALI'
ON CONFLICT (scheme_plan_id, amount) DO UPDATE SET
  sort_order = EXCLUDED.sort_order,
  gold_value = EXCLUDED.gold_value,
  silver_grams = EXCLUDED.silver_grams,
  image_url = EXCLUDED.image_url;

COMMIT;

-- Item 16: where an order was placed (WEB / APP / STORE) for the admin activity report.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source varchar(10);
