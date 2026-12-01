// Fix CTC edge-trim pieces mis-classified as per-sqft field tile because the
// vendor sheet printed their unit as "S/F" (Altea "Sky Edgestick (JOLLY)").
// Move each such sku into its collection's Trim product, set per_unit +
// variant_type=accessory, and drop the (bogus) packaging row. Portable (keyed
// by vendor code + name) + idempotent.
//   docker exec -e DB_HOST=db flooring-api node data/caltile/ctc-fix-jolly-basis.mjs [--apply]
import pg from 'pg';
import path from 'path';
import { fileURLToPath } from 'url';
import { slugify } from '../../scrapers/base.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim', user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');
const TRIM_RE = `(jolly|edgestick|quarter[ ]*round|bullnose|pencil|listello|chair[ ]*rail|cove[ ]*base)`;

async function main() {
  const { rows: v } = await pool.query(`SELECT id FROM vendors WHERE code='CTC'`);
  if (!v.length) { console.log('no CTC vendor'); return; }
  const vendorId = v[0].id;
  const { rows: tc } = await pool.query(`SELECT id FROM categories WHERE slug='trim-accessories'`);
  const trimCatId = tc[0].id;
  const { rows: br } = await pool.query(`SELECT id FROM brands WHERE lower(name)='cal tile center'`);
  const brandId = br[0]?.id || null;

  // mis-classified: per_sqft trim-named skus (not already accessory)
  const { rows: bad } = await pool.query(`
    SELECT s.id sku_id, s.variant_name, s.variant_type, p.id prod_id, p.collection, p.name prod_name,
           pr.price_basis, pr.cost
    FROM skus s JOIN products p ON p.id=s.product_id
    LEFT JOIN pricing pr ON pr.sku_id=s.id
    WHERE p.vendor_id=$1 AND s.variant_name ~* $2
      AND (pr.price_basis='per_sqft' OR COALESCE(s.variant_type,'')<>'accessory' OR s.sell_by<>'unit')`, [vendorId, TRIM_RE]);

  if (!bad.length) { console.log('nothing to fix (0 mis-classified trim skus).'); await pool.end(); return; }
  console.log(`${APPLY ? 'FIX' : 'DRY'}: ${bad.length} trim sku(s) to correct`);
  for (const r of bad) {
    const trimName = `${r.collection} Trim`;
    console.log(`  ${r.prod_name} / ${r.variant_name}  [${r.price_basis}, type=${r.variant_type || 'null'}] -> ${trimName} (per_unit, accessory)`);
    if (!APPLY) continue;

    // find or create the collection's Trim product
    let { rows: tp } = await pool.query(`SELECT id FROM products WHERE vendor_id=$1 AND name=$2`, [vendorId, trimName]);
    let trimProdId = tp[0]?.id;
    if (!trimProdId) {
      const base = slugify(trimName); let slug = base, n = 1;
      for (;;) { const c = await pool.query(`SELECT 1 FROM products WHERE slug=$1`, [slug]); if (!c.rows.length) break; slug = `${base}-ctc${n === 1 ? '' : n}`; n++; }
      const ins = await pool.query(
        `INSERT INTO products (vendor_id, brand_id, name, collection, category_id, status, slug)
         VALUES ($1,$2,$3,$4,$5,'active',$6) RETURNING id`,
        [vendorId, brandId, trimName, r.collection, trimCatId, slug]);
      trimProdId = ins.rows[0].id;
      console.log(`    created product ${trimName}`);
    }
    await pool.query(`UPDATE skus SET product_id=$1, variant_type='accessory', sell_by='unit' WHERE id=$2`, [trimProdId, r.sku_id]);
    await pool.query(`UPDATE pricing SET price_basis='per_unit' WHERE sku_id=$1`, [r.sku_id]);
    await pool.query(`DELETE FROM packaging WHERE sku_id=$1`, [r.sku_id]);
    // if the old tile product is now empty, deactivate it
    const { rows: left } = await pool.query(`SELECT count(*)::int n FROM skus WHERE product_id=$1`, [r.prod_id]);
    if (left[0].n === 0) { await pool.query(`UPDATE products SET status='inactive' WHERE id=$1`, [r.prod_id]); console.log(`    old product ${r.prod_name} now empty -> inactive`); }
  }
  console.log('done.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
