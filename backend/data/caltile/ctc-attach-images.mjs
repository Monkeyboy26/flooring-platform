// Attach caltilecenter.com Wix galleries to CTC products (product-level media,
// sku_id = NULL — the site gallery is per-product, not per-color). Primary =
// the Wix cover image (gallery[0]); the rest become alternates (capped). Idempotent:
// products that already have media are skipped. External wixstatic URLs localise
// via the nightly image-mirror cron (like MMT/Bosphorus external URLs).
//
//   node ctc-attach-images.mjs            # dry-run match report
//   node ctc-attach-images.mjs --apply    # insert media (run in flooring-api)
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
// Attach the FULL gallery (galleries are <=15 imgs). The identity-aware reorder
// picks the representative primary — which is often a flat swatch/chart that sits
// LATE in the gallery (after the room scenes), so capping would drop it.
const MAXALT = 99;

const site = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-site-images.json'), 'utf8'));
const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
  .replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

// site slug -> gallery; also index by normalized title
const bySlug = new Map(), byTitle = new Map();
for (const [slug, v] of Object.entries(site)) {
  if (!v.gallery?.length) continue;
  bySlug.set(slug, v.gallery);
  const t = slugify(v.title.replace(/\s*[|–-].*$/, ''));  // drop trailing " | Cal Tile Center"
  if (t && !byTitle.has(t)) byTitle.set(t, v.gallery);
}

// manual aliases: our collection slug -> site slug (site reorders/renames a few)
const ALIAS = {
  'camargue-limestone-blanco': 'camargue-blanco-limestone',
  'bricola-chevron': 'bricola',
  'barcelona': 'barcellona',
  'bella-casa': 'bellacasa',
  'forge': 'forge-black',
  'tracks': 'track-out',
  'minerali-cementi': 'minerali',
  'country-home': 'coutry-home-blanco',
};

function matchGallery(collection) {
  const base = slugify(collection);
  const cands = [base, ALIAS[base], base.replace(/-chevron$|-collection$/, ''),
    base.split('-')[0]];
  for (const c of cands) {
    if (c && bySlug.has(c)) return { slug: c, gallery: bySlug.get(c) };
    if (c && byTitle.has(c)) return { slug: c + '(title)', gallery: byTitle.get(c) };
  }
  return null;
}

async function main() {
  const { rows: prods } = await pool.query(
    `SELECT p.id, p.name, p.collection, c.slug AS cat,
            (SELECT count(*) FROM media_assets m WHERE m.product_id = p.id AND m.sku_id IS NULL) AS have
     FROM products p JOIN vendors v ON v.id = p.vendor_id JOIN categories c ON c.id = p.category_id
     WHERE v.code = 'CTC' ORDER BY p.collection, p.name`);

  const matched = [], unmatched = [];
  // collapse to unique collections for matching (tile/mosaic/trim share a site page)
  for (const p of prods) {
    if (p.cat === 'grout' || p.cat === 'adhesives-sealants') { continue; }  // KIESEL handled separately
    const m = matchGallery(p.collection);
    if (m) matched.push({ ...p, ...m });
    else unmatched.push(p);
  }

  console.log(`CTC image attach — matched ${matched.length} products, unmatched ${unmatched.length} (KIESEL excluded)`);
  console.log('\nUNMATCHED collections:');
  const uniqU = [...new Set(unmatched.map(p => p.collection))].sort();
  console.log('  ' + uniqU.join(', '));

  if (!APPLY) {
    console.log('\nMATCHED (sample):');
    for (const m of matched.slice(0, 30))
      console.log(`  ${m.collection.padEnd(22)} -> ${m.slug.padEnd(26)} (${m.gallery.length} imgs)${m.have > 0 ? ' [HAS MEDIA-skip]' : ''}`);
    console.log('\nDRY RUN — re-run with --apply to insert product-level media.');
    await pool.end(); return;
  }

  let prodImaged = 0, assets = 0;
  for (const m of matched) {
    if (+m.have > 0) continue;                       // idempotent
    const imgs = m.gallery.slice(0, MAXALT + 1);
    for (let i = 0; i < imgs.length; i++) {
      await pool.query(
        `INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order, source)
         VALUES ($1, NULL, $2, $3, $3, $4, 'caltilecenter.com')`,
        [m.id, i === 0 ? 'primary' : 'alternate', imgs[i], i]);
      assets++;
    }
    prodImaged++;
  }
  console.log(`\nInserted media for ${prodImaged} products, ${assets} assets (external; mirror cron localises).`);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
