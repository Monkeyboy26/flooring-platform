// Onboard Cal Tile Center (CTC, Hawthorne CA — Anaheim pickup) from the
// 06/01/2026 dealer-net price list (parse-ctc-pricelist.py -> ctc-raw.json).
// Insert-only / idempotent: re-runs skip existing vendor_skus. Creates vendor
// CTC + a HIDDEN white-label brand "Cal Tile Center" if absent (like MMT/BCS).
//
// WHITE-LABEL: the real European makers (Grespania, La Fabbrica, Cifre, Refin,
// Navarti ...) are NOT surfaced on products. The maker->series map is recorded
// internally only: in the vendor notes and ctc-maker-map.json.
//
// Modeling (CTC rows carry NO vendor item codes -> we synthesize stable ones):
//   - Field tile  "$ x S/F"       -> sell_by=box (unit if single-piece), per_sqft,
//                                     sqft_per_box from the block's packaging text.
//   - Mosaics     "$ x sheet"/"S/F + MOSAIC" -> per_unit (sheet) / per_sqft,
//                                     coverage from the sheet size (1 sf default).
//   - Trim pieces "$ x EA|PC|X PIECE" -> per_unit, variant_type=accessory,
//                                     separate "{series} Trim" product.
//   - Porcelain slabs/panels "$ x /slab" -> per_unit, category porcelain-slabs.
//   - KIESEL grout / caulk / thinset / primer -> accessories (grout +
//                                     adhesives-sealants), sold per unit.
//   Retail routes through base.js upsertPricing (retail=2x in -> 1.70x keystone
//   + charm + margin floors), same as MMT/BCS/Tarkett onboards.
//
//   docker exec -e DB_HOST=db flooring-api node data/caltile/ctc-onboard-2026-11-30.mjs [--apply]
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
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-raw.json'), 'utf8'));

// ── text helpers ───────────────────────────────────────────────────────────
const straighten = s => String(s || '')
  .replace(/[“”″]/g, '"').replace(/[‘’]/g, "'")
  .replace(/–|—/g, '-').replace(/\s+/g, ' ').trim();
// Title-case pure-alpha words (incl. hyphenated + accented); leave codes,
// sizes and mixed-symbol tokens (12X12, J86142, 3D, B&W, R11) untouched.
const titleCase = s => straighten(s).split(/\s+/).map(w =>
  /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]*$/.test(w)
    ? w.split('-').map(p => p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : p).join('-')
    : w).join(' ');

