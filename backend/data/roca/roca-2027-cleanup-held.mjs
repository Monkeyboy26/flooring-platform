// Clean up the 18 rows roca-sync-2027.mjs held for review (3 sanity + 15 fallback),
// each PRICE VERIFIED against ROCA_USA_2027_PRICE_BOOK_PLII_JAN.pdf by reading the
// series' merged PRICE cell directly (the grid-band parser couldn't band these).
//
// Convention (confirmed: current DB cost == prior-book $/SF for per_unit mosaics
// with sheet!=1, e.g. UFCC124-12MT 4.50==4.5, UFCC170SABG 6.90==6.9 -> DIRECT,
// not x sheet-area): new_cost = the book's $/SF value, direct, on every basis.
//
// Notable: UFCC170/171/761SABG are genuine DROPS (placeholder 6.90 -> book
// 4.80/4.20); 074-SN4339 (Biscuit 3X3 corner) = 3.30 from the "3X3 BULLNOSE
// CORNER" group cell (20pc/1.25sf matches DB) — the parser had grabbed the
// Red Pepper sibling's 5.94 by mistake; UFCC124-12MT = 4.86 penny-round (parser
// had grabbed the 7.44 3D-picket above it).
//
// Retail re-derived via base.js house rules; price_basis preserved. Appends to
// the existing pricing_backup_roca_20261128 is avoided — backs up to a separate
// pricing_backup_roca_held_20261128. Idempotent (skips rows already at target).
//
//   node data/roca/roca-2027-cleanup-held.mjs [--apply]

import pg from 'pg';
import { upsertPricing } from '../../scrapers/base.js';

const { Pool } = pg;
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');
const VENDOR_ID = 'b898517d-1643-4158-a92f-bf494bb69ef0';
const BACKUP = 'pricing_backup_roca_held_20261128';

// vendor_sku -> verified book $/SF (direct). Page refs are the PL-II 2027 PDF.
const VERIFIED = {
  // per_sqft field/wall — series merged price cell
  'BRIW011-312': 2.64, 'BRIW311-312': 2.64,            // p5 Brickell 3x12 ($2.64, w/ Gris field)
  'GDV0A6O011': 3.36, 'GDV0H6O741': 3.36,              // p9 Colonial 8x48 ($3.36)
  'ICFEVE02-848': 3.12, 'UEVERGL1LCH': 3.12,           // p16 Everglade 8x48 ($3.12)
  'UHARMON312C': 2.64, 'UHARMON312L': 2.64,            // p17 Harmony 3x12 ($2.64, w/ Moka field)
  'UHARMON312U': 2.64, 'UHARMON312X': 2.64,
  // per_unit — direct
  '074-SN4339': 3.30,                                  // p14 Biscuit 3x3 SBN corner ($3.30 group)
  'UFCC124-12MT': 4.86, 'UFCC126-12MT': 4.86,          // p8 penny round 12x12 ($4.86)
  'UFCC161-12MT': 4.86, 'UFCC164-12MT': 4.86,          // p8 2" dots ($4.86)
  'UFCC170SABG': 4.80,                                 // p8 Black 3x3 hex ($4.80) — drop from 6.90
  'UFCC171SABG': 4.20, 'UFCC761SABG': 4.20,            // p8 White/TenderGray 3x3 hex ($4.20) — drop
};

async function main() {
  const skus = Object.keys(VERIFIED);
  const { rows } = await pool.query(
    `SELECT s.vendor_sku, s.id sku_id, pr.cost, pr.price_basis
       FROM skus s JOIN products p ON p.id=s.product_id JOIN pricing pr ON pr.sku_id=s.id
      WHERE p.vendor_id=$1 AND s.vendor_sku = ANY($2::text[])`, [VENDOR_ID, skus]);
  const bySku = new Map(rows.map(r => [r.vendor_sku, r]));

  const plan = [];
  for (const sku of skus) {
    const d = bySku.get(sku);
    if (!d) { console.warn(`  ! ${sku} not in DB`); continue; }
    const newCost = VERIFIED[sku];
    if (Math.abs(parseFloat(d.cost) - newCost) <= 0.005) continue;
    const pct = (newCost / parseFloat(d.cost) - 1) * 100;
    plan.push({ ...d, newCost, pct });
  }
  console.log(`Resolved ${rows.length}/${skus.length}; planned updates: ${plan.length}`);
  for (const p of plan) console.log(`  ${p.vendor_sku.padEnd(16)} ${p.cost} -> ${p.newCost}  (${p.pct > 0 ? '+' : ''}${p.pct.toFixed(1)}%, ${p.price_basis})`);

  if (!APPLY) { console.log('\nDRY RUN — re-run with --apply.'); await pool.end(); return; }

  const ids = plan.map(p => p.sku_id);
  await pool.query(`DROP TABLE IF EXISTS ${BACKUP}`);
  await pool.query(`CREATE TABLE ${BACKUP} AS SELECT * FROM pricing WHERE sku_id = ANY($1::uuid[])`, [ids]);
  console.log(`Backed up ${ids.length} rows to ${BACKUP}.`);
  for (const p of plan) await upsertPricing(pool, p.sku_id, { cost: p.newCost, retail_price: p.newCost * 2, price_basis: p.price_basis });
  console.log(`Applied ${plan.length} verified cost updates.`);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
