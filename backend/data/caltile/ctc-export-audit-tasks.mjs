// Export identity-aware image-audit tasks for ALL imaged CTC products:
// [{pid, collection, name, colors:[names], gallery:[url...], currentPrimary:idx}].
// Gallery = full site gallery via the same collection->slug match as attach.
//   node ctc-export-audit-tasks.mjs [--stdout]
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
const site = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-site-images.json'), 'utf8'));
const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
  .replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const bySlug = new Map(), byTitle = new Map();
for (const [slug, v] of Object.entries(site)) {
  if (!v.gallery?.length) continue;
  bySlug.set(slug, v.gallery);
  const t = slugify(v.title.replace(/\s*[|–-].*$/, ''));
  if (t && !byTitle.has(t)) byTitle.set(t, v.gallery);
}
const ALIAS = { 'camargue-limestone-blanco': 'camargue-blanco-limestone', 'bricola-chevron': 'bricola',
  'barcelona': 'barcellona', 'bella-casa': 'bellacasa', 'forge': 'forge-black', 'tracks': 'track-out',
  'minerali-cementi': 'minerali', 'country-home': 'coutry-home-blanco' };
function galleryFor(c) {
  const base = slugify(c);
  for (const x of [base, ALIAS[base], base.replace(/-chevron$|-collection$/, ''), base.split('-')[0]]) {
    if (x && bySlug.has(x)) return bySlug.get(x);
    if (x && byTitle.has(x)) return byTitle.get(x);
  } return null;
}
const baseUrl = u => (u || '').split('/v1/')[0];

const { rows } = await pool.query(`
  SELECT p.id pid, p.collection, p.name,
         array_remove(array_agg(DISTINCT sa.value), NULL) colors,
         (SELECT m.url FROM media_assets m WHERE m.product_id=p.id AND m.sku_id IS NULL
            AND m.source='caltilecenter.com' AND m.asset_type='primary' ORDER BY m.sort_order LIMIT 1) cur_primary
  FROM products p JOIN vendors v ON v.id=p.vendor_id
  JOIN skus s ON s.product_id=p.id
  LEFT JOIN sku_attributes sa ON sa.sku_id=s.id AND sa.attribute_id=(SELECT id FROM attributes WHERE slug='color')
  WHERE v.code='CTC'
    AND EXISTS (SELECT 1 FROM media_assets m WHERE m.product_id=p.id AND m.source='caltilecenter.com')
  GROUP BY p.id, p.collection, p.name ORDER BY p.collection`);

const tasks = [];
for (const r of rows) {
  const gallery = galleryFor(r.collection);
  if (!gallery) continue;
  const cur = baseUrl(r.cur_primary);
  tasks.push({
    pid: r.pid, collection: r.collection, name: r.name,
    colors: r.colors, gallery,
    currentPrimary: gallery.findIndex(u => u === cur),
  });
}
await pool.end();
const out = JSON.stringify(tasks, null, 1);
if (process.argv.includes('--stdout')) process.stdout.write(out);
else { fs.writeFileSync(path.join(__dirname, 'ctc-audit-tasks.json'), out); console.log(`exported ${tasks.length} imaged products -> ctc-audit-tasks.json`); }
