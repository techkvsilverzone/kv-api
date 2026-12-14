-- 2026-12-14: rate change log + referrals + Smart Plan bonus grams. Idempotent; every statement is inside the transaction.
-- Dry run:  sed 's/^COMMIT;/ROLLBACK;/' this-file | docker exec -i kvs-postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
-- Apply:    docker exec -i kvs-postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" < this-file
BEGIN;

-- 1. Every rate save (morning, noon, evening...) is kept; metal_rates stays one row per day.
CREATE TABLE IF NOT EXISTS metal_rate_changes (
  id             BIGSERIAL PRIMARY KEY,
  rate_date      DATE NOT NULL,
  metal          VARCHAR(20) NOT NULL,
  karat          INTEGER,
  rate_per_gram  NUMERIC(14,4) NOT NULL,
  rate_per_kg    NUMERIC(14,2) NOT NULL,
  updated_by     VARCHAR(200),
  changed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_metal_rate_changes_date ON metal_rate_changes (rate_date DESC, changed_at DESC);

-- Seed with the last saved value of each existing day (earlier same-day values were overwritten).
INSERT INTO metal_rate_changes (rate_date, metal, karat, rate_per_gram, rate_per_kg, updated_by, changed_at)
SELECT r.rate_date, r.metal, r.karat, r.rate_per_gram, r.rate_per_kg, r.updated_by, r.updated_at
FROM metal_rates r
WHERE NOT EXISTS (SELECT 1 FROM metal_rate_changes c);

-- 2. Referrals: the referrer's mobile on the referred customer.
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_phone VARCHAR(15);

-- 3. Smart Plan bonus is now shown as metal at the payment's rate (passbook devident rate/weight).
UPDATE savings_payments
SET devident_material_rate = material_rate,
    devident_material_weight = ROUND(devident_amount / material_rate, 3)
WHERE devident_amount > 0 AND devident_material_rate = 0 AND material_rate > 0;

COMMIT;
