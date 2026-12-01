// Export per-SKU image-matching tasks for CTC multi-color products:
// [{pid, collection, slug, gallery:[url...], colors:{colorValue:[skuId...]}}].
// Gallery = full site gallery (ctc-site-images.json) via the same collection->
// slug match as the attach step. Only products with >=2 distinct colors.
//   node ctc-export-sku-tasks.mjs  -> ctc-sku-tasks.json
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

const { rows } = await pool.query(`
  SELECT p.id pid, p.name, p.collection,
         s.id sku_id, COALESCE(sa.value,'(none)') color
  FROM products p JOIN vendors v ON v.id=p.vendor_id
  JOIN skus s ON s.product_id=p.id
  LEFT JOIN sku_attributes sa ON sa.sku_id=s.id AND sa.attribute_id=(SELECT id FROM attributes WHERE slug='color')
  WHERE v.code='CTC' AND s.status='active' AND COALESCE(s.variant_type,'')<>'accessory'
    AND EXISTS (SELECT 1 FROM media_assets m WHERE m.product_id=p.id AND m.source='caltilecenter.com')
  ORDER BY p.collection`);

const byPid = new Map();
for (const r of rows) {
  if (!byPid.has(r.pid)) byPid.set(r.pid, { pid: r.pid, name: r.name, collection: r.collection, colors: {} });
  (byPid.get(r.pid).colors[r.color] ||= []).push(r.sku_id);
}
// ALL imaged products (incl. single-color — the user wants per-sku throughout)
const tasks = [];
for (const p of byPid.values()) {
  const gallery = galleryFor(p.collection);
  if (!gallery) continue;
  const ncolor = Object.keys(p.colors).filter(c => c !== '(none)').length;
  tasks.push({ ...p, slug: slugify(p.collection), gallery, multicolor: ncolor >= 2 });
}
await pool.end();
// --stdout: print JSON only (for envs whose container mount is read-only — pipe
// to the file on the host: `node ctc-export-sku-tasks.mjs --stdout > ctc-sku-tasks.json`)
if (process.argv.includes('--stdout')) {
  process.stdout.write(JSON.stringify(tasks, null, 1));
} else {
  fs.writeFileSync(path.join(__dirname, 'ctc-sku-tasks.json'), JSON.stringify(tasks, null, 1));
  console.log(`exported ${tasks.length} multi-color products -> ctc-sku-tasks.json`);
  for (const t of tasks.slice(0, 8)) console.log(`  ${t.collection}: ${Object.keys(t.colors).length} colors, ${t.gallery.length} imgs`);
}
