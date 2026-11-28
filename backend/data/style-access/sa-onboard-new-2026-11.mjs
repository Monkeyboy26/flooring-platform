// Onboard the 118 genuinely-new Style Access (SA) SKUs from "Tier 4 Nov
// 2026.xlsx" — 11 new series (ATLAS, CULTURA, KILIM, LUCIDUS, NEO, QUADRA,
// REGULA, STRATUM, STREAMLINE, TERRAZZO PLAY, + 2 Zellige Classique colors).
// INSERT-ONLY: skips any vendor_sku already in the DB, so the 359-row price
// update (sa-apply-pricelist-2026-11.mjs) and all prior refinements are left
// untouched. New = sheet vendor_sku not already under vendor SA.
//
// Conventions mirror scripts/import-style-access.js exactly:
//   - product key = (series, baseColor); category from Type/Material
//   - CT field tile  -> sell_by=sqft,  price_basis=per_sqft, cost = Field SF Price
//   - SH mesh mosaic -> sell_by=unit,  price_basis=per_unit, cost = PER-SQFT rate
//     (Field SF Price, else UOM Price / SF-per-sheet). This MATCHES the existing
//     SA mosaic rows, which store the per-sqft rate as cost (SA was never run
//     through the 58d9820 cost×area per-sheet conversion). Keeping new mosaics
//     identical means the eventual SA per-sheet cost cleanup fixes the whole
//     line in one uniform pass — see sa-apply-pricelist header + [[per-unit-carton-sf-rate]].
//   - packaging: sqft_per_box = SF/UOM (carton area for CT, single-sheet area
//     for SH), pieces_per_box = PC/CT, boxes_per_pallet = CT/PAL
//   - attributes: material, color, finish, size, width
//   - brand: SKU prefix CT* -> CommodiTile, else Lungarno (best signal from the
//     sheet, which carries no brand column; REVIEW — affects card display only)
//
// Retail routes through base.js upsertPricing(cost, retail=2*cost) -> house
// 1.70x keystone + charm-to-9 + $1.50 covering floor, identical to the
// price-update pass. Images fetched live from the style-access.com WooCommerce
// REST API (same source + SKU-in-excerpt match as the original importer).
//
//   node data/style-access/sa-onboard-new-2026-11.mjs [--apply]
//   (prod: docker exec -e DB_HOST=db flooring-api node data/style-access/sa-onboard-new-2026-11.mjs --apply)
// Dry run (default) prints the plan + image coverage; --apply inserts.

import pg from 'pg';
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
const DIR = new URL('.', import.meta.url).pathname;
const XLSX_PATH = DIR + 'Tier 4 Nov 2026.xlsx';

