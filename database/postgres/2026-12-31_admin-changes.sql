-- Owner changes, 2026-12-31. Safe to run twice.
BEGIN;

-- 1. Admin ledger audit: who last edited a scheme payment row (recorded_by / created_at already exist).
ALTER TABLE savings_payments ADD COLUMN IF NOT EXISTS updated_by BIGINT;

-- 2. Marital status next to date_of_birth / anniversary_date (SINGLE | MARRIED, null = not given).
ALTER TABLE users ADD COLUMN IF NOT EXISTS marital_status VARCHAR(20);

-- 3. Wallet money credited with the birthday / anniversary wish (0 = wish only).
ALTER TABLE reward_config ADD COLUMN IF NOT EXISTS birthday_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE reward_config ADD COLUMN IF NOT EXISTS anniversary_amount NUMERIC(14,2) NOT NULL DEFAULT 0;

COMMIT;
