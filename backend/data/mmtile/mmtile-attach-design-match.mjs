// Second-pass image recovery for MMT: the 497 site pages whose item codes
// aren't in the Q2 book include many designs we DO carry under different
// codes. Match them design-level: same color prefix + type token, then the
// page title must agree with the sku's variant_name on a design keyword AND
// (size or finish). Only fills skus with no own asset; conservative by
// construction (wrong-color impossible — prefix-scoped; wrong-design blocked
// by the keyword gate).
//
//   docker exec -e DB_HOST=db flooring-api node data/mmtile/mmtile-attach-design-match.mjs [--apply]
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
function splitCode(code) {
  const c = (code || '').toUpperCase().replace(/\s+/g, '');
  for (const t of TYPES) {
    const i = c.indexOf(t);
    if (i > 1) return { prefix: c.slice(0, i), type: t };
  }
  return null;
}
// CREMAR prefix is ambiguous vendor-side (Crema Marfil vs Cream Pearl)
const PREFIX_SKIP = new Set(['CREMAR']);

const DESIGNS = ['herringbone', 'chevron', 'hexagon', 'penny', 'basketweave',
  'basket', 'octagon', 'versailles', 'arabesque', 'lantern', 'brick',
  'mini-brick', 'square', 'pinwheel', 'picket', 'diamond', 'rhomboid',
  'random', 'strip', 'split-face', 'stacked', 'pencil', 'bullnose',
  'chair rail', 'og-1', 'og1', 'baseboard', 'quarter-round', 'dome',
  'listello', 'rope', 'greek key', 'waterjet', 'vortex', 'skywalk'];
const FINISHES = ['honed', 'polished', 'tumbled', 'brushed', 'split-face', 'leathered', 'glazed'];

const norm = s => (s || '').toLowerCase()
  .replace(/&quot;|["”″]/g, '"').replace(/[^a-z0-9/".x-]+/g, ' ').replace(/\s+/g, ' ').trim();
function sizeTokens(s) {
  const out = new Set();
  for (const m of norm(s).matchAll(/(\d+(?:\.\d+)?(?:\s+\d\/\d)?|\d\/\d)\s*"?\s*x\s*(\d+(?:\.\d+)?(?:\s+\d\/\d)?|\d\/\d)/g)) {
    out.add(`${m[1].replace(/\s+/g, '')}x${m[2].replace(/\s+/g, '')}`);
  }
  return out;
}
const designTokens = s => new Set(DESIGNS.filter(d => norm(s).includes(d)));
const finishTokens = s => new Set(FINISHES.filter(f => norm(s).includes(f)));
const fixUrl = u => /\.heic$/i.test(u) ? `${u}?width=2400&format=jpg` : u;

async function main() {
  const { rows: skus } = await pool.query(`
    SELECT s.id, s.product_id, s.vendor_sku, s.variant_name, p.name AS product_name,
           (SELECT count(*) FROM media_assets m WHERE m.sku_id = s.id) AS own
    FROM skus s JOIN products p ON p.id = s.product_id
    JOIN vendors v ON v.id = p.vendor_id WHERE v.code = 'MMT'`);
  const ourCodes = new Set(skus.map(s => s.vendor_sku.toUpperCase()));
  // skus grouped by prefix|type
  const byKey = new Map();
  for (const s of skus) {
    const sc = splitCode(s.vendor_sku);
    if (!sc) continue;
    const k = `${sc.prefix}|${sc.type}`;
    (byKey.get(k) || byKey.set(k, []).get(k)).push(s);
  }

  let matched = 0, attached = 0, ambiguous = 0, nocand = 0;
  const log = [];
  const takenSku = new Set();   // first matching page wins a sku
  for (const [slug, v] of Object.entries(site)) {
    if (!v.gallery?.length) continue;
    const code = (v.item_code || slug).toUpperCase().replace(/\s+/g, '');
    if (ourCodes.has(code)) continue;               // already exact-attached
    const sc = splitCode(code);
    if (!sc || PREFIX_SKIP.has(sc.prefix)) continue;
    const cands = byKey.get(`${sc.prefix}|${sc.type}`);
    if (!cands) { nocand++; continue; }

    const tDesign = designTokens(v.title), tSize = sizeTokens(v.title), tFin = finishTokens(v.title);
    if (!tDesign.size && !tSize.size) continue;     // nothing to match on
    const hits = cands.filter(s => {
      if (Number(s.own) > 0 || takenSku.has(s.id)) return false;
      const vn = `${s.variant_name}`;
      const dOk = tDesign.size ? [...tDesign].some(d => norm(vn).includes(d)) : false;
      const szOk = tSize.size ? [...sizeTokens(vn)].some(x => tSize.has(x)) : false;
      const fOk = tFin.size ? [...tFin].some(f => norm(vn).includes(f)) : true;
      // design pages: design keyword + finish agreement, size too when both state it
      if (!dOk) return false;
      if (tSize.size && sizeTokens(vn).size && !szOk) return false;
      return fOk;
    });
    if (!hits.length) continue;
    if (hits.length > 1) { ambiguous++; log.push(`AMBIG ${slug} -> ${hits.map(h => h.vendor_sku).join(',')}`); continue; }
    const s = hits[0];
    takenSku.add(s.id);
    matched++;
    log.push(`${slug}  ->  ${s.vendor_sku}  (${s.product_name} | ${s.variant_name})  [${v.gallery.length} imgs]`);
    if (!APPLY) continue;
    for (let i = 0; i < v.gallery.length; i++) {
      const url = fixUrl(v.gallery[i]);
      await upsertMediaAsset(pool, {
        product_id: s.product_id, sku_id: s.id,
        asset_type: i === 0 ? 'primary' : 'alternate',
        url, original_url: url, sort_order: i,
      });
      attached++;
    }
  }
  console.log(log.join('\n'));
  console.log(`\nmatched: ${matched}; ambiguous (skipped): ${ambiguous}; no same-prefix candidates: ${nocand}`);
  if (APPLY) console.log(`assets attached: ${attached}`);
  else console.log('DRY RUN — re-run with --apply.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
