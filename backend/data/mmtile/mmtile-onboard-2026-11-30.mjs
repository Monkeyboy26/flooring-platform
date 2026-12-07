// Onboard MM Tile & Stone (MMT, Anaheim) from the Q2-2026 wholesale price book
// (parse-mmtile-pricelist.py -> mmtile-raw.json). Insert-only; re-runs skip
// existing vendor_skus. Creates vendor MMT + brand MM Tile & Stone if absent
// (hidden/white-label, like BCS).
//
// Modeling (mirrors Stone Pride):
//   - Field tile "Sq. Ft."      -> sell_by=unit, per_sqft, sqft_per_box=piece area
//   - Mosaics "Sheet"           -> sell_by=unit, per_unit (sheet price), coverage
//                                  from "(1 Sheet = X Sq. Ft.)" when stated else 1.0
//   - Moldings/Borders "In.Ft." -> sell_by=unit, per_unit, variant_type=accessory
//                                  (12" pieces: price/ln.ft == price/piece)
//   - Checkers "Box N PC each (X Sq.ft.)" -> sell_by=box, per_sqft, sqft_per_box=X,
//                                  pieces_per_box=2N (N pieces of EACH color)
//   - Porcelain "Box (X SF)"    -> sell_by=box, per_sqft, sqft_per_box=X
//   - "Piece(s)"                -> per_unit (+ sqft coverage when stated)
//   Retail routes through base.js upsertPricing (retail=2x in -> 1.70x keystone
//   + charm + margin floors), same as BCS/Tarkett/Icon onboards.
//
// Row fixes: two vendor lines render at the same y and merge in the parser
// (LAGBLUTIL1818H+LAGBLUTIL18x36H, ZELLIGE2X5_5-20+ZELLIGE4X4-1) -> split here.
// Vendor dup item codes (59, e.g. GRABASTIL1224H on both 12x24 and 24x24) get
// a -2/-3 suffix. Pages 124-126 (fabrication labor pricing) intentionally
// excluded. 'Calytone' = vendor typo for Claytone.
//
//   docker exec -e DB_HOST=db flooring-api node data/mmtile/mmtile-onboard-2026-11-30.mjs [--apply]
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { upsertPricing, slugify } from '../../scrapers/base.js';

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
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'mmtile-raw.json'), 'utf8'));

// ── Row cleanup ──────────────────────────────────────────────────────────
const straighten = s => String(s || '')
  .replace(/[“”″]/g, '"').replace(/[‘’]/g, "'")
  .replace(/–|—/g, '-').replace(/\s+/g, ' ').trim();
