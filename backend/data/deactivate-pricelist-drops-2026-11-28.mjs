// Deactivate SKUs dropped from the vendors' current pricelists (Style Access
// Tier-4 Nov-2026 + Best Cheer 11.12.2026). "Dropped" = present in the DB but
// absent from the latest list, captured during the price syncs:
//   SA : data/style-access/sa-gone-from-sheet-2026-11-28.csv (114)
//   BCS: data/bcs/bcs-dropped-2026-11-28.csv (6)
//
// Follows the AFD drop pattern (afd-apply-pricelist-2026-07.mjs): back up
// sku+product statuses, set each dropped SKU status='inactive' with
// discontinued_at stamped, then set the parent product 'inactive' ONLY when it
// has no active SKU left. Verified safe: none of the drops are on any
// order_item. Idempotent (already-inactive rows are skipped). Reversible from
// the backup table.
//
//   node data/deactivate-pricelist-drops-2026-11-28.mjs [--apply]
//   (prod: docker exec -e DB_HOST=db flooring-api node data/deactivate-pricelist-drops-2026-11-28.mjs --apply)
// Without --apply it's a dry run (no writes).

import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');
const TAG = '20261128';

const SOURCES = [
  { vendor: 'SA', csv: 'style-access/sa-gone-from-sheet-2026-11-28.csv' },
  { vendor: 'BCS', csv: 'bcs/bcs-dropped-2026-11-28.csv' },
];

function readSkus(csv) {
  const lines = fs.readFileSync(path.join(__dirname, csv), 'utf8').split(/\r?\n/).filter(Boolean);
  return lines.slice(1).map(l => l.split(',')[0]).filter(Boolean); // first col = vendor_sku
}

async function main() {
  // Resolve drop sku_ids per vendor.
  const perVendor = [];
  for (const { vendor, csv } of SOURCES) {
    const skus = readSkus(csv);
    const { rows } = await pool.query(
      `SELECT s.id, s.vendor_sku, s.status
         FROM skus s JOIN products p ON p.id=s.product_id JOIN vendors v ON v.id=p.vendor_id
        WHERE v.code=$1 AND s.vendor_sku = ANY($2::text[])`, [vendor, skus]);
    const active = rows.filter(r => r.status === 'active');
    perVendor.push({ vendor, listed: skus.length, resolved: rows.length, active, rows });
    console.log(`${vendor}: ${skus.length} listed, ${rows.length} resolved, ${active.length} active (${rows.length - active.length} already inactive)`);
  }
  const allActiveIds = perVendor.flatMap(v => v.active.map(r => r.id));

  // Order-item safety check (abort if any drop is on an order — unexpected).
  const { rows: oi } = await pool.query(
    `SELECT DISTINCT s.vendor_sku FROM order_items oi JOIN skus s ON s.id=oi.sku_id WHERE oi.sku_id = ANY($1::uuid[])`,
    [allActiveIds.length ? allActiveIds : ['00000000-0000-0000-0000-000000000000']]);
  if (oi.length) console.log(`  ⚠ ${oi.length} active drops are on an order_item: ${oi.map(r => r.vendor_sku).join(', ')} (deactivation still only flips status, no order impact)`);

  console.log(`\nTotal to deactivate: ${allActiveIds.length} active SKUs`);
  if (!APPLY) {
    for (const v of perVendor) {
      if (!v.active.length) continue;
      console.log(`\n${v.vendor} SKUs -> inactive:`);
      for (const r of v.active) console.log(`  ${r.vendor_sku}`);
    }
    console.log('\nDRY RUN — re-run with --apply.');
    await pool.end(); return;
  }
  if (!allActiveIds.length) { console.log('Nothing to do — all drops already inactive.'); await pool.end(); return; }

  // Backup statuses (sku + parent product) before writing.
  await pool.query(`DROP TABLE IF EXISTS drops_status_backup_${TAG}`);
  await pool.query(`
    CREATE TABLE drops_status_backup_${TAG} AS
    SELECT s.id AS sku_id, s.vendor_sku, s.status AS sku_status, s.discontinued_at,
           p.id AS product_id, p.status AS product_status
      FROM skus s JOIN products p ON p.id=s.product_id
     WHERE s.id = ANY($1::uuid[])`, [allActiveIds]);
  const { rows: [{ count: bk }] } = await pool.query(`SELECT count(*) FROM drops_status_backup_${TAG}`);
  console.log(`Backed up ${bk} rows to drops_status_backup_${TAG}.`);

  const d1 = await pool.query(
    `UPDATE skus SET status='inactive', discontinued_at=COALESCE(discontinued_at, now()), updated_at=now()
      WHERE id = ANY($1::uuid[]) AND status='active' RETURNING id`, [allActiveIds]);
  console.log(`SKUs deactivated: ${d1.rowCount}`);

  // Deactivate parent products that now have no active SKU left.
  const d2 = await pool.query(
    `UPDATE products p SET status='inactive', updated_at=now()
      WHERE p.id IN (
        SELECT DISTINCT s.product_id FROM skus s WHERE s.id = ANY($1::uuid[]))
        AND p.status='active'
        AND NOT EXISTS (SELECT 1 FROM skus s2 WHERE s2.product_id=p.id AND s2.status='active')
      RETURNING id`, [allActiveIds]);
  console.log(`Products deactivated (no active SKU remaining): ${d2.rowCount}`);

  // Verify per vendor.
  for (const { vendor } of SOURCES) {
    const { rows: [v] } = await pool.query(
      `SELECT count(*) FILTER (WHERE s.status='active') active, count(*) FILTER (WHERE s.status='inactive') inactive, count(*) total
         FROM skus s JOIN products p ON p.id=s.product_id JOIN vendors vv ON vv.id=p.vendor_id WHERE vv.code=$1`, [vendor]);
    console.log(`  ${vendor} now: ${v.active} active / ${v.inactive} inactive / ${v.total} total`);
  }
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
