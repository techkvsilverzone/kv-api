-- 2026-12-23: estimates, buyer PAN/GSTIN, wallet + referral rewards, scheme holder name,
-- payment mode on manual collections, purchase bills. Idempotent; every statement is inside the transaction.
-- Dry run:  sed 's/^COMMIT;/ROLLBACK;/' this-file | docker exec -i kvs-postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
-- Apply:    docker exec -i kvs-postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" < this-file
BEGIN;

-- 1. Bills: a sale without GST is an ESTIMATE (EST-YYYY-NNNNNN), with GST an INVOICE (INV-...).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS bill_type VARCHAR(10) NOT NULL DEFAULT 'INVOICE';
-- Earlier no-GST in-store sales keep their INV number but are estimates.
UPDATE orders SET bill_type = 'ESTIMATE'
WHERE channel = 'OFFLINE' AND tax_amount = 0 AND bill_type = 'INVOICE';

-- 2. Bills above Rs 50,000 carry the buyer's PAN (individual) or GSTIN (company).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_type VARCHAR(12);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_pan VARCHAR(10);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_gstin VARCHAR(15);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_company VARCHAR(200);

-- 3. Wallet: credits (joining bonus, referral reward) and debits (spent on an order).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS wallet_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount      NUMERIC(14,2) NOT NULL,          -- + credit, - debit
  kind        VARCHAR(20) NOT NULL,            -- JOINING_BONUS | REFERRAL | ORDER | ADJUSTMENT
  note        TEXT NOT NULL DEFAULT '',
  order_id    BIGINT REFERENCES orders(id) ON DELETE SET NULL,
  related_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_wallet_transactions_user ON wallet_transactions (user_id, created_at DESC);
-- One joining bonus per account; one referral reward per referred account.
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_joining_bonus ON wallet_transactions (user_id) WHERE kind = 'JOINING_BONUS';
CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_referral ON wallet_transactions (related_user_id) WHERE kind = 'REFERRAL';

CREATE TABLE IF NOT EXISTS reward_config (
  key                    VARCHAR(50) PRIMARY KEY DEFAULT 'global',
  referral_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  referral_amount        NUMERIC(14,2) NOT NULL DEFAULT 100,
  joining_bonus_enabled  BOOLEAN NOT NULL DEFAULT FALSE,
  joining_bonus_amount   NUMERIC(14,2) NOT NULL DEFAULT 100,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO reward_config (key) VALUES ('global') ON CONFLICT (key) DO NOTHING;

-- 4. Scheme holder: one mobile can hold schemes for several family members.
ALTER TABLE savings_accounts ADD COLUMN IF NOT EXISTS holder_name VARCHAR(200);

-- 5. Manual collections keep the mode (CASH/UPI/CARD/BANK) and an optional reference.
ALTER TABLE savings_payments ADD COLUMN IF NOT EXISTS reference VARCHAR(100);
-- The schema doc can't see CHECK constraints: if one limits method to ONLINE/CASH on the server,
-- swap it for the five modes so UPI/Card/Bank collections can be saved.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'savings_payments'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%method%'
  LOOP
    EXECUTE format('ALTER TABLE savings_payments DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE savings_payments ADD CONSTRAINT ck_savings_payments_method
  CHECK (method IN ('ONLINE', 'CASH', 'UPI', 'CARD', 'BANK')) NOT VALID; -- old rows aren't re-checked

-- 6. Purchases: suppliers and their bills; recording a bill adds the stock.
CREATE TABLE IF NOT EXISTS suppliers (
  id          BIGSERIAL PRIMARY KEY,
  name        VARCHAR(200) NOT NULL,
  gstin       VARCHAR(15),
  phone       VARCHAR(20),
  address     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_name ON suppliers (LOWER(name));

CREATE TABLE IF NOT EXISTS purchase_bills (
  id            BIGSERIAL PRIMARY KEY,
  supplier_id   BIGINT NOT NULL REFERENCES suppliers(id),
  bill_number   VARCHAR(100) NOT NULL,
  bill_date     DATE NOT NULL,
  subtotal      NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_amount    NUMERIC(14,2) NOT NULL DEFAULT 0,
  total         NUMERIC(14,2) NOT NULL DEFAULT 0,
  payment_status VARCHAR(10) NOT NULL DEFAULT 'UNPAID', -- PAID | UNPAID
  notes         TEXT,
  attachment_url TEXT,
  created_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- A supplier's bill number is entered once.
CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_bills_supplier_no ON purchase_bills (supplier_id, LOWER(bill_number));
CREATE INDEX IF NOT EXISTS ix_purchase_bills_date ON purchase_bills (bill_date DESC, id DESC);

CREATE TABLE IF NOT EXISTS purchase_bill_items (
  id            BIGSERIAL PRIMARY KEY,
  bill_id       BIGINT NOT NULL REFERENCES purchase_bills(id) ON DELETE CASCADE,
  product_id    BIGINT REFERENCES products(id) ON DELETE SET NULL,
  description   VARCHAR(300) NOT NULL,
  quantity      INTEGER NOT NULL,
  weight        NUMERIC(14,3) NOT NULL DEFAULT 0,   -- total grams on this line
  rate_per_gram NUMERIC(14,4) NOT NULL DEFAULT 0,
  amount        NUMERIC(14,2) NOT NULL,             -- taxable value of the line
  gst_percent   NUMERIC(6,2) NOT NULL DEFAULT 0,
  gst_amount    NUMERIC(14,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_purchase_bill_items_bill ON purchase_bill_items (bill_id);
CREATE INDEX IF NOT EXISTS ix_purchase_bill_items_product ON purchase_bill_items (product_id);

-- 7. Second shop number on the bills.
UPDATE invoice_config SET company_phone = company_phone || ', (+91) 90922 24666', updated_at = NOW()
WHERE company_phone <> '' AND company_phone NOT LIKE '%90922%';

COMMIT;