// euro comma-decimal ("3,89") vs thousands ("1,050.00")
function money(rawv) {
  let s = String(rawv || '').trim();
  if (!s) return null;
  if (s.includes('.')) s = s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

// fraction-aware dimension -> number
function dim(tok) {
  tok = String(tok).replace(/["”'wWhH]/g, '').trim();
  if (tok === '½') return 0.5; if (tok === '¼') return 0.25; if (tok === '¾') return 0.75;
  const n = parseFloat(tok.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
function parseSize(size) {
  const m = straighten(size).match(/^\s*([\d.,½¼¾]+)\s*["']?[wh]?\s*[xX]\s*([\d.,½¼¾]+)/i);
  if (!m) return null;
  const a = dim(m[1]), b = dim(m[2]);
  return (a && b) ? { a, b, sqft: +(a * b / 144).toFixed(4) } : null;
}
function sizeDisplay(size) {
  const s = straighten(size).replace(/½/g, '1/2').replace(/¼/g, '1/4').replace(/¾/g, '3/4');
  const m = s.match(/^([\d./,]+)\s*("?)([wh]?)\s*[xX]\s*([\d./,]+)\s*("?)([wh]?)/i);
  if (!m) return s;
  const q = '"';
  return `${m[1].replace(',', '.')}${q}${m[3] || ''} x ${m[4].replace(',', '.')}${q}${m[6] || ''}`;
}

// ── series -> collection + (internal) maker ─────────────────────────────────
const MAKERS = ['LA FABBRICA AVA', 'LA FABBRICA', 'APE GRUPO', 'CIFRE CERAMICA',
  'IMSO CERAMICHE', 'FAP CERAMICHE', 'HALCON CERAMICS', 'BELLA CASA', 'APE',
  'CIFRE', 'GRESPANIA', 'EMIGRES', 'APAVISA', 'KEROS', 'RONDINE', 'UNDEFASA',
  'REFIN', 'NAVARTI', 'MONOCIBEC', 'NAXOS', 'NOVABELL', 'SUPERGRESS', 'SUPERGRES',
  'ERGON', 'KERADOM', 'ENERGIEKER', 'PAMESA', 'ITALGRANITI', 'PERTACERS',
  'ELIANE', 'CERPA', 'REALONDA', 'VALMORI'];
// maker-name touch-ups for the internal map
const MAKER_FIX = { Pertacers: 'Petracers', Supergress: 'Supergres' };
// hand overrides where mechanical cleanup is ugly (keyed by cleaned result)
const COLL_OVERRIDE = {
  'Decorative Tile': 'Decorative Porcelain',
  'MINERALI/CEMENTI': 'Minerali / Cementi',
  'Tracks Out': 'Tracks',
};

function cleanSeries(rawSeries) {
  let s = straighten(rawSeries).toUpperCase();
  let maker = '';
  const mm = s.match(/^(.*?)\s+MFG\.?\s+(.+)$/);           // "CORAL STONE MFG. UNDEFASA"
  if (mm) { s = mm[1].trim(); maker = mm[2].trim(); }
  for (const mk of MAKERS) {
    if (s === mk || s.startsWith(mk + ' ')) { maker = maker || mk; s = s.slice(mk.length).trim(); break; }
  }
  s = s.replace(/\*\*\*.*?\*\*\*/g, ' ')
    .replace(/-\s*(WAL+\s*L?\s*TILE|WALL TILE|RECTIFIED COLORED BODY GLAZED PORCELAIN|WOOD LOOK CHEVRON|COVERLAM TOP)\b/g, ' ')
    .replace(/\bPORCELAIN TILES?\b/g, ' ')
    .replace(/\(WOOD LOOK\)/g, ' ')
    .replace(/\bANTISPLIP\b/g, ' ')
    .replace(/\bCERAMICA\b/g, ' ')
    .replace(/\bSERIES\b/g, ' ')
    .replace(/^[-–\s]+|[-–\s]+$/g, ' ')
    .replace(/\s+/g, ' ').trim();
  let collection = titleCase(s);
  if (COLL_OVERRIDE[collection]) collection = COLL_OVERRIDE[collection];
  maker = titleCase(maker);
  if (MAKER_FIX[maker]) maker = MAKER_FIX[maker];
  return { collection, maker };
}

// finish detection
const FINISH_RE = /\b(POLISHED|POLISH|MATTE|MATT|GLOSSY|GLOSS|NATURAL|LAPPATO|HONED|SATIN|SUEDE|STRUCTURED|SILK|SMOOTH|SCORED)\b/i;
const FINISH_NORM = { POLISH: 'Polished', MATT: 'Matte', GLOSS: 'Glossy' };
function detectFinish(name) {
  const m = name.match(FINISH_RE);
  if (!m) return '';
  const up = m[1].toUpperCase();
  return FINISH_NORM[up] || titleCase(up);
}

// ── sqft-per-box from a block's packaging text (size-aware) ─────────────────
function extractSqft(blockText, size) {
  // normalise euro decimals ("15,5" -> "15.5") so a period-only value class is
  // safe; this stops "PCS/BOX - 30, SQ.FT/BOX" leaking the pieces count (30).
  const t = straighten(blockText).replace(/(\d),(\d)/g, '$1.$2');
  const V = '(\\d{1,3}(?:\\.\\d+)?)';
  const BOX = '(?:s\\.?\\s*/?\\s*f\\.?|sf|sqf|sq\\.?\\s*ft)\\.?\\s*(?:per|/)\\s*(?:box|bx|carton|ctn)';
  const szTok = size ? straighten(size).replace(/["']/g, '').replace(/\s+/g, '') : '';
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (szTok) {
    // size-scoped, value before unit: "12X24 ... 11.63 S/F PER BOX"
    let m = t.match(new RegExp(esc(szTok) + '[^0-9$]{0,45}?' + V + '\\s*' + BOX, 'i'));
    if (m) return money(m[1]);
    // size-scoped, unit before value: "6X7 ... SQ.FT/BOX - 6.14"
    m = t.match(new RegExp(esc(szTok) + '[^$]{0,70}?' + BOX + '\\s*[-:]?\\s*' + V, 'i'));
    if (m) return money(m[1]);
  }
  // global, value before unit: "13.56 SF/BOX"
  const all = [...t.matchAll(new RegExp(V + '\\s*' + BOX, 'gi'))].map(m => money(m[1])).filter(Boolean);
  if (all.length) return all[0];
  // global, unit before value: "SQ.FT/BOX - 6.14"
  const rev = t.match(new RegExp(BOX + '\\s*[-:]?\\s*' + V, 'i'));
  if (rev) return money(rev[1]);
  // loose last resort: a lone "N SF" / "N SQF" figure (t already normalised)
  const m3 = t.match(new RegExp(V + '\\s*(?:sf|sqf|s\\.?f\\.?|sq\\.?\\s*ft)\\b', 'i'));
  return m3 ? money(m3[1]) : null;
}
function extractPieces(blockText, size) {
  const t = straighten(blockText);
  const szTok = size ? straighten(size).replace(/["']/g, '').replace(/\s+/g, '') : '';
  if (szTok) {
    const re = new RegExp(szTok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^$]{0,80}?\\(?(\\d+)\\s*(?:pcs?|pieces?)', 'i');
    const m = t.match(re);
    if (m) return parseInt(m[1], 10);
  }
  const m = t.match(/\(?(\d+)\s*(?:pcs?|pieces?)\.?\s*(?:per box|\/ ?box|x box|in (?:a )?box)/i);
  return m ? parseInt(m[1], 10) : null;
}

// ── multi-color rows that must be expanded into one sku per color ───────────
// keyed by exact (normalized) row name
const EXPAND = {
  'BLACK , GREIGE , PEARL AND SAND': ['Black', 'Greige', 'Pearl', 'Sand'],
  'HEXAGON BLACK , GREIGE , PEARL AND SAND': ['Black', 'Greige', 'Pearl', 'Sand'],
  'ALL COLORS FIBER IRIDIUM DECO - RAPHIA, YUCCA & YUTE': ['Raphia', 'Yucca', 'Yute'],
};

// ── category + product naming ───────────────────────────────────────────────
const LABEL = { tile: 'Tile', mosaic: 'Mosaic', trim: 'Trim', slab: 'Slab' };
function materialOf(blockText) {
  const t = (blockText || '').toUpperCase();
  const cer = /\bCERAMIC\b|WHITE[- ]?BODY|WHITE BODY CERAMIC/.test(t);
  const por = /\bPORCELAIN\b/.test(t);
  if (por) return 'Porcelain';
  if (cer) return 'Ceramic';
  return 'Porcelain';
}
function catOf(group, material) {
  if (group === 'slab') return 'porcelain-slabs';
  if (group === 'mosaic') return 'mosaic-tile';
  if (group === 'trim') return 'trim-accessories';
  return material === 'Ceramic' ? 'ceramic-tile' : 'porcelain-tile';
}
// edge-trim pieces are always sold per piece, whatever unit the vendor sheet
// prints — CTC labeled Altea's "Sky Edgestick (JOLLY)" as S/F, which otherwise
// mis-classifies it as a per-sqft field tile.
const TRIM_NAME_RE = /\b(jolly|edgestick|quarter\s*round|bullnose|pencil|liner|listello|chair\s*rail|cove\s*base)\b/i;
function groupOf(unit, name, size) {
  const u = unit.toLowerCase();
  if (/slab/.test(u)) return 'slab';
  if (TRIM_NAME_RE.test(name)) return 'trim';
  if (/sheet/.test(u)) return 'mosaic';
  if (/\bea\b|\bea\.|\bpc\b|piece/.test(u)) return 'trim';
  if (/\bmosaic\b/i.test(name)) return 'mosaic';
  return 'tile';
}

// product name: "{Collection} {Material} {Label}" avoiding a doubled material word
function productName(collection, material, group) {
  if (group === 'slab') return `${collection} Porcelain Slab`;
  const hasMat = new RegExp(`\\b${material}\\b`, 'i').test(collection);
  const mat = (hasMat || group === 'mosaic' || group === 'trim') ? '' : ` ${material}`;
  return `${collection}${mat} ${LABEL[group]}`;
}

// strip the collection's own words off the front of a color name
function prettyColor(name, collection) {
  let c = straighten(name);
  const words = collection.toUpperCase().split(/[\s/]+/).filter(w => w.length > 2);
  let changed = true;
  while (changed) {
    changed = false;
    for (const w of words) {
      const re = new RegExp('^' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b\\s*', 'i');
      if (re.test(c)) { c = c.replace(re, ''); changed = true; }
    }
  }
  c = c.replace(/\b(1S\/F SHEET|MOSAIC SHEET|PORCELAIN TILE|WALL TILE|FIELD TILE)\b/gi, ' ')
    // drop parentheticals that are packaging/size notes, keep (JOLLY)/(DECO)/(SCORED)
    .replace(/\((?=[^)]*(SHEET|BOX|\bSF\b|MIXED|\bMM\b|\d+\s*[xX]\s*\d+))[^)]*\)?/gi, ' ')
    .replace(/^\s*MOSAICA?\b\s*/i, ' ')       // leading "Mosaic"/"Mosaica" label
    .replace(/\s+/g, ' ').trim();
  return titleCase(c || collection);
}

// ── build products ──────────────────────────────────────────────────────────
const products = new Map();
const makerMap = {};        // collection -> maker (internal)
const skipped = [];
function prod(key, def) {
  if (!products.has(key)) products.set(key, { ...def, skus: [] });
  return products.get(key);
}

function addRow(block, row, colorOverride) {
  const price = money(row.price_raw);
  if (price == null || !row.size && !/slab/i.test(row.unit_raw)) {
    // rows without a size that aren't slabs are notes -> skip (e.g. Amazon SO note)
    if (!colorOverride) { skipped.push({ p: row.page, name: row.name, price: row.price_raw, u: row.unit_raw }); return; }
  }
  const { collection, maker } = cleanSeries(block.series);
  if (maker) makerMap[collection] = maker;
  const material = materialOf(block.block_text);
  const group = groupOf(row.unit_raw, row.name, row.size);
  const category = catOf(group, material);

  // a few vendor rows cram packaging into the name (Kezma: "... - 25 pcs /
  // box - 6.25 sf/box ..."). Strip that tail for display; keep it as fallback
  // text for sqft/pieces extraction (block_text still wins via search order).
  const nameClean = straighten(row.name)
    .replace(/\s*[-–]\s*\d+\s*pcs?\b.*$/i, '').replace(/\s*[-–]\s*[\d.]+\s*sf\b.*$/i, '').trim();
  const pkgText = `${block.block_text} ${row.name}`;
  const color = colorOverride || prettyColor(nameClean, collection);
  const finish = detectFinish(row.name);
  const sizeDisp = row.size ? sizeDisplay(row.size) : '';

  const key = `${collection}|${group}|${material}`;
  const def = { name: productName(collection, material, group), collection, category, material };
  const p = prod(key, def);

  // commerce model
  const u = row.unit_raw.toLowerCase();
  let basis, sqft = null, pieces = null, accessory = false;
  if (group === 'slab') { basis = 'per_unit'; }
  else if (group === 'trim') { basis = 'per_unit'; accessory = true; }
  else if (group === 'mosaic') {
    if (/sheet/.test(u)) { basis = 'per_unit'; sqft = 1.0; pieces = 1; }  // "1S/F SHEET" etc.
    else { basis = 'per_sqft'; sqft = extractSqft(pkgText, row.size) || parseSize(row.size)?.sqft || null; }
  } else {  // tile
    basis = 'per_sqft';
    sqft = extractSqft(pkgText, row.size);
    const area = parseSize(row.size)?.sqft;
    pieces = extractPieces(pkgText, row.size) || (sqft && area ? Math.max(1, Math.round(sqft / area)) : null);
    if (!sqft) sqft = area;             // fall back to single-piece area
  }

  // variant name + stable vendor_sku (no codes in the price list)
  const variant = [color, sizeDisp].filter(Boolean).join(', ') || color || sizeDisp;
  const codeBits = [collection, color, row.size || LABEL[group]].join(' ');
  const vendor_sku = codeBits.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

  p.skus.push({
    // Carton-packed per-sqft tile sells by the box; sell_by=unit + per_sqft is
    // reserved for true per-piece stone (sqft_per_box = ONE piece's area) —
    // otherwise the rep/storefront per-piece display shows the carton price as "/pc".
    vendor_sku, variant_name: variant,
    sell_by: (basis === 'per_sqft' && (pieces || 1) > 1) ? 'box' : 'unit',
    price_basis: basis, cost: price,
    accessory, group,
    packaging: sqft ? { sqft_per_box: +sqft, pieces_per_box: pieces || 1 } : null,
    attrs: {
      color,
      ...(material ? { material } : {}),
      ...(sizeDisp ? { size: sizeDisp } : {}),
      ...(finish ? { finish } : {}),
    },
    page: row.page,
  });
}

for (const block of raw.blocks) {
  for (const row of block.rows) {
    const nm = straighten(row.name).toUpperCase().replace(/\s+/g, ' ');
    const exp = EXPAND[nm];
    if (exp) { for (const c of exp) addRow(block, row, c); }
    else addRow(block, row);
  }
}

// ── slab list (128x65 panels + Coverlam tops) ───────────────────────────────
for (const s of raw.slab_rows) {
  const price = money(s.price_raw);
  const finish = detectFinish(s.name);
  const bookMatch = /BOOK MATCH/i.test(s.name);
  // color = slab name minus finish / book-match / coverlam markers, typo-fixed
  let color = titleCase(straighten(s.name).replace(FINISH_RE, '').replace(/\(BOOK MATCH\)/i, '')
    .replace(/COVERLAM TOP/i, '').replace(/\s+/g, ' ').trim());
  color = color.replace(/\bCalacata\b/, 'Calacatta');          // vendor typo
  const key = `SLAB|${color}`;                                 // merge finishes under one product
  const p = prod(key, { name: `${color} Porcelain Slab`, collection: color, category: 'porcelain-slabs', material: 'Porcelain' });
  const vendor_sku = `SLAB ${s.name}`.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  p.skus.push({
    vendor_sku, variant_name: [s.size, finish, bookMatch ? 'Book-Match' : ''].filter(Boolean).join(', '),
    sell_by: 'unit', price_basis: 'per_unit', cost: price, accessory: false, group: 'slab', packaging: null,
    attrs: { color, material: 'Porcelain', size: s.size, ...(finish ? { finish } : {}) }, page: 'slab',
  });
}

// ── KIESEL setting materials (grout / caulk / thinset / silicone / primer) ───
function kieselClean(name) {
  let n = straighten(name).toUpperCase();
  // drop wrapped-unit garble prefixes from the 2-column flatten
  n = n.replace(/^(LBS?\.?-?\s*|COVERS.*?BAG\s*|APPLICATION.*?BAG\s*|MODIFIED.*?BAG\s*|IS\s+)+/i, '');
  const idx = n.lastIndexOf('KIESEL');
  if (idx > 0) n = n.slice(idx);
  return titleCase(n.replace(/\s+/g, ' ').trim());
}
for (const k of raw.kiesel_rows) {
  const price = money(k.price_raw);
  const name = kieselClean(k.name);
  if (!price || !name) continue;
  const up = name.toUpperCase();
  const isGrout = /\bGROUT\b/.test(up);
  const isCaulk = /\bCAULK\b|\bSILICONE\b/.test(up);
  const category = isGrout ? 'grout' : 'adhesives-sealants';
  const prodName = isGrout ? 'Kiesel Servoperl Royal Grout (11 lb Bag)'
    : isCaulk ? 'Kiesel Caulk & Silicone'
    : 'Kiesel Setting Materials';
  const key = `KIESEL|${prodName}`;
  const p = prod(key, { name: prodName, collection: 'Kiesel', category, material: '' });
  // variant = the distinguishing color / type
  let variant = name.replace(/^KIESEL\s+/i, '').replace(/\bSERVOPERL ROYAL GROUT\b/i, '')
    .replace(/\bCAULK\b/i, '').replace(/\s+/g, ' ').trim();
  if (isGrout) variant = variant.replace(/\s+\d+(\.\d+)?$/, '');   // drop orphan "11" (lb bag)
  variant = titleCase(variant) || name;
  const vendor_sku = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  p.skus.push({
    vendor_sku, variant_name: variant, sell_by: 'unit', price_basis: 'per_unit', cost: price,
    accessory: true, group: 'kiesel', packaging: null,
    attrs: { color: variant }, page: 'kiesel',
  });
}

// ── dedupe vendor_sku within the whole set -> -2/-3 ─────────────────────────
{
  const seen = new Map();
  for (const [, p] of products) for (const s of p.skus) {
    const n = (seen.get(s.vendor_sku) || 0) + 1;
    seen.set(s.vendor_sku, n);
    if (n > 1) s.vendor_sku = `${s.vendor_sku}-${n}`.slice(0, 50);
  }
}
for (const [k, p] of products) if (!p.skus.length) products.delete(k);

// ── plan summary ────────────────────────────────────────────────────────────
const byCat = {};
let skuTotal = 0;
for (const [, p] of products) {
  byCat[p.category] = byCat[p.category] || { products: 0, skus: 0 };
  byCat[p.category].products++; byCat[p.category].skus += p.skus.length; skuTotal += p.skus.length;
}
console.log(`CTC onboard plan: ${products.size} products / ${skuTotal} skus (skipped ${skipped.length} note rows)`);
for (const [c, n] of Object.entries(byCat)) console.log(`  ${c}: ${n.products} products, ${n.skus} skus`);
if (skipped.length) { console.log('\nSKIPPED:'); for (const r of skipped) console.log(`  p${r.p} ${String(r.name).slice(0, 55)} $${r.price} ${r.u}`); }

if (!APPLY) {
  fs.writeFileSync(path.join(__dirname, 'ctc-plan.json'), JSON.stringify([...products.values()], null, 1));
  fs.writeFileSync(path.join(__dirname, 'ctc-maker-map.json'), JSON.stringify(makerMap, null, 1));
  console.log('\nfull plan -> ctc-plan.json ; maker map -> ctc-maker-map.json');
  for (const [, p] of [...products].slice(0, 16)) {
    console.log(`\n[${p.category}] ${p.name} (coll=${p.collection}${makerMap[p.collection] ? ', by ' + makerMap[p.collection] : ''})`);
    for (const s of p.skus.slice(0, 6))
      console.log(`   ${s.vendor_sku.padEnd(40)} ${String(s.variant_name).padEnd(40)} $${s.cost}${s.price_basis === 'per_sqft' ? '/sf' : '/ea'}${s.packaging ? ` [${s.packaging.sqft_per_box}sf/${s.packaging.pieces_per_box}pc]` : ''}${s.accessory ? ' ACC' : ''}`);
    if (p.skus.length > 6) console.log(`   ... +${p.skus.length - 6} more`);
  }
  console.log('\nDRY RUN — re-run with --apply to insert.');
  await pool.end();
  process.exit(0);
}

// ── apply ─────────────────────────────────────────────────────────────────
const MAKER_LIST = Object.entries(makerMap).sort().map(([c, m]) => `${c} (${m})`).join(', ');
const VENDOR_NOTES = `Onboarded from Cal Tile Center dealer-net price list 06/01/2026 (to-the-trade porcelain/ceramic tile from European makers, porcelain slabs, KIESEL setting materials). CTC warehouse: 14695 S Inglewood Ave, Hawthorne CA 90250, (310) 220-2620, po@caltilecenter.com. Will-call / arranged pickup also at Top Tile Center, 1440 S State College Blvd, Anaheim CA 92806 (714) 956-9764 (Mon/Wed payment deadline for Tue/Thu transfer). COD without approved credit; 30% restock, no returns on natural stone/setting materials/special orders. WHITE-LABEL (hide maker). Internal maker map: ${MAKER_LIST}.`;

async function main() {
  let { rows: vRows } = await pool.query(`SELECT id FROM vendors WHERE code='CTC'`);
  let vendorId = vRows[0]?.id;
  if (!vendorId) {
    const ins = await pool.query(
      `INSERT INTO vendors (name, code, website, phone, email, address, public_code, is_active, hide_public_name, notes)
       VALUES ('Cal Tile Center','CTC','https://www.caltilecenter.com','(310) 220-2620','po@caltilecenter.com',
               '14695 S Inglewood Ave, Hawthorne, CA 90250','836',true,true,$1) RETURNING id`, [VENDOR_NOTES]);
    vendorId = ins.rows[0].id;
    console.log('Created vendor CTC', vendorId);
  } else {
    await pool.query(`UPDATE vendors SET notes=$1 WHERE id=$2`, [VENDOR_NOTES, vendorId]);
  }
  let { rows: bRows } = await pool.query(`SELECT id FROM brands WHERE lower(name)='cal tile center'`);
  let brandId = bRows[0]?.id;
  if (!brandId) {
    const ins = await pool.query(
      `INSERT INTO brands (name, code, website, hide_public_name) VALUES ('Cal Tile Center','CTC','https://www.caltilecenter.com',true) RETURNING id`);
    brandId = ins.rows[0].id;
    console.log('Created brand Cal Tile Center', brandId);
  }

  const catIds = {};
  for (const slug of new Set([...products.values()].map(p => p.category))) {
    const r = await pool.query(`SELECT id FROM categories WHERE slug=$1`, [slug]);
    if (!r.rows.length) throw new Error(`missing category ${slug}`);
    catIds[slug] = r.rows[0].id;
  }
  const attrIds = {};
  for (const slug of ['color', 'material', 'finish', 'size']) {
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
    const found = await pool.query(`SELECT id FROM products WHERE vendor_id=$1 AND name=$2`, [vendorId, p.name]);
    if (found.rows.length) prodId = found.rows[0].id;
    else {
      const base = slugify(p.name);
      let slug = base, n = 1;
      for (;;) {
        const clash = await pool.query(`SELECT 1 FROM products WHERE slug=$1`, [slug]);
        if (!clash.rows.length) break;
        slug = `${base}-ctc${n === 1 ? '' : n}`; n++;
      }
      const ins = await pool.query(
        `INSERT INTO products (vendor_id, brand_id, name, collection, category_id, status, slug)
         VALUES ($1,$2,$3,$4,$5,'active',$6) RETURNING id`,
        [vendorId, brandId, p.name, p.collection, catIds[p.category], slug]);
      prodId = ins.rows[0].id; prodNew++;
    }

    for (const s of newSkus) {
      const ins = await pool.query(
        `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type, status)
         VALUES ($1,$2,$3,$4,$5,$6,'active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
        [prodId, s.vendor_sku, `CTC-${s.vendor_sku}`, s.variant_name, s.sell_by, s.accessory ? 'accessory' : null]);
      if (!ins.rows.length) { skuSkip++; continue; }
      const skuId = ins.rows[0].id; skuNew++;
      await upsertPricing(pool, skuId, { cost: s.cost, retail_price: s.cost * 2, price_basis: s.price_basis });
      if (s.packaging) {
        await pool.query(
          `INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box=EXCLUDED.sqft_per_box, pieces_per_box=EXCLUDED.pieces_per_box`,
          [skuId, s.packaging.sqft_per_box, s.packaging.pieces_per_box]);
      }
      for (const [slug, val] of Object.entries(s.attrs)) {
        if (!attrIds[slug] || val == null || val === '') continue;
        await pool.query(
          `INSERT INTO sku_attributes (sku_id, attribute_id, value) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id, attribute_id) DO UPDATE SET value=EXCLUDED.value`,
          [skuId, attrIds[slug], String(val).trim()]);
      }
    }
  }
  console.log(`\nProducts created: ${prodNew}; SKUs inserted: ${skuNew}; skipped existing: ${skuSkip}`);
  console.log('All SKUs imageless — caltilecenter.com image scrape is the follow-up.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
