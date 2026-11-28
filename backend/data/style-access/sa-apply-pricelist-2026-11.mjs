// Apply Style Access (vendor SA) dealer-cost changes from "Tier 4 Nov 2026.xlsx"
// (emailed by alex@style-access.com 2026-10-18, subject "Upcoming pricing -
// Effective 11/16/26", Gmail thread 1a150b2596977c77; fetched via
// fetch-attachments-2026-11.mjs). Previous costs dated from the Feb-2026 Q1
// list (backend/data/style-access-pricelist.txt, import-style-access.js).
//
// Cost derivation: the DB's live price_basis picks the candidate, with one
// SA-specific wrinkle: per_unit MOSAIC (UOM 'SH') rows store the PER-SQFT
// rate as cost (verified vs Feb list: ZELART01MOS 22.50/0.879=25.60,
// NLCOSRAIN 17.50/0.90=19.44, CLA2MACHER 6.25/0.932=6.71, SIMOROPEB
// 16.65/1.021=16.31 — SA was NOT in the 58d9820 cost×area conversion).
// This update PRESERVES that convention rather than silently repricing:
//   db per_sqft              -> Field SF Price, else UOM Price / SF per UOM
//   db per_unit, sheet 'SH'  -> same per-sqft rate (existing convention)
//   db per_unit, PC/EA/CT    -> UOM Price (true per-piece cost)
// NOTE for later cleanup: true per-sheet cost = UOM Price; current convention
// overstates cost for sheets <1sf. Same class as per-unit-carton /sf issue.
//
// Sheet rows with no DB match (NEW SERIES section) and DB SKUs absent from the
// sheet are reported to CSVs for separate review — NOT auto-created/dropped.
//
// Retail is re-derived through upsertPricing() house rules: 1.70x keystone,
// charm-to-9, $1.50 category floor. retail_locked rows keep their price.
// price_basis is NOT passed -> preserved.
//
//   node data/style-access/sa-apply-pricelist-2026-11.mjs [--apply]
//   (prod: docker exec -e DB_HOST=db flooring-api node data/style-access/sa-apply-pricelist-2026-11.mjs --apply)
// Without --apply it's a dry run (no writes, no backup).

import pg from 'pg';
import fs from 'fs';
import XLSX from 'xlsx';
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
const BACKUP = 'pricing_backup_sa_20261128';
const DIR = new URL('.', import.meta.url).pathname;
const XLSX_PATH = DIR + 'Tier 4 Nov 2026.xlsx';

function parseSheet() {
  const wb = XLSX.readFile(XLSX_PATH);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Tier 4'], { header: 1, defval: '' });
  const out = [];
  for (const r of rows) {
    const sku = String(r[1] || '').trim();
    const uom = String(r[6] || '').trim().toUpperCase();
    const uomPrice = typeof r[11] === 'number' ? r[11] : null;
    if (!sku || uomPrice == null) continue; // section headers, footer, blank rows
    const sfPerUom = typeof r[8] === 'number' ? r[8] : null;
    const fieldSf = typeof r[12] === 'number' ? r[12] : null;
    const unitCost = uomPrice;
    const sqftCost = fieldSf != null ? fieldSf
      : sfPerUom ? parseFloat((uomPrice / sfPerUom).toFixed(2)) : null;
    out.push({ series: String(r[0] || '').trim(), sku, desc: String(r[2] || '').trim(), uom, unitCost, sqftCost });
  }
  return out;
}

