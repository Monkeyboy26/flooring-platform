// Reorder CTC product-level media per the vision picks (ctc-primary-picks.json):
// promote the best flat tile-face to PRIMARY (floated to the front so storefront
// cards, which pick the lowest sort_order, show it), mark room scenes LIFESTYLE,
// the rest ALTERNATE.
//
// Keyed by the SITE GALLERY ORDER (URL), reconstructed from ctc-site-images.json
// via the same collection->slug match as the attach step — NOT by product id or
// by the mutated sort_order. That makes it idempotent and portable across envs
// (prod mints different product UUIDs; sort_order changes on each run).
// Picks: [{collection, bestIndex, sceneIndices}].
//
//   node ctc-reorder-primaries.mjs [--apply]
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
const picks = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-primary-picks.json'), 'utf8'));
const site = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-site-images.json'), 'utf8'));

// ── gallery lookup (mirrors ctc-attach-images.mjs) ──────────────────────────
const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
  .replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const bySlug = new Map(), byTitle = new Map();
for (const [slug, v] of Object.entries(site)) {
  if (!v.gallery?.length) continue;
  bySlug.set(slug, v.gallery);
  const t = slugify(v.title.replace(/\s*[|–-].*$/, ''));
  if (t && !byTitle.has(t)) byTitle.set(t, v.gallery);
}
const ALIAS = {
  'camargue-limestone-blanco': 'camargue-blanco-limestone', 'bricola-chevron': 'bricola',
  'barcelona': 'barcellona', 'bella-casa': 'bellacasa', 'forge': 'forge-black',
  'tracks': 'track-out', 'minerali-cementi': 'minerali', 'country-home': 'coutry-home-blanco',
};
function galleryFor(collection) {
  const base = slugify(collection);
  for (const c of [base, ALIAS[base], base.replace(/-chevron$|-collection$/, ''), base.split('-')[0]]) {
    if (c && bySlug.has(c)) return bySlug.get(c);
    if (c && byTitle.has(c)) return byTitle.get(c);
  }
  return null;
}

async function main() {
  // Key picks by product NAME (portable + unique per product) so same-collection
  // tile/trim/mosaic/slab products can each get their own representative primary
  // (e.g. Alchimia field tile vs Alchimia quarter-round trim). Gallery is still
  // looked up by collection (products in a collection share the site gallery).
  const byName = new Map();
  for (const p of picks) if (p.name && !byName.has(p.name)) byName.set(p.name, p);

  const { rows: prods } = await pool.query(
    `SELECT p.id, p.name, p.collection FROM products p JOIN vendors v ON v.id=p.vendor_id
     WHERE v.code='CTC' AND EXISTS (SELECT 1 FROM media_assets m WHERE m.product_id=p.id AND m.source='caltilecenter.com')`);

  let changed = 0, same = 0, nopick = 0;
  for (const prod of prods) {
    const p = byName.get(prod.name);
    const gallery = galleryFor(prod.collection);
    if (!p || !gallery) { nopick++; continue; }
    const bi = Math.min(Math.max(0, p.bestIndex | 0), gallery.length - 1);
    const primaryUrl = gallery[bi];
    const sceneUrls = new Set((p.sceneIndices || []).filter(i => i !== bi).map(i => gallery[i]));
    const idxOf = new Map(gallery.map((u, i) => [u, i]));

    // product-level media ONLY (sku_id IS NULL) — the per-color sku-level
    // primaries (ctc-attach-sku-images) must not be touched by the reorder.
    const { rows } = await pool.query(
      `SELECT id, url, asset_type, sort_order FROM media_assets
       WHERE product_id=$1 AND sku_id IS NULL AND source='caltilecenter.com'`, [prod.id]);
    const targets = rows.map(a => {
      const isPrim = a.url === primaryUrl;
      return { id: a.id,
        want_type: isPrim ? 'primary' : (sceneUrls.has(a.url) ? 'lifestyle' : 'alternate'),
        want_sort: isPrim ? -1 : (idxOf.get(a.url) ?? 99),
        cur_type: a.asset_type, cur_sort: a.sort_order };
    });
    const dirty = targets.filter(t => t.cur_type !== t.want_type || t.cur_sort !== t.want_sort);
    same += targets.length - dirty.length;
    changed += dirty.length;
    if (APPLY && dirty.length) {
      // two-phase to dodge the (product_id, asset_type, sort_order) unique index:
      // park every row at a collision-free temp (alternate, 1000+n) first, then
      // set final values (targets are mutually unique, so no transient clash).
      let n = 0;
      for (const t of targets)
        await pool.query(`UPDATE media_assets SET asset_type='alternate', sort_order=$1 WHERE id=$2`, [1000 + n++, t.id]);
      for (const t of targets)
        await pool.query(`UPDATE media_assets SET asset_type=$1, sort_order=$2 WHERE id=$3`, [t.want_type, t.want_sort, t.id]);
    }
  }
  console.log(`${APPLY ? 'Applied' : 'DRY'} reorder: ${changed} assets changed, ${same} already correct, ${nopick} products without pick/gallery, over ${prods.length} imaged products`);
  const { rows: multi } = await pool.query(
    `SELECT p.collection, count(*) FILTER (WHERE m.asset_type='primary') np
     FROM media_assets m JOIN products p ON p.id=m.product_id JOIN vendors v ON v.id=p.vendor_id
     WHERE v.code='CTC' AND m.source='caltilecenter.com' AND m.sku_id IS NULL GROUP BY p.id,p.collection
     HAVING count(*) FILTER (WHERE m.asset_type='primary')<>1`);
  if (multi.length) console.log('WARN products without exactly 1 primary:', multi.map(r => `${r.collection}:${r.np}`).join(', '));
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