// Category UUIDs — verified present (same as scripts/import-style-access.js CAT)
const CAT = {
  porcelain: '650e8400-e29b-41d4-a716-446655440012',
  ceramic:   '650e8400-e29b-41d4-a716-446655440013',
  mosaic:    '650e8400-e29b-41d4-a716-446655440014',
  stone:     '650e8400-e29b-41d4-a716-446655440011',
  sundries:  '650e8400-e29b-41d4-a716-446655440110',
};
function getCategoryId(type, material) {
  if (type === 'Mosaic') return CAT.mosaic;
  if (type === 'Misc') return CAT.sundries;
  if (material.includes('Ceramic') || material === 'Terracotta') return CAT.ceramic;
  if (material.includes('Porcelain') || material.includes('Through-Body')) return CAT.porcelain;
  if (material === 'Glass') return CAT.mosaic;
  if (material === 'Natural Stone') return CAT.stone;
  return CAT.ceramic;
}
// getBaseColor / extractFinish copied verbatim from scripts/import-style-access.js
function getBaseColor(desc) {
  return desc
    .replace(/\b(Jolly|geometric|jolly|Trim|BN|Universal|OG|NHU)\b/gi, '')
    .replace(/\b(Flat|Dixie|Charleston|Swing)\b/gi, '')
    .replace(/\b(undulated|Undulated|extruded|pressed|antislip)\b/gi, '')
    .replace(/\bglazed\s+pol\.?\b/gi, '')
    .replace(/\bfinish\s+R\d+\b/gi, '')
    .replace(/\b(Flower\s+Deco|Deco|Audrey\s+D[eé]cor|Chloe\s+D[eé]cor)\b/gi, '')
    .replace(/\b(Gloss|Satin|Matte|matte|gloss|satin)\b/gi, '')
    .replace(/\b(Brick\s+Joint|loose|Cross\s+Hatch)\b/gi, '')
    .replace(/\b\d+in\b/gi, '')
    .replace(/\b\d+x\d+\b/gi, '')
    .replace(/[,.'"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function extractFinish(desc) {
  const tokens = [];
  for (const p of ['Flat', 'Dixie', 'Charleston', 'Swing']) if (new RegExp('\\b' + p + '\\b', 'i').test(desc)) tokens.push(p);
  if (/\bFlower\s+Deco\b/i.test(desc)) tokens.push('Flower Deco');
  else if (/\bDeco\b/i.test(desc)) tokens.push('Deco');
  for (const l of ['Brick Joint', 'Cross Hatch']) if (new RegExp('\\b' + l + '\\b', 'i').test(desc)) tokens.push(l);
  for (const q of ['Gloss', 'Satin', 'Matte']) if (new RegExp('\\b' + q + '\\b', 'i').test(desc)) tokens.push(q);
  return tokens.length ? tokens.join(' ') : null;
}

// SA-specific DB helpers — copied from scripts/import-style-access.js so the new
// rows share the existing conflict targets (products_vendor_collection_name_unique,
// skus.internal_sku, primary media). Pool passed in.
async function upsertProduct(vendorId, { name, collection, categoryId, descriptionShort, brandId }) {
  const res = await pool.query(`
    INSERT INTO products (vendor_id, name, collection, category_id, description_short, brand_id)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT ON CONSTRAINT products_vendor_collection_name_unique
    DO UPDATE SET category_id = EXCLUDED.category_id,
      description_short = COALESCE(EXCLUDED.description_short, products.description_short),
      brand_id = COALESCE(EXCLUDED.brand_id, products.brand_id), updated_at = CURRENT_TIMESTAMP
    RETURNING id, (xmax = 0) AS is_new`,
    [vendorId, name, collection, categoryId, descriptionShort || null, brandId || null]);
  return res.rows[0];
}
async function upsertSku(productId, { vendorSku, internalSku, variantName, sellBy, variantType }) {
  const res = await pool.query(`
    INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (internal_sku) DO UPDATE SET product_id = EXCLUDED.product_id,
      vendor_sku = COALESCE(EXCLUDED.vendor_sku, skus.vendor_sku),
      variant_name = COALESCE(EXCLUDED.variant_name, skus.variant_name),
      sell_by = EXCLUDED.sell_by, variant_type = EXCLUDED.variant_type, updated_at = CURRENT_TIMESTAMP
    RETURNING id, (xmax = 0) AS is_new`,
    [productId, vendorSku, internalSku, variantName, sellBy, variantType || null]);
  return res.rows[0];
}
async function upsertPackaging(skuId, { sqftPerBox, piecesPerBox, boxesPerPallet }) {
  if (!sqftPerBox) return;
  await pool.query(`
    INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box, boxes_per_pallet)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box = EXCLUDED.sqft_per_box,
      pieces_per_box = EXCLUDED.pieces_per_box, boxes_per_pallet = EXCLUDED.boxes_per_pallet`,
    [skuId, sqftPerBox, piecesPerBox || null, boxesPerPallet || null]);
}
const attrCache = new Map();
async function upsertAttribute(skuId, slug, value) {
  if (!value) return;
  if (!attrCache.has(slug)) {
    const r = await pool.query(`SELECT id FROM attributes WHERE slug = $1`, [slug]);
    attrCache.set(slug, r.rows.length ? r.rows[0].id : null);
  }
  const attrId = attrCache.get(slug);
  if (!attrId) return;
  await pool.query(`
    INSERT INTO sku_attributes (sku_id, attribute_id, value) VALUES ($1, $2, $3)
    ON CONFLICT (sku_id, attribute_id) DO UPDATE SET value = EXCLUDED.value`, [skuId, attrId, value]);
}
async function upsertMediaAsset(productId, skuId, url) {
  if (!url) return;
  await pool.query(`
    INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order)
    VALUES ($1, $2, 'primary', $3, $3, 0) ON CONFLICT DO NOTHING`, [productId, skuId || null, url]);
}

async function fetchImageMap() {
  const map = new Map();
  for (let page = 1; page <= 8; page++) {
    let products;
    try {
      const res = await fetch(`https://style-access.com/wp-json/wp/v2/product?per_page=100&page=${page}&_embed`);
      if (!res.ok) break;
      products = await res.json();
    } catch (e) { console.warn('  image fetch failed:', e.message); break; }
    if (!products.length) break;
    for (const p of products) {
      const m = (p.excerpt?.rendered || '').match(/SKU:\s*([A-Z0-9]+)/i);
      const img = p._embedded?.['wp:featuredmedia']?.[0]?.source_url;
      if (m && img) map.set(m[1].toUpperCase(), img);
    }
  }
  return map;
}

function parseSheet() {
  const wb = XLSX.readFile(XLSX_PATH);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Tier 4'], { header: 1, defval: '' });
  const out = [];
  for (const r of rows) {
    const sku = String(r[1] || '').trim();
    const uomPrice = typeof r[11] === 'number' ? r[11] : null;
    if (!sku || uomPrice == null) continue;
    const uom = String(r[6] || '').trim().toUpperCase();
    const sfPerUom = typeof r[8] === 'number' ? r[8] : null;
    const fieldSf = typeof r[12] === 'number' ? r[12] : null;
    out.push({
      series: String(r[0] || '').trim(), sku, desc: String(r[2] || '').trim(),
      size: String(r[3] || '').trim(), type: String(r[4] || '').trim(), material: String(r[5] || '').trim(),
      uom, piecesPerCt: typeof r[7] === 'number' ? r[7] : null, sfPerUom,
      ctPerPal: typeof r[9] === 'number' ? r[9] : null, uomPrice, fieldSf,
    });
  }
  return out;
}

async function main() {
  const sheet = parseSheet();
  const { rows: vrows } = await pool.query(`SELECT id FROM vendors WHERE code='SA'`);
  const vendorId = vrows[0].id;
  const { rows: ex } = await pool.query(
    `SELECT s.vendor_sku FROM skus s JOIN products p ON p.id=s.product_id WHERE p.vendor_id=$1`, [vendorId]);
  const existing = new Set(ex.map(r => r.vendor_sku));
  const { rows: brows } = await pool.query(
    `SELECT b.code, b.id FROM brands b JOIN vendor_brands vb ON vb.brand_id=b.id WHERE vb.vendor_id=$1`, [vendorId]);
  const brandByCode = Object.fromEntries(brows.map(b => [b.code, b.id]));

  const newRows = sheet.filter(r => !existing.has(r.sku));
  console.log(`Sheet rows: ${sheet.length} | already in DB: ${sheet.length - newRows.length} | NEW: ${newRows.length}`);

  const imageMap = await fetchImageMap();
  const imaged = newRows.filter(r => imageMap.has(r.sku.toUpperCase())).length;
  console.log(`WooCommerce image map: ${imageMap.size} site SKUs | NEW with image: ${imaged}/${newRows.length}`);

  // group by (series, baseColor)
  const groups = new Map();
  for (const r of newRows) {
    const baseColor = getBaseColor(r.desc) || r.desc;
    const key = `${r.series}|${baseColor}`;
    if (!groups.has(key)) groups.set(key, { series: r.series, baseColor, rows: [] });
    groups.get(key).rows.push(r);
  }
  console.log(`Grouped into ${groups.size} products across ${new Set(newRows.map(r => r.series)).size} series`);

  if (!APPLY) {
    const bySeries = {};
    for (const r of newRows) { const b = (bySeries[r.series] ??= { n: 0, img: 0 }); b.n++; if (imageMap.has(r.sku.toUpperCase())) b.img++; }
    console.log('\nPer series (skus, imaged):');
    for (const [s, v] of Object.entries(bySeries).sort()) console.log(`  ${s.padEnd(18)} ${v.n} skus, ${v.img} imaged`);
    console.log('\nSample products:');
    for (const g of [...groups.values()].slice(0, 12)) {
      const r0 = g.rows[0];
      console.log(`  [${getCategoryId(r0.type, r0.material).slice(-3)}] ${g.series} / ${g.baseColor}  (+${g.rows.length} sku, ${r0.type}/${r0.uom})`);
    }
    console.log('\nDRY RUN — re-run with --apply to insert.');
    await pool.end(); return;
  }

  let prodNew = 0, skuNew = 0, imagesLinked = 0;
  const brandReview = [];
  for (const g of groups.values()) {
    const r0 = g.rows.find(r => r.type !== 'Trim') || g.rows[0];
    const categoryId = getCategoryId(r0.type, r0.material);
    const brandCode = g.rows[0].sku.startsWith('CT') ? 'COMMODITILE' : 'LUNGARNO';
    const brandId = brandByCode[brandCode] || null;
    brandReview.push(`${g.series}/${g.baseColor} -> ${brandCode}`);

    const prod = await upsertProduct(vendorId, {
      name: g.baseColor, collection: g.series, categoryId,
      descriptionShort: `${g.series} - ${g.baseColor}`, brandId,
    });
    if (prod.is_new) prodNew++;

    for (const row of g.rows) {
      const isMosaic = row.type === 'Mosaic';
      const isSqft = row.type !== 'Trim' && row.type !== 'Misc' && !isMosaic;
      // SH mosaics: per-sqft rate as cost (matches existing SA convention)
      const sqftCost = row.fieldSf != null ? row.fieldSf
        : row.sfPerUom ? parseFloat((row.uomPrice / row.sfPerUom).toFixed(2)) : row.uomPrice;
      let cost, basis, sellBy;
      if (isSqft) { cost = row.fieldSf ?? sqftCost; basis = 'per_sqft'; sellBy = 'sqft'; }
      else if (isMosaic) { cost = sqftCost; basis = 'per_unit'; sellBy = 'unit'; }
      else { cost = row.uomPrice; basis = 'per_unit'; sellBy = 'unit'; }

      const sku = await upsertSku(prod.id, {
        vendorSku: row.sku, internalSku: `SA-${row.sku}`,
        variantName: `${row.desc} (${row.size})`, sellBy,
        variantType: row.type === 'Trim' ? 'accessory' : null,
      });
      if (sku.is_new) skuNew++;

      if (cost) await upsertPricing(pool, sku.id, { cost, retail_price: cost * 2, price_basis: basis });
      await upsertPackaging(sku.id, { sqftPerBox: row.sfPerUom, piecesPerBox: row.piecesPerCt, boxesPerPallet: row.ctPerPal });
      await upsertAttribute(sku.id, 'material', row.material);
      await upsertAttribute(sku.id, 'color', g.baseColor);
      const finish = extractFinish(row.desc);
      if (finish) await upsertAttribute(sku.id, 'finish', finish);
      if (row.size) { await upsertAttribute(sku.id, 'size', row.size); await upsertAttribute(sku.id, 'width', row.size); }

      const img = imageMap.get(row.sku.toUpperCase());
      if (img) { await upsertMediaAsset(prod.id, sku.id, img); imagesLinked++; }
    }
    // product-level fallback image from first available sku image in the group
    const firstImg = g.rows.map(r => imageMap.get(r.sku.toUpperCase())).find(Boolean);
    if (firstImg) await upsertMediaAsset(prod.id, null, firstImg);
  }

  console.log(`\nInserted ${prodNew} products, ${skuNew} SKUs, linked ${imagesLinked} SKU images.`);
  console.log(`Brand assignment (review): ${brandReview.length} products — ${brandReview.filter(b => b.includes('COMMODITILE')).length} CommodiTile, rest Lungarno`);
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
