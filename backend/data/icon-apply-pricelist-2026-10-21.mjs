// Apply Icon Tile (vendor ICON) dealer-cost changes from the 2026 General
// Pricelist V.4 (effective 2026-08-03, emailed by leo@icontileus.com 2026-10-14).
//
// Source: backend/data/icon-pricelist-diff-2026-10-21.csv (type=PRICE_CHANGE rows),
// produced by diffing the emailed xlsx against live pricing. Only the 103 SKUs
// whose vendor_sku matches the DB EXACTLY and whose cost changed are touched here;
// the 292 new-in-list and 218 only-in-DB (separate trim sheet) rows are left alone.
//
// Retail is re-derived through upsertPricing() so the house rules apply faithfully:
// 1.70x keystone (we hand it retail=2x cost so applyKeystone rewrites to 1.70x),
// charm-to-9, and the category margin floor (pavers/pool-coping = tile $1.50 floor).
// retail_locked rows keep their price (only lifted to floor). price_basis is NOT
// passed, so each row's existing basis is preserved.
//
//   docker exec -e DB_HOST=db flooring-api node data/icon-apply-pricelist-2026-10-21.mjs [--apply]
// Without --apply it's a dry run (no writes, no backup).

import pg from 'pg';
import fs from 'fs';
import { upsertPricing } from '../scrapers/base.js';

const { Pool } = pg;
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});

const APPLY = process.argv.includes('--apply');
const VENDOR_ID = '6ddc95b2-446d-46ac-8717-d6b509588570'; // Icon Tile
const BACKUP = 'pricing_backup_icon_20261021';
const CSV = new URL('./icon-pricelist-diff-2026-10-21.csv', import.meta.url).pathname;

function parseCsv(path) {
  const lines = fs.readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(',');
  return lines.slice(1).map(l => {
    // simple split is safe here: sizes contain no commas in this file
    const cols = l.split(',');
    const row = {};
    header.forEach((h, i) => { row[h] = cols[i]; });
    return row;
  });
}

async function main() {
  const rows = parseCsv(CSV).filter(r => r.type === 'PRICE_CHANGE');
  console.log(`CSV PRICE_CHANGE rows: ${rows.length}`);

  // Resolve sku_ids per vendor_sku within the ICON vendor.
  const changes = [];
  let missing = 0;
  for (const r of rows) {
    const newCost = parseFloat(r.new_price);
    const { rows: skus } = await pool.query(
      `SELECT s.id AS sku_id, pr.cost, pr.retail_price, pr.price_basis, pr.retail_locked
         FROM products p JOIN skus s ON s.product_id = p.id
         JOIN pricing pr ON pr.sku_id = s.id
        WHERE p.vendor_id = $1 AND s.vendor_sku = $2`,
      [VENDOR_ID, r.vendor_sku]);
    if (!skus.length) { missing++; console.warn(`  ! no DB sku for ${r.vendor_sku}`); continue; }
    for (const s of skus) changes.push({ ...s, vendor_sku: r.vendor_sku, newCost });
  }
  console.log(`Resolved ${changes.length} pricing rows to update (${missing} vendor_skus unresolved).`);
  const locked = changes.filter(c => c.retail_locked);
  if (locked.length) console.log(`  (${locked.length} are retail_locked — cost updated, retail only lifted if below floor)`);

  if (!APPLY) {
    console.log('\nDRY RUN — first 10 planned changes (old cost -> new cost; retail re-derived on apply):');
    for (const c of changes.slice(0, 10)) {
      console.log(`  ${c.vendor_sku.padEnd(16)} cost ${c.cost} -> ${c.newCost}  (retail now ${c.retail_price}, basis ${c.price_basis})`);
    }
    console.log('\nRe-run with --apply to back up + write.');
    await pool.end();
    return;
  }

  // Backup the exact rows we will touch (idempotent: drop + recreate).
  const ids = changes.map(c => c.sku_id);
  await pool.query(`DROP TABLE IF EXISTS ${BACKUP}`);
  await pool.query(
    `CREATE TABLE ${BACKUP} AS SELECT * FROM pricing WHERE sku_id = ANY($1::uuid[])`, [ids]);
  const { rows: [{ count }] } = await pool.query(`SELECT count(*) FROM ${BACKUP}`);
  console.log(`Backed up ${count} rows to ${BACKUP}.`);

  let done = 0;
  for (const c of changes) {
    // retail_price = 2x newCost triggers the 1.70x keystone rewrite; basis omitted
    // so the existing per_sqft/per_unit is preserved; category floor auto-resolved.
    await upsertPricing(pool, c.sku_id, { cost: c.newCost, retail_price: c.newCost * 2 });
    done++;
  }
  console.log(`Applied ${done} cost updates (retail re-derived via house rules).`);

  // Show a few before/after for sanity.
  const sample = changes.slice(0, 8).map(c => c.sku_id);
  const { rows: after } = await pool.query(
    `SELECT s.vendor_sku, pr.cost, pr.retail_price, round(pr.retail_price/NULLIF(pr.cost,0),2) ratio
       FROM skus s JOIN pricing pr ON pr.sku_id = s.id WHERE s.id = ANY($1::uuid[])
      ORDER BY s.vendor_sku`, [sample]);
  console.log('\nSample after:');
  for (const a of after) console.log(`  ${a.vendor_sku.padEnd(16)} cost ${a.cost} retail ${a.retail_price} (${a.ratio}x)`);

  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
