// Onboard ONLY the genuinely-new Icon Tile (ICON) SKUs from the rebuilt
// catalog.json (V.4 pricelist) — insert-only, never UPDATEs existing rows, so
// the 103 price changes already applied and all post-onboard refinements are
// untouched. New = catalog vendor_sku not already in the DB.
//
// Pricing routes through base.js upsertPricing(cost, retail=2*cost) → the house
// 1.70x keystone + charm-to-9 + category floor, identical to the price-update pass.
//
//   docker exec -e DB_HOST=db flooring-api node data/icon-onboard-new-2026-10-21.mjs [--apply]
// Dry run (default) prints the plan; --apply inserts.

import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { upsertPricing } from '../scrapers/base.js';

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
const VENDOR_ID = '6ddc95b2-446d-46ac-8717-d6b509588570';
const DATA = path.join(__dirname, 'icon');
const catalog = JSON.parse(fs.readFileSync(path.join(DATA, 'catalog.json'), 'utf8'));
let images = {}; try { images = JSON.parse(fs.readFileSync(path.join(DATA, 'images.json'), 'utf8')); } catch {}

const catCache = {};
async function catId(slug) {
  if (slug in catCache) return catCache[slug];
  const r = await pool.query('SELECT id FROM categories WHERE slug=$1', [slug]);
  return (catCache[slug] = r.rows.length ? r.rows[0].id : null);
}
const attrCache = new Map();
async function attrId(slug) {
  if (attrCache.has(slug)) return attrCache.get(slug);
  const r = await pool.query('SELECT id FROM attributes WHERE slug=$1', [slug]);
  const id = r.rows.length ? r.rows[0].id : null; attrCache.set(slug, id); return id;
}

async function main() {
  const { rows: brandRows } = await pool.query("SELECT id FROM brands WHERE code='ICON'");
  const brandId = brandRows[0]?.id || null;

  const { rows: ex } = await pool.query(
    `SELECT s.vendor_sku FROM skus s JOIN products p ON p.id=s.product_id WHERE p.vendor_id=$1`, [VENDOR_ID]);
  const existing = new Set(ex.map(r => r.vendor_sku));

  // Collect work: products that have at least one new sku.
  const work = [];
  for (const p of catalog) {
    const newSkus = p.skus.filter(s => !existing.has(s.vendor_sku));
    if (newSkus.length) work.push({ p, newSkus });
  }
  const totalNew = work.reduce((n, w) => n + w.newSkus.length, 0);
  console.log(`New SKUs to insert: ${totalNew} across ${work.length} products`);

  if (!APPLY) {
    for (const { p, newSkus } of work.slice(0, 40)) {
      const img = (images[p.slug] || images[p.name]);
      const hasImg = !!(img && (img.primary || (img.gallery || []).length));
      console.log(`  [${p.category_slug}] ${p.name}  (+${newSkus.length} sku, ${hasImg ? 'IMG' : 'no-img'})`);
    }
    console.log('\nDRY RUN — re-run with --apply to insert.');
    await pool.end(); return;
  }

  let prodNew = 0, prodReuse = 0, skuNew = 0, withImg = 0, noCat = new Set();
  for (const { p, newSkus } of work) {
    const categoryId = await catId(p.category_slug);
    if (!categoryId) { noCat.add(p.category_slug); continue; }

    // Resolve product: reuse existing (DO NOT modify it) or create a new active one.
    let prodId;
    const found = await pool.query(
      `SELECT id FROM products WHERE vendor_id=$1 AND collection IS NOT DISTINCT FROM $2 AND name=$3`,
      [VENDOR_ID, p.collection, p.name]);
    let createdProduct = false;
    if (found.rows.length) { prodId = found.rows[0].id; prodReuse++; }
    else {
      const ins = await pool.query(
        `INSERT INTO products (vendor_id, brand_id, name, collection, category_id, status, description_short, description_long)
         VALUES ($1,$2,$3,$4,$5,'active',$6,$7) RETURNING id`,
        [VENDOR_ID, brandId, p.name, p.collection, categoryId, (p.description || '').slice(0, 250), p.description || null]);
      prodId = ins.rows[0].id; prodNew++; createdProduct = true;
    }

    for (const s of newSkus) {
      const ins = await pool.query(
        `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
        [prodId, s.vendor_sku, s.internal_sku, s.variant_name, s.sell_by || 'unit', s.variant_type || null]);
      if (!ins.rows.length) continue; // already existed under this internal_sku — skip (insert-only)
      const skuId = ins.rows[0].id; skuNew++;
      // pricing via base.js: 2x cost triggers 1.70x keystone, basis explicit, floor auto
      await upsertPricing(pool, skuId, { cost: s.cost, retail_price: s.cost * 2, price_basis: s.price_basis });
      // packaging
      if (s.packaging && parseFloat(s.packaging.sqft_per_box) > 0) {
        await pool.query(
          `INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box=EXCLUDED.sqft_per_box, pieces_per_box=EXCLUDED.pieces_per_box`,
          [skuId, s.packaging.sqft_per_box, s.packaging.pieces_per_box || 1]);
      }
      // attrs
      const merged = { ...(p.attrs || {}), ...(s.attrs || {}) };
      for (const [slug, val] of Object.entries(merged)) {
        if (val == null || val === '') continue;
        const aid = await attrId(slug); if (!aid) continue;
        await pool.query(
          `INSERT INTO sku_attributes (sku_id, attribute_id, value) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id, attribute_id) DO UPDATE SET value=EXCLUDED.value`,
          [skuId, aid, String(val).trim()]);
      }
    }

    // product-level media only for products we just created (don't touch existing products' media)
    if (createdProduct) {
      const img = images[p.slug] || images[p.name];
      const primary = img && (img.primary || (img.gallery && img.gallery[0]));
      if (primary) {
        await pool.query(
          `INSERT INTO media_assets (product_id, asset_type, url, original_url, sort_order)
           VALUES ($1,'primary',$2,$2,0) ON CONFLICT DO NOTHING`, [prodId, primary]);
        const gal = (img.gallery || []).filter(u => u !== primary);
        for (let i = 0; i < gal.length && i < 5; i++)
          await pool.query(
            `INSERT INTO media_assets (product_id, asset_type, url, original_url, sort_order)
             VALUES ($1,'alternate',$2,$2,$3) ON CONFLICT DO NOTHING`, [prodId, gal[i], i + 1]);
        withImg++;
      }
    }
  }
  console.log(`\nProducts: ${prodNew} created, ${prodReuse} reused (unchanged)`);
  console.log(`SKUs inserted: ${skuNew}`);
  console.log(`New products with a primary image: ${withImg} (${prodNew - withImg} imageless)`);
  if (noCat.size) console.log(`! missing categories (skipped): ${[...noCat].join(', ')}`);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
