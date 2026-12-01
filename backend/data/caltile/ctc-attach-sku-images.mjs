// Attach per-COLOR swatch images at the SKU level for CTC multi-color products,
// from the vision color->image map (ctc-sku-color-picks.json) + the task export
// (ctc-sku-tasks.json, which carries color -> [sku ids] and the gallery URLs).
//
// Each color's chosen gallery image becomes the PRIMARY (sku_id set) for every
// sku of that color. Product-level media stays as the fallback for colors with
// no clean swatch (storefront COALESCE(si.url, pi.url, ...)). Idempotent: a sku
// that already has a sku-level caltilecenter primary is skipped.
//
//   node ctc-attach-sku-images.mjs [--apply]
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim', user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');
const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-sku-tasks.json'), 'utf8'));
const picks = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-sku-color-picks.json'), 'utf8'));

// Join by COLLECTION + color string (not product id) so this is portable across
// envs — prod mints different product/sku UUIDs. Products that share a collection
// share the same site gallery (same slug), so gallery indices match; their color
// vocabularies are distinct (tile vs trim vs slab), so merging colorImages by
// collection is unambiguous.
const colorImagesByColl = new Map();
for (const p of picks) {
  if (!p.colorImages) continue;
  const m = colorImagesByColl.get(p.collection) || {};
  Object.assign(m, p.colorImages);
  colorImagesByColl.set(p.collection, m);
}

async function main() {
  let skusImaged = 0, colorsMatched = 0, products = 0, skippedExisting = 0, badIdx = 0;
  const perProduct = [];
  for (const task of tasks) {
    const colorImages = colorImagesByColl.get(task.collection);
    if (!colorImages) continue;
    let pColors = 0, pSkus = 0;
    for (const [color, idx] of Object.entries(colorImages)) {
      const skuIds = task.colors[color];
      if (!skuIds || !Array.isArray(skuIds)) continue;          // unknown color -> ignore
      if (idx == null || idx < 0 || idx >= task.gallery.length) { badIdx++; continue; }
      const url = task.gallery[idx];
      colorsMatched++; pColors++;
      for (const skuId of skuIds) {
        const { rows: ex } = await pool.query(
          `SELECT 1 FROM media_assets WHERE sku_id=$1 AND source='caltilecenter.com' AND asset_type='primary'`, [skuId]);
        if (ex.length) { skippedExisting++; continue; }
        if (APPLY) await pool.query(
          `INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order, source)
           VALUES ($1,$2,'primary',$3,$3,0,'caltilecenter.com')`, [task.pid, skuId, url]);
        skusImaged++; pSkus++;
      }
    }
    if (pColors) { products++; perProduct.push(`${task.collection}: ${pColors} colors -> ${pSkus} skus`); }
  }
  console.log(`${APPLY ? 'Applied' : 'DRY'} per-sku attach: ${skusImaged} skus imaged across ${colorsMatched} color matches / ${products} products (skipped existing ${skippedExisting}, bad idx ${badIdx})`);
  for (const l of perProduct) console.log('  ' + l);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
