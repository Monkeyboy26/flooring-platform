// Per-SKU CTC images: give each color its own swatch, cropping from labeled
// charts when no clean standalone swatch exists. Reads ctc-sku-crop-specs.json
// (vision output) keyed by product NAME + color string:
//   { name, collection, colorSpecs: { "<color>": {mode:"full", index} |
//                                                  {mode:"crop", index, box:[x,y,w,h]} } }
// box = fractional [x,y,w,h] within gallery[index] (0..1).
//
// For "full": attach gallery[index] url directly (external wixstatic).
// For "crop": download gallery[index], sharp.extract the box, write a square
//   JPEG to uploads/ctc/<pid>-<colorslug>.jpg, attach /uploads/ctc/... .
// Attaches as the sku-level PRIMARY for every sku of that color (overwrites a
// prior caltilecenter sku primary so re-runs converge). Product-level media is
// untouched (stays as fallback). Idempotent: same spec -> same file + url.
//
//   node ctc-crop-attach-skus.mjs [--apply]
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim', user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');
// bump when the crop RENDERING changes (resize/aspect) to bust image caches
const CROP_VER = 2;
const specs = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-sku-crop-specs.json'), 'utf8'));
const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-sku-tasks.json'), 'utf8'));
// color -> [skuIds] + gallery, keyed by product name (unique)
const taskByName = new Map(tasks.map(t => [t.name, t]));

// uploads dir: resolve to the app's uploads/ctc (works in-container at /app/uploads)
const UPLOADS = process.env.UPLOADS_PATH
  ? path.join(process.env.UPLOADS_PATH, 'ctc')
  : path.resolve(__dirname, '../../uploads/ctc');
fs.mkdirSync(UPLOADS, { recursive: true });

const slugc = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

async function fetchBuf(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 2000) return b; }
    } catch {}
  }
  return null;
}

async function main() {
  let skusImaged = 0, cropsMade = 0, fullAttach = 0, products = 0, skipped = 0, errors = 0;
  const lines = [];
  for (const spec of specs) {
    const task = taskByName.get(spec.name);
    if (!task || !spec.colorSpecs) continue;
    let pSkus = 0;
    for (const [color, cs] of Object.entries(spec.colorSpecs)) {
      const skuIds = task.colors[color];
      if (!skuIds || !Array.isArray(skuIds)) { continue; }
      const gi = cs.index;
      if (gi == null || gi < 0 || gi >= task.gallery.length) { continue; }
      const srcUrl = task.gallery[gi];

      let attachUrl;
      if (cs.mode === 'crop' && Array.isArray(cs.box) && cs.box.length === 4) {
        const file = `${task.pid}-${slugc(color)}.jpg`;
        const outPath = path.join(UPLOADS, file);
        // ?v busts every cache layer (api/img disk + nginx img_cache + SW) when
        // a crop is regenerated under the same filename — the proxy strips the
        // query for the local file path but keys its cache on the full URL.
        attachUrl = `/uploads/ctc/${file}?v=${CROP_VER}`;
        if (APPLY) {
          try {
            // Fetch the chart at the SAME square framing the vision agent saw
            // (al_c crops to square) but at 2000px, so a labeled cell has ~2x the
            // pixels of the old w_1200 — sharper crops, far less upscaling.
            const buf = await fetchBuf(srcUrl + '/v1/fill/w_2000,h_2000,al_c,q_95/s.jpg')
              || await fetchBuf(srcUrl + '/v1/fill/w_1200,h_1200,al_c,q_90/s.jpg') || await fetchBuf(srcUrl);
            if (!buf) { errors++; continue; }
            const meta = await sharp(buf).metadata();
            const W = meta.width, H = meta.height;
            let [x, y, w, h] = cs.box;
            const left = Math.max(0, Math.round(x * W)), top = Math.max(0, Math.round(y * H));
            const width = Math.min(W - left, Math.round(w * W)), height = Math.min(H - top, Math.round(h * H));
            if (width < 8 || height < 8) { errors++; continue; }
            // Preserve the cell's NATIVE aspect ratio — never cover-crop to a
            // square (that zoomed wide cells ~5x into an unrecognizable blur).
            // fit:inside + withoutEnlargement keeps the full tile face at source
            // resolution; the storefront shows wide/tall swatches with
            // object-fit:contain (handleProductImgLoad), so nothing is cropped.
            await sharp(buf).extract({ left, top, width, height })
              .resize(1000, 1000, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 88 }).toFile(outPath);
            cropsMade++;
          } catch (e) { errors++; continue; }
        } else cropsMade++;
      } else {
        attachUrl = srcUrl;                       // full external swatch
        fullAttach++;
      }

      for (const skuId of skuIds) {
        if (APPLY) {
          // overwrite any existing caltilecenter sku primary so re-runs converge
          await pool.query(
            `DELETE FROM media_assets WHERE sku_id=$1 AND source='caltilecenter.com' AND asset_type='primary'`, [skuId]);
          await pool.query(
            `INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order, source)
             VALUES ($1,$2,'primary',$3,$3,0,'caltilecenter.com')`,
            [task.pid, skuId, attachUrl]);
        }
        skusImaged++; pSkus++;
      }
    }
    if (pSkus) { products++; lines.push(`${spec.name}: ${Object.keys(spec.colorSpecs).length} colors -> ${pSkus} skus`); }
  }
  console.log(`${APPLY ? 'Applied' : 'DRY'}: ${skusImaged} skus imaged / ${products} products; crops ${cropsMade}, full ${fullAttach}, errors ${errors}`);
  for (const l of lines) console.log('  ' + l);
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
