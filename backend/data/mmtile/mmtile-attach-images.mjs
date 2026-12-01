// Attach mmtilestone.com gallery images to MMT skus.
// Input: mmtile-site-images.json (mmtile-crawl-site.py) — slug -> {item_code,
// codes, gallery}. Match: page's own item_code (uppercased) -> our vendor_sku
// (exact; our -N dedup suffixes also try their base code). Gallery imgs attach
// SKU-level: first primary, rest alternate; external URL in url+original_url
// (mirror cron localizes later, BCS pattern). .heic sources get Shopify CDN
// transcode params (?width=2400&format=jpg) — our pipeline can't read heic.
// Idempotent: skus that already have any media_asset are skipped.
//
//   docker exec -e DB_HOST=db flooring-api node data/mmtile/mmtile-attach-images.mjs [--apply]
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

const fixUrl = u => /\.heic$/i.test(u) ? `${u}?width=2400&format=jpg` : u;

async function main() {
  const { rows: skus } = await pool.query(`
    SELECT s.id, s.product_id, s.vendor_sku,
           (SELECT count(*) FROM media_assets m WHERE m.sku_id = s.id) AS own_assets
    FROM skus s JOIN products p ON p.id = s.product_id
    JOIN vendors v ON v.id = p.vendor_id
    WHERE v.code = 'MMT'`);
  const byCode = new Map(skus.map(s => [s.vendor_sku.toUpperCase(), s]));

  // site page -> best-matching sku
  let pageHit = 0, pageMiss = 0, skuSeen = new Set(), attached = 0, already = 0;
  const misses = [];
  for (const [slug, v] of Object.entries(site)) {
    if (!v.gallery || !v.gallery.length) continue;
    const cands = [];
    if (v.item_code) cands.push(v.item_code.toUpperCase().replace(/\s+/g, ''));
    cands.push(slug.toUpperCase().replace(/-/g, '_'), slug.toUpperCase());
    for (const c of v.codes || []) cands.push(c.toUpperCase().replace(/\s+/g, ''));
    const sku = cands.map(c => byCode.get(c)).find(Boolean);
    if (!sku) { pageMiss++; misses.push(`${slug} code=${v.item_code}`); continue; }
    if (skuSeen.has(sku.id)) continue;
    skuSeen.add(sku.id);
    pageHit++;
    if (Number(sku.own_assets) > 0) { already++; continue; }
    if (!APPLY) continue;
    for (let i = 0; i < v.gallery.length; i++) {
      const url = fixUrl(v.gallery[i]);
      await upsertMediaAsset(pool, {
        product_id: sku.product_id, sku_id: sku.id,
        asset_type: i === 0 ? 'primary' : 'alternate',
        url, original_url: url, sort_order: i,
      });
      attached++;
    }
  }
  console.log(`pages with gallery: ${Object.values(site).filter(v => v.gallery?.length).length}`);
  console.log(`matched to a sku: ${pageHit}; unmatched: ${pageMiss}; sku already had assets: ${already}`);
  if (APPLY) console.log(`assets attached: ${attached}`);
  else console.log('DRY RUN — re-run with --apply.');
  if (misses.length) {
    fs.writeFileSync(path.join(__dirname, 'mmtile-image-misses.txt'), misses.join('\n'));
    console.log(`unmatched pages -> mmtile-image-misses.txt (${misses.length})`);
  }
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