async function main() {
  const sheet = parseSheet();
  console.log(`Sheet priced rows: ${sheet.length}`);
  const bySku = new Map(sheet.map(r => [r.sku, r]));
  if (bySku.size !== sheet.length) console.warn(`  ! ${sheet.length - bySku.size} duplicate SKU codes in sheet`);

  const { rows: db } = await pool.query(
    `SELECT s.id AS sku_id, s.vendor_sku, pr.cost, pr.retail_price, pr.price_basis, pr.retail_locked
       FROM vendors v JOIN products p ON p.vendor_id = v.id
       JOIN skus s ON s.product_id = p.id
       JOIN pricing pr ON pr.sku_id = s.id
      WHERE v.code = 'SA'`);
  console.log(`DB SA pricing rows: ${db.length}`);

  const dbSkus = new Set(db.map(r => r.vendor_sku));
  const newInSheet = sheet.filter(r => !dbSkus.has(r.sku));
  const goneFromSheet = db.filter(r => !bySku.has(r.vendor_sku));

  const changes = [];
  let noBasisCost = 0;
  for (const d of db) {
    const n = bySku.get(d.vendor_sku);
    if (!n) continue;
    const newCost = d.price_basis === 'per_sqft' ? n.sqftCost
      : n.uom === 'SH' ? (n.sqftCost ?? n.unitCost)
      : n.unitCost;
    if (newCost == null) {
      noBasisCost++;
      console.warn(`  ! ${d.vendor_sku}: db basis ${d.price_basis} but sheet has no cost on that basis (UOM=${n.uom}) — skipping`);
      continue;
    }
    if (Math.abs(parseFloat(d.cost) - newCost) > 0.005) changes.push({ ...d, newCost });
  }

  const up = changes.filter(c => c.newCost > parseFloat(c.cost)).length;
  console.log(`Cost changes: ${changes.length} (${up} up, ${changes.length - up} down), ` +
    `${noBasisCost} basis-underivable skipped, ${newInSheet.length} sheet SKUs not in DB, ` +
    `${goneFromSheet.length} DB SKUs not in sheet`);

  // record artifacts
  fs.writeFileSync(DIR + 'sa-cost-diff-2026-11-28.csv', 'vendor_sku,old_cost,new_cost\n' +
    changes.map(c => `${c.vendor_sku},${c.cost},${c.newCost}`).join('\n') + '\n');
  fs.writeFileSync(DIR + 'sa-new-in-sheet-2026-11-28.csv', 'series,sku,desc,uom,unit_cost,sqft_cost\n' +
    newInSheet.map(r => `${r.series.replace(/,/g, ';')},${r.sku},"${r.desc.replace(/"/g, "'")}",${r.uom},${r.unitCost},${r.sqftCost ?? ""}`).join('\n') + '\n');
  fs.writeFileSync(DIR + 'sa-gone-from-sheet-2026-11-28.csv', 'vendor_sku,cost,retail_price\n' +
    goneFromSheet.map(r => `${r.vendor_sku},${r.cost},${r.retail_price}`).join('\n') + '\n');
  console.log('Wrote sa-cost-diff / sa-new-in-sheet / sa-gone-from-sheet CSVs.');

  const locked = changes.filter(c => c.retail_locked);
  if (locked.length) console.log(`  (${locked.length} retail_locked — cost updated, retail kept)`);

  if (!APPLY) {
    console.log('\nDRY RUN — first 15 planned changes:');
    for (const c of changes.slice(0, 15)) {
      console.log(`  ${c.vendor_sku.padEnd(16)} cost ${c.cost} -> ${c.newCost}  (retail now ${c.retail_price}, basis ${c.price_basis})`);
    }
    console.log('\nRe-run with --apply to back up + write.');
    await pool.end();
    return;
  }

  const ids = changes.map(c => c.sku_id);
  await pool.query(`DROP TABLE IF EXISTS ${BACKUP}`);
  await pool.query(`CREATE TABLE ${BACKUP} AS SELECT * FROM pricing WHERE sku_id = ANY($1::uuid[])`, [ids]);
  const { rows: [{ count }] } = await pool.query(`SELECT count(*) FROM ${BACKUP}`);
  console.log(`Backed up ${count} rows to ${BACKUP}.`);

  let done = 0;
  for (const c of changes) {
    await upsertPricing(pool, c.sku_id, { cost: c.newCost, retail_price: c.newCost * 2 });
    done++;
  }
  console.log(`Applied ${done} cost updates (retail re-derived via house rules).`);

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
