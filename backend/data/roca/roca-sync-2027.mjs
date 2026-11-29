// Apply ROCA USA 2027 Price Book PL-II (effective 2027-01-01, emailed by
// ivan.bailon@rocatileusa.com 2026-11-25). Successor to the II-JUL book applied
// 2026-11-08 (efff0a0). The Dune and LVT-Evolux 2027 books matched ZERO of our
// SKUs (lines we don't carry) and are out of scope.
//
// Source: roca-2027-plii-parsed.csv (vendor_sku,price,pages,source), produced by
// parse-roca-pricebook-2027.py (grid-band parse of ROCA_USA_2027_PRICE_BOOK_PLII_JAN.pdf).
// Only source=band rows are used; the 15 'fallback' (nearest-in-block) rows are
// written to a review CSV, never auto-applied.
//
// Cost rule (book lists $/SF; verified against live costs on both bases):
//   per_sqft                       -> new_cost = parsed ($/SF, direct)
//   per_unit, pieces_per_box = 1   -> new_cost = parsed x sqft_per_box (slab area)
//   per_unit, pieces_per_box > 1   -> new_cost = parsed (per-piece, direct)
// Samples all land ~+7-11% (FWM0A57371 3.18->3.42; UARBISBN312 4.32->4.80;
// F1OE030371 9.88->10.92; UGRCM163126 slab 777.05->856.40).
//
// Sanity guard: a computed change outside -5%..+40% is treated as a likely
// misparse -> written to the review CSV, NOT applied. Retail re-derived via
// base.js house rules; price_basis preserved; retail_locked kept. Backup
// pricing_backup_roca_20261128 before writing.
//
//   node data/roca/roca-sync-2027.mjs [--apply]

import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { upsertPricing } from '../../scrapers/base.js';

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
const VENDOR_ID = 'b898517d-1643-4158-a92f-bf494bb69ef0';
const BACKUP = 'pricing_backup_roca_20261128';
const PARSED = path.join(__dirname, 'roca-2027-plii-parsed.csv');
const MIN_PCT = -5, MAX_PCT = 40;

function readParsed() {
  const lines = fs.readFileSync(PARSED, 'utf8').split(/\r?\n/).filter(Boolean);
  const hdr = lines[0].split(',');
  const iSku = hdr.indexOf('vendor_sku'), iPrice = hdr.indexOf('price'), iSrc = hdr.indexOf('source');
  return lines.slice(1).map(l => {
    const c = l.split(',');
    return { vendor_sku: c[iSku], price: parseFloat(c[iPrice]), source: c[iSrc] };
  });
}

async function main() {
  const parsed = readParsed();
  const band = parsed.filter(r => r.source === 'band' && isFinite(r.price));
  const fallbackRows = parsed.filter(r => r.source !== 'band');
  console.log(`Parsed rows: ${parsed.length} (band ${band.length}, fallback ${fallbackRows.length})`);

  const { rows: db } = await pool.query(
    `SELECT s.vendor_sku, s.id sku_id, pr.cost, pr.retail_price, pr.price_basis, pr.retail_locked,
            pk.sqft_per_box, pk.pieces_per_box
       FROM skus s JOIN products p ON p.id=s.product_id
       JOIN pricing pr ON pr.sku_id=s.id LEFT JOIN packaging pk ON pk.sku_id=s.id
      WHERE p.vendor_id=$1`, [VENDOR_ID]);
  const dbBySku = new Map(db.map(r => [r.vendor_sku, r]));

  const changes = [], review = [], unmatched = [];
  for (const r of band) {
    const d = dbBySku.get(r.vendor_sku);
    if (!d) { unmatched.push(r.vendor_sku); continue; }
    let newCost;
    if (d.price_basis === 'per_sqft') newCost = r.price;
    else if ((d.pieces_per_box ?? 0) === 1 && d.sqft_per_box) newCost = +(r.price * parseFloat(d.sqft_per_box)).toFixed(2);
    else newCost = r.price; // per_unit per-piece
    const oldCost = parseFloat(d.cost);
    if (!(oldCost > 0)) { review.push({ ...d, newCost, reason: 'no/zero old cost' }); continue; }
    const pct = (newCost / oldCost - 1) * 100;
    if (Math.abs(newCost - oldCost) <= 0.005) continue; // no change
    if (pct < MIN_PCT || pct > MAX_PCT) { review.push({ ...d, newCost, pct, reason: `pct ${pct.toFixed(1)} out of [${MIN_PCT},${MAX_PCT}]` }); continue; }
    changes.push({ ...d, newCost, pct });
  }

  const up = changes.filter(c => c.pct > 0).length;
  console.log(`Changes: ${changes.length} (${up} up, ${changes.length - up} down) | review-held: ${review.length} | band skus not in DB: ${unmatched.length}`);

  fs.writeFileSync(path.join(__dirname, 'roca-2027-cost-diff.csv'),
    'vendor_sku,old_cost,new_cost,pct,price_basis\n' +
    changes.map(c => `${c.vendor_sku},${c.cost},${c.newCost},${c.pct.toFixed(1)},${c.price_basis}`).join('\n') + '\n');
  fs.writeFileSync(path.join(__dirname, 'roca-2027-review.csv'),
    'vendor_sku,old_cost,new_cost,price_basis,pieces_per_box,sqft_per_box,reason\n' +
    review.map(c => `${c.vendor_sku},${c.cost ?? ''},${c.newCost},${c.price_basis},${c.pieces_per_box ?? ''},${c.sqft_per_box ?? ''},"${c.reason}"`).join('\n') + '\n' +
    fallbackRows.map(c => `${c.vendor_sku},,,,,,"fallback parse (nearest-in-block)"`).join('\n') + '\n');

  if (!APPLY) {
    const pcts = changes.map(c => c.pct).sort((a, b) => a - b);
    if (pcts.length) console.log(`pct spread: min ${pcts[0].toFixed(1)} / median ${pcts[Math.floor(pcts.length / 2)].toFixed(1)} / max ${pcts[pcts.length - 1].toFixed(1)}`);
    console.log('\nFirst 12 changes:');
    for (const c of changes.slice(0, 12)) console.log(`  ${c.vendor_sku.padEnd(16)} ${c.cost} -> ${c.newCost}  (${c.pct > 0 ? '+' : ''}${c.pct.toFixed(1)}%, ${c.price_basis})`);
    console.log(`\nWrote roca-2027-cost-diff.csv (${changes.length}) + roca-2027-review.csv (${review.length + fallbackRows.length}).`);
    console.log('DRY RUN — re-run with --apply.');
    await pool.end(); return;
  }

  const ids = changes.map(c => c.sku_id);
  await pool.query(`DROP TABLE IF EXISTS ${BACKUP}`);
  await pool.query(`CREATE TABLE ${BACKUP} AS SELECT * FROM pricing WHERE sku_id = ANY($1::uuid[])`, [ids]);
  const { rows: [{ count }] } = await pool.query(`SELECT count(*) FROM ${BACKUP}`);
  console.log(`Backed up ${count} rows to ${BACKUP}.`);

  let done = 0;
  for (const c of changes) {
    await upsertPricing(pool, c.sku_id, { cost: c.newCost, retail_price: c.newCost * 2, price_basis: c.price_basis });
    done++;
  }
  console.log(`Applied ${done} cost updates (retail re-derived via house rules). ${review.length + fallbackRows.length} held for review.`);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