// collapse immediate duplicate words ("Tile Tile", "SheetSheet" handled upstream)
const dedupeWords = s => s.replace(/\b(\S+)( \1\b)+/g, '$1');
const clean = s => dedupeWords(straighten(s));
const money = t => {
  const m = String(t || '').match(/\$?\s*([\d,]+(?:\.\d+)?)/);
  return m ? parseFloat(m[1].replace(/,/g, '')) : null;
};
// "3\" x 6\"", "8 1/2\" x 10\"", "9.84\" x 11.81\"", "12x24" -> sqft per piece
function num(tok) {
  tok = tok.trim().replace(/"/g, '');
  let m = tok.match(/^(\d+)\s+(\d+)\/(\d+)$/);           // 8 1/2
  if (m) return +m[1] + +m[2] / +m[3];
  m = tok.match(/^(\d+)\/(\d+)$/);                        // 5/8
  if (m) return +m[1] / +m[2];
  m = tok.match(/^\d+(\.\d+)?$/);
  return m ? parseFloat(tok) : null;
}
function pieceSqft(size) {
  const m = clean(size).replace(/"/g, '').match(/^([\d\s./]+?)\s*[xX]\s*([\d\s./]+)$/);
  if (!m) return null;
  const a = num(m[1]), b = num(m[2]);
  return a && b ? +(a * b / 144).toFixed(4) : null;
}
const titleCase = s => s.split(/\s+/).map(w =>
  /^[A-Z0-9&/()-]+$/.test(w) && w.length > 2
    ? w.charAt(0) + w.slice(1).toLowerCase() : w).join(' ')
  .replace(/\bTerracota\b/i, 'Terracotta');

let rows = raw.rows.map(r => ({
  ...r,
  item_code: clean(r.item_code).toUpperCase(),
  collection: clean(r.collection).replace(/\bCalytone\b/g, 'Claytone'),
  material: clean(r.material),
  type: clean(r.type),
  size: clean(r.size).replace(/\s*[xX]\s*/, '" x ').replace(/""/g, '"')
    // normalize bare "12x24" -> keep simple: re-clean below
    ,
  thickness: clean(r.thickness),
  finish: clean(r.finish),
  description: clean(r.description),
  price: money(r.price),
  sold_by: clean(r.sold_by),
}));
// size normalization pass 2: ensure WxH both quoted or plain
rows.forEach(r => {
  let s = r.size.replace(/\s*[xX]\s*/g, ' x ').replace(/" x (\d)/g, '" x $1');
  s = s.replace(/(\d(?:[\d\s./]*))\s*x\s*/g, '$1 x ').replace(/\s+/g, ' ').trim();
  r.size = s;
});

// split the same-y merged line (two vendor rows share one baseline on p48)
const MERGE_FIXES = {
  'LAGBLUTIL1818H LAGBLUTIL18X36H': [
    { item_code: 'LAGBLUTIL1818H', size: '18" x 18"', thickness: '1/2"', price: 9.75 },
    { item_code: 'LAGBLUTIL18X36H', size: '18" x 36"', thickness: '1/2"', price: 10.50 },
  ],
};
rows = rows.flatMap(r => {
  const fix = MERGE_FIXES[r.item_code];
  return fix ? fix.map(f => ({ ...r, ...f, sold_by: 'Sq. Ft.' })) : [r];
});
// overlapping-text garble on the Palazzo page (p102)
const DESC_FIX = {
  PALFROTIL0810T: 'Hexagon Tile In Terracotta',
  PALRINTIL0810B: 'Hexagon Tile In Beige',
};
rows.forEach(r => { if (DESC_FIX[r.item_code]) r.description = DESC_FIX[r.item_code]; });
// exact-duplicate rows (overlapping text artifacts)
{
  const seen = new Set();
  rows = rows.filter(r => {
    const k = [r.item_code, r.size, r.finish, r.description, r.price].join('|');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
// 60 colorway rows (p122: 20 colors x 3 formats) + 16 special shapes (p123)
const zc = rows.filter(r => r.item_code.startsWith('ZELLIGE')).length;
if (zc !== 76) throw new Error(`zellige row count ${zc} != 76`);

// ── sold_by -> commerce model ────────────────────────────────────────────
function commerce(r) {
  const s = r.sold_by.toLowerCase();
  let m;
  if ((m = s.match(/box\s+(\d+(?:\.\d+)?)\s*pc each\s*\((\d+(?:\.\d+)?)\s*sq/)))
    return { basis: 'per_sqft', sqft_per_box: +m[2], pieces_per_box: 2 * +m[1] };
  if ((m = s.match(/box\s*\(\s*(?:1 box =\s*)?(\d+(?:\.\d+)?)\s*(?:sf|sq\.?\s*ft|sqft)/))) {
    const area = pieceSqft(r.size);
    return { basis: 'per_sqft', sqft_per_box: +m[1],
             pieces_per_box: area ? Math.round(+m[1] / area) : null };
  }
  if (/sheet/.test(s)) {
    m = s.match(/(?:1\s*(?:sheet|sh)\s*=\s*|\()\s*(\d*\.?\d+)\s*(?:sq\.?\s*ft|sf|sqft)/)
      || s.match(/(\d*\.?\d+)\s*sqft\s*\/\s*sheet/);
    return { basis: 'per_unit', sqft_per_box: m ? +m[1] : 1.0, pieces_per_box: 1 };
  }
  if (/in\.?\s*ft|ln\.?\s*ft/.test(s) && !/pcs/.test(s))
    return { basis: 'per_unit', accessory: true };           // 12" pieces, $/ln.ft == $/pc
  if (/pcs|piece/.test(s)) {
    m = s.match(/(\d+)\s*pcs?\.?\s*=\s*(\d*\.?\d+)\s*sq/);
    return { basis: 'per_unit',
             ...(m ? { sqft_per_box: +(+m[2] / +m[1]).toFixed(4), pieces_per_box: 1 } : {}) };
  }
  if ((m = s.match(/\(\s*(\d*\.?\d+)\s*sqft\s*\/\s*piece\s*\)/)))
    return { basis: 'per_unit', sqft_per_box: +m[1], pieces_per_box: 1 };
  if (/sq\.?\s*ft/.test(s) || s.match(/^\(?\d/) || s === '') {
    m = s.match(/1\s*pc\s*=\s*(\d*\.?\d+)\s*sq/);
    const area = m ? +m[1] : pieceSqft(r.size);
    return { basis: 'per_sqft', sqft_per_box: area || 1.0, pieces_per_box: 1 };
  }
  return null;
}

// ── Grouping -> products ────────────────────────────────────────────────
const GROUP_OF = { Tile: 'tile', Mosaic: 'mosaic', Molding: 'trim', Border: 'trim',
  Ledger: 'ledger', Paver: 'paver', Coping: 'coping', 'Pool Copings': 'coping',
  'Modern Coping': 'coping' };
const CAT_OF = {
  tile: r => r.material === 'Porcelain' ? 'porcelain-tile'
    : r.material === 'Ceramic' ? 'ceramic-tile'
    : r.material === 'Terrazzo' ? 'terrazzo-tile' : 'natural-stone',
  mosaic: () => 'mosaic-tile',
  trim: () => 'borders',
  ledger: () => 'stacked-stone',
  paver: () => 'pavers',
  coping: () => 'pool-coping',
};
const LABEL = { tile: 'Tile', mosaic: 'Mosaic', trim: 'Trim & Moldings',
  ledger: 'Ledger Panels', paver: 'Pavers', coping: 'Pool Coping' };
// checkers primary colors, longest first, for the two-color description split
const CHK_PRIMARY = ['Noble Light Cream', 'Bianco Dolomite', 'Emperador Dark',
  'Durango Cream', 'Thassos White', 'Nero Marquina', 'Ivory Light',
  'Polar White', 'Bardiglio', 'Lymra (Capri)', 'Lymra', 'Capri'];

function nameFor(collection, material, group) {
  const matWord = material.split(/\s|&/)[0];
  const hasMat = collection.toLowerCase().includes(matWord.toLowerCase());
  const mat = hasMat || !matWord || ['Pebble'].includes(matWord) ? '' : ` ${matWord}`;
  return `${collection}${mat} ${LABEL[group]}`;
}

const products = new Map();
function prod(key, def) {
  if (!products.has(key)) products.set(key, { ...def, skus: [] });
  return products.get(key);
}
const skipped = [];
for (const r of rows) {
  const group = GROUP_OF[r.type];
  const com = r.price != null ? commerce(r) : null;
  if (!group || !com) { skipped.push(r); continue; }

  let key, def;
  const colorAttrBits = {};
  if (r.collection === 'Checkers') {
    const d = titleCase(r.description);
    const prim = CHK_PRIMARY.find(p => d.startsWith(p + ' '));
    const a = prim || d, b = prim ? d.slice(prim.length).trim() : '';
    const pair = b ? `${a} & ${b}` : a;
    key = `CHK|${pair}|${group === 'mosaic' ? 'mosaic' : 'tile'}`;
    def = { name: `${pair} Checkers ${group === 'mosaic' ? 'Mosaic' : 'Tile'}`,
            collection: 'Checkers', category: group === 'mosaic' ? 'mosaic-tile' : 'natural-stone',
            material: r.material, color: pair };
    r._desc = '';                       // colors live in the product name
  } else if (r.collection === 'Zellige' && r.page === 123) {
    // special-shape mosaics (desc = shape, no colorway); custom order, 14wk lead
    key = 'ZEL|SHAPES';
    def = { name: 'Zellige Mosaics', collection: 'Zellige',
            category: 'mosaic-tile', material: 'Ceramic', color: 'Zellige',
            desc: 'Custom order — approx. 14 weeks lead time.' };
  } else if (r.collection === 'Zellige') {
    const color = titleCase(r.description);
    key = `ZEL|${color}`;
    def = { name: `${color} Zellige`, collection: 'Zellige',
            category: 'ceramic-tile', material: 'Ceramic', color };
    r._desc = r.type === 'Mosaic' ? 'Mosaic' : '';
  } else if (r.material === 'Pebble' || / Pebble$/.test(r.description)) {
    const d = titleCase(r.description);
    key = `PEB|${d}`;
    def = { name: `${d} Mosaic`, collection: 'Pebbles', category: 'mosaic-tile',
            material: 'Pebble',
            color: d.replace(/\s*(Flat|Hexagon)\s*Pebble$/i, '').trim() || d };
    r._desc = '';
  } else {
    key = `${r.collection}|${group}`;
    def = { name: nameFor(r.collection, r.material, group),
            collection: r.collection, category: CAT_OF[group](r),
            material: r.material.split(' & ')[0], color: r.collection };
  }
  const p = prod(key, def);

  // variant name: size + finish (+ descriptor beyond the bare type word)
  const desc = r._desc !== undefined ? r._desc : r.description;
  const extra = desc.replace(/^Tile\b\s*/i, '').trim();
  const bits = [];
  if (group === 'tile' || group === 'ledger' || group === 'paver' || group === 'coping') {
    if (r.size && r.size !== '-') bits.push(r.size);
    if (r.finish) bits.push(r.finish);
    if (extra && !/^(tile|wall panel|paver|coping)$/i.test(extra)) bits.push(extra);
  } else {                                      // mosaic / trim
    if (extra) bits.push(extra);
    if (r.size && r.size !== '-') bits.push(r.size);
    if (r.finish) bits.push(r.finish);
  }
  // Scrub PDF-parser artifacts: wrapped finish cells glue the NEXT row's
  // fragment onto this one ("Straight-EdgedUnfilled,"), tokens keep trailing
  // commas ("Polished Thassos,"), and the Description column's leading dash
  // survives the join (", - (Vein-cut…)"). See quality rule name-artifacts,
  // swept 2026-12-04.
  const scrub = (v) => v
    .replace(/Straight-EdgedUnfilled,/g, 'Straight-Edged')
    .replace(/,\s*,/g, ',')
    .replace(/, - \(/g, ' (')
    .replace(/[,\s]+$/, '');
  const variant = scrub(bits.join(', ')) || r.item_code;

  p.skus.push({
    vendor_sku: r.item_code,
    variant_name: variant,
    // Carton-packed per-sqft rows (Checkers/Porcelain "Box" lines) sell by the
    // box; sell_by=unit + per_sqft stays reserved for per-piece stone where
    // sqft_per_box = ONE piece's area (else the UI shows carton price as "/pc").
    sell_by: (com.basis === 'per_sqft' && (com.pieces_per_box || 1) > 1) ? 'box' : 'unit',
    price_basis: com.basis,
    cost: r.price,
    accessory: !!com.accessory || group === 'trim',
    packaging: com.sqft_per_box
      ? { sqft_per_box: com.sqft_per_box, pieces_per_box: com.pieces_per_box || 1 }
      : null,
    attrs: {
      ...(r.size && r.size !== '-' ? { size: r.size } : {}),
      ...(r.finish ? { finish: r.finish } : {}),
      ...(r.thickness ? { thickness: /["]|cm|mm/.test(r.thickness) ? r.thickness : `${r.thickness}"` } : {}),
    },
    page: r.page,
  });
}

// vendor dup item codes -> -2/-3 suffix
{
  const seen = new Map();
  for (const [, p] of products) for (const s of p.skus) {
    const n = (seen.get(s.vendor_sku) || 0) + 1;
    seen.set(s.vendor_sku, n);
    if (n > 1) s.vendor_sku = `${s.vendor_sku}-${n}`;
  }
}
for (const [k, p] of products) if (!p.skus.length) products.delete(k);

// ── Plan summary ─────────────────────────────────────────────────────────
const byCat = {};
let skuTotal = 0;
for (const [, p] of products) {
  byCat[p.category] = byCat[p.category] || { products: 0, skus: 0 };
  byCat[p.category].products++;
  byCat[p.category].skus += p.skus.length;
  skuTotal += p.skus.length;
}
console.log(`MMT onboard plan: ${products.size} products / ${skuTotal} skus (rows ${rows.length}, skipped ${skipped.length})`);
for (const [c, n] of Object.entries(byCat)) console.log(`  ${c}: ${n.products} products, ${n.skus} skus`);
if (skipped.length) {
  console.log('\nSKIPPED rows:');
  for (const r of skipped) console.log(`  p${r.page} ${r.item_code} type=${r.type} sold_by=${r.sold_by} price=${r.price}`);
}

if (!APPLY) {
  fs.writeFileSync(path.join(__dirname, 'mmtile-plan.json'),
    JSON.stringify([...products.values()], null, 1));
  console.log('full plan -> mmtile-plan.json');
  for (const [, p] of [...products].slice(0, 12)) {
    console.log(`\n[${p.category}] ${p.name} (coll=${p.collection})`);
    for (const s of p.skus.slice(0, 8)) {
      console.log(`   ${s.vendor_sku.padEnd(22)} ${String(s.variant_name).padEnd(52)} $${s.cost}${s.price_basis === 'per_sqft' ? '/sf' : '/ea'}${s.packaging ? ` [${s.packaging.sqft_per_box}sf/${s.packaging.pieces_per_box}pc]` : ''}${s.accessory ? ' ACC' : ''}`);
    }
    if (p.skus.length > 8) console.log(`   ... +${p.skus.length - 8} more`);
  }
  console.log('\nDRY RUN — re-run with --apply to insert.');
  await pool.end();
  process.exit(0);
}

// ── Apply ────────────────────────────────────────────────────────────────
async function main() {
  let { rows: vRows } = await pool.query(`SELECT id FROM vendors WHERE code='MMT'`);
  let vendorId = vRows[0]?.id;
  if (!vendorId) {
    const ins = await pool.query(
      `INSERT INTO vendors (name, code, website, phone, email, address, public_code, is_active, hide_public_name, notes)
       VALUES ('MM Tile & Stone','MMT','https://mmtilestone.com','(657) 298-6730','office@mmtilestone.com',
               '710 E Debra Lane, Anaheim, CA 92806','830',true,true,
               'Onboarded from MM Tile & Stone Q2-2026 wholesale price book (interior design stones: marble/travertine/limestone tile, mosaics, moldings, checkers sets, ledgers, zellige). Prices FOB Anaheim warehouse. Also offers in-house fabrication (cuts/finishes/edging/custom medallions, price book pp.123-125 — labor, not onboarded). 25% restocking, no partial returns, 3% cc fee.')
       RETURNING id`);
    vendorId = ins.rows[0].id;
    console.log('Created vendor MMT', vendorId);
  }
  let { rows: bRows } = await pool.query(`SELECT id FROM brands WHERE lower(name)='mm tile & stone'`);
  let brandId = bRows[0]?.id;
  if (!brandId) {
    const ins = await pool.query(
      `INSERT INTO brands (name, code, website, hide_public_name) VALUES ('MM Tile & Stone','MMT','https://mmtilestone.com',true) RETURNING id`);
    brandId = ins.rows[0].id;
    console.log('Created brand MM Tile & Stone', brandId);
  }

  const catIds = {};
  for (const slug of new Set([...products.values()].map(p => p.category))) {
    const r = await pool.query(`SELECT id FROM categories WHERE slug=$1`, [slug]);
    if (!r.rows.length) throw new Error(`missing category ${slug}`);
    catIds[slug] = r.rows[0].id;
  }
  const attrIds = {};
  for (const slug of ['color', 'material', 'finish', 'thickness', 'size']) {
    const r = await pool.query(`SELECT id FROM attributes WHERE slug=$1`, [slug]);
    if (r.rows.length) attrIds[slug] = r.rows[0].id;
  }

  const { rows: ex } = await pool.query(
    `SELECT s.vendor_sku FROM skus s JOIN products p ON p.id=s.product_id WHERE p.vendor_id=$1`, [vendorId]);
  const existing = new Set(ex.map(r => r.vendor_sku));

  let prodNew = 0, skuNew = 0, skuSkip = 0;
  for (const [, p] of products) {
    const newSkus = p.skus.filter(s => !existing.has(s.vendor_sku));
    skuSkip += p.skus.length - newSkus.length;
    if (!newSkus.length) continue;

    let prodId;
    const found = await pool.query(
      `SELECT id FROM products WHERE vendor_id=$1 AND name=$2`, [vendorId, p.name]);
    if (found.rows.length) prodId = found.rows[0].id;
    else {
      const base = slugify(p.name);
      let slug = base, n = 1;
      for (;;) {
        const clash = await pool.query(`SELECT 1 FROM products WHERE slug=$1`, [slug]);
        if (!clash.rows.length) break;
        slug = `${base}-mmt${n === 1 ? '' : n}`;
        n++;
      }
      const ins = await pool.query(
        `INSERT INTO products (vendor_id, brand_id, name, collection, category_id, status, slug, description_short)
         VALUES ($1,$2,$3,$4,$5,'active',$6,$7) RETURNING id`,
        [vendorId, brandId, p.name, p.collection, catIds[p.category], slug, p.desc || null]);
      prodId = ins.rows[0].id;
      prodNew++;
    }

    for (const s of newSkus) {
      const ins = await pool.query(
        `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type, status)
         VALUES ($1,$2,$3,$4,$5,$6,'active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
        [prodId, s.vendor_sku, `MMT-${s.vendor_sku}`, s.variant_name, s.sell_by,
         s.accessory ? 'accessory' : null]);
      if (!ins.rows.length) { skuSkip++; continue; }
      const skuId = ins.rows[0].id;
      skuNew++;
      await upsertPricing(pool, skuId, { cost: s.cost, retail_price: s.cost * 2, price_basis: s.price_basis });
      if (s.packaging) {
        await pool.query(
          `INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box=EXCLUDED.sqft_per_box, pieces_per_box=EXCLUDED.pieces_per_box`,
          [skuId, s.packaging.sqft_per_box, s.packaging.pieces_per_box]);
      }
      // No 'brand' attr: MMT is a hidden (white-label) vendor.
      const attrs = { color: p.color, material: p.material, ...s.attrs };
      for (const [slug, val] of Object.entries(attrs)) {
        if (!attrIds[slug] || val == null || val === '') continue;
        await pool.query(
          `INSERT INTO sku_attributes (sku_id, attribute_id, value) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id, attribute_id) DO UPDATE SET value=EXCLUDED.value`,
          [skuId, attrIds[slug], String(val).trim()]);
      }
    }
  }
  console.log(`\nProducts created: ${prodNew}; SKUs inserted: ${skuNew}; skipped existing: ${skuSkip}`);
  console.log('All SKUs imageless — mmtilestone.com (Shopify) image scrape is the follow-up.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
