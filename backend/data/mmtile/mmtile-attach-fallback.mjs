// Product-level image fallback for MMT products left unimaged by the exact
// sku-code attach (mmtile-attach-images.mjs). MM item codes are
// {COLOR}{TYPE}{NUM} (CAPMOL1501, AFYWHTTIL1205). A site page whose code
// shares the product's COLOR prefix + TYPE token shows the same colorway in
// the same form, so its gallery is color-accurate at product level even when
// the exact sku isn't in the Q2 book. Only applied for TIL/PAV/COP/LED
// (color-level types); mosaics/moldings/borders are design-specific and
// skipped. Assets land product-level (sku_id NULL), first image primary.
//
//   docker exec -e DB_HOST=db flooring-api node data/mmtile/mmtile-attach-fallback.mjs [--apply]
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { upsertMediaAsset } from '../../scrapers/base.js';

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
const site = JSON.parse(fs.readFileSync(path.join(__dirname, 'mmtile-site-images.json'), 'utf8'));

const TYPES = ['CHKR', 'ACCS', 'MODCOP', 'COMLED', 'TIL', 'MOS', 'MOL', 'BOR', 'LED', 'COP', 'PAV'];
const OK_TYPES = new Set(['TIL', 'PAV', 'COP', 'MODCOP', 'LED', 'COMLED']);
function splitCode(code) {
  if (!code) return null;
  const c = code.toUpperCase().replace(/\s+/g, '');
  for (const t of TYPES) {
    const i = c.indexOf(t);
    if (i > 1) return { prefix: c.slice(0, i), type: t };
  }
  return null;
}
const normType = t => t === 'MODCOP' ? 'COP' : t === 'COMLED' ? 'LED' : t;
// vendor reuses the CREMAR prefix for Crema Marfil (marble) AND Cream Pearl
// (limestone) — a prefix match would hang the wrong stone's photo
const PRODUCT_SKIP = new Set(['Cream Pearl Limestone Tile']);
const fixUrl = u => /\.heic$/i.test(u) ? `${u}?width=2400&format=jpg` : u;

// site pages indexed by prefix|type (largest gallery wins)
const pageByKey = new Map();
for (const [slug, v] of Object.entries(site)) {
  if (!v.gallery?.length) continue;
  const sc = splitCode(v.item_code || slug);
  if (!sc) continue;
  const key = `${sc.prefix}|${normType(sc.type)}`;
  const cur = pageByKey.get(key);
  if (!cur || v.gallery.length > cur.gallery.length) pageByKey.set(key, { slug, ...v });
}

async function main() {
  const { rows: prods } = await pool.query(`
    SELECT p.id, p.name,
           array_agg(DISTINCT s.vendor_sku) AS codes,
           (SELECT count(*) FROM media_assets m WHERE m.product_id = p.id) AS assets
    FROM products p JOIN vendors v ON v.id = p.vendor_id
    JOIN skus s ON s.product_id = p.id
    WHERE v.code = 'MMT'
    GROUP BY p.id, p.name`);

  let hit = 0, attached = 0, skippedType = 0, noPage = 0;
  for (const p of prods) {
    if (Number(p.assets) > 0 || PRODUCT_SKIP.has(p.name)) continue;
    // candidate (prefix,type) pairs from the product's own sku codes
    const pairs = new Map();
    for (const code of p.codes) {
      const sc = splitCode(code);
      if (sc) pairs.set(`${sc.prefix}|${normType(sc.type)}`, sc);
    }
    let page = null, pairType = null;
    for (const [key, sc] of pairs) {
      if (!OK_TYPES.has(sc.type) && !OK_TYPES.has(normType(sc.type))) continue;
      const cand = pageByKey.get(key);
      if (cand) { page = cand; pairType = sc.type; break; }
    }
    if (!page) {
      const anyOk = [...pairs.values()].some(sc => OK_TYPES.has(sc.type) || OK_TYPES.has(normType(sc.type)));
      anyOk ? noPage++ : skippedType++;
      continue;
    }
    hit++;
    console.log(`${p.name}  <-  /products/${page.slug} (${page.gallery.length} imgs)`);
    if (!APPLY) continue;
    for (let i = 0; i < page.gallery.length; i++) {
      const url = fixUrl(page.gallery[i]);
      await upsertMediaAsset(pool, {
        product_id: p.id, sku_id: null,
        asset_type: i === 0 ? 'primary' : 'alternate',
        url, original_url: url, sort_order: i,
      });
      attached++;
    }
  }
  console.log(`\nfallback-imaged products: ${hit}; no matching page: ${noPage}; design-specific (skipped): ${skippedType}`);
  if (APPLY) console.log(`assets attached: ${attached}`);
  else console.log('DRY RUN — re-run with --apply.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
