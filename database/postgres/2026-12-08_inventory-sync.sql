-- 2026-12-08 inventory sync. Idempotent: safe to re-run; every statement is inside the transaction.
-- inventory.current_stock is the source of truth; products.quantity becomes its mirror (the API
-- now writes both in one statement), and every product with stock gets an "Opening stock" ledger row.
-- Dry run:  sed 's/^COMMIT;/ROLLBACK;/' this-file | docker exec -i kvs-postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
-- Apply:    docker exec -i kvs-postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" < this-file
BEGIN;

-- 1. An inventory row for every product, seeded from products.quantity when missing.
INSERT INTO inventory (product_id, current_stock)
SELECT p.id, GREATEST(p.quantity, 0)
FROM products p
WHERE NOT EXISTS (SELECT 1 FROM inventory i WHERE i.product_id = p.id);

-- 2. products.quantity mirrors inventory.
UPDATE products p
SET quantity = i.current_stock
FROM inventory i
WHERE i.product_id = p.id AND p.quantity IS DISTINCT FROM i.current_stock;

-- 3. One "Opening stock" IN row per product that has stock and no ledger rows yet,
--    recorded against the first admin account (performed_by is NOT NULL).
INSERT INTO inventory_transactions (type, product_id, quantity, reason, performed_by, date)
SELECT 'IN', i.product_id, i.current_stock, 'Opening stock',
       (SELECT u.id FROM users u WHERE u.is_admin ORDER BY u.id LIMIT 1), NOW()
FROM inventory i
WHERE i.current_stock > 0
  AND NOT EXISTS (SELECT 1 FROM inventory_transactions t WHERE t.product_id = i.product_id)
  AND EXISTS (SELECT 1 FROM users u WHERE u.is_admin);

COMMIT;
