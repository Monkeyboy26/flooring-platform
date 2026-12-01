// Onboard The Flooring Family (TFF, Santa Fe Springs — dba "Woody & Lamy",
// woodylamyfloor.com) from the 2026 price list (eff. 3/1/26, pdf in this dir).
// Onboarded hidden/white-label, then UNHIDDEN per Kian 2026-11-30 — the
// vendor name shows publicly (site shows $0.00 without a dealer login).
//
// Modeling mirrors AFD (same product family — SPC/laminate importer):
//   - Each color = one product with a single field SKU (sell_by 'box',
//     price_basis 'per_sqft', sqft_per_box packaging).
//   - Cost = LESS-PALLET price (small-lot buy price, the AFD "Job Pack" call).
//     Over-pallet (52-box) prices are ~$0.20/sqft lower — kept in vendor notes.
//   - Moldings = per-piece accessories (cost = PCS price, not the full-box
//     rate), linked to every plank of their floor type via sku_accessories.
//   - Underlayment = per-roll accessories, linked to all planks.
//   - Retail routes through base.js upsertPricing (retail=2x in -> 1.70x
//     keystone + charm9 + $1.50 covering floor), same as MMT/BCS onboards.
//   - MDF Gesso baseboard section intentionally NOT onboarded (house rule from
//     the AFD onboard: MDF baseboard/casing/crown excluded per store owner).
//
// Images: woodylamyfloor.com only carries Pacific Beauty (4/4 colors),
// Atlantis (7/7) and the two underlayments — those get vendor-URL media here
// (mirror cron localizes). Grandeur laminate, Native/Timeless/American Beauty
// (32 colors) and all moldings have NO imagery anywhere on the site.
//
//   docker exec -e DB_HOST=db flooring-api node data/tff/tff-onboard-2026-11-30.mjs [--apply]
import pg from 'pg';
import { upsertPricing, slugify } from '../../scrapers/base.js';

const { Pool } = pg;
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');

const VENDOR = {
  name: 'The Flooring Family',
  code: 'TFF',
  public_code: '840',
  website: 'https://www.woodylamyfloor.com',
  phone: '562-777-9194',
  email: 'theflooringfamily.oh@gmail.com',
  address: '11122 Shoemaker Ave, Santa Fe Springs, CA 90670',
  notes: 'dba "Woody & Lamy" (woodylamyfloor.com). Onboarded from the 2026 price list eff. 3/1/26. ' +
    'Cost = LESS-PALLET price; over-pallet (52 boxes, ~1,222-1,245 sqft) costs run $0.20/sqft lower ' +
    '(laminate 2.19, SPC 2.29), moldings have a lower full-box rate, underlayment drops at 25-50 rolls ' +
    '(Combo Foam $0.09/sqft, Comfort Step $0.28/sqft). Toll-free order desk 1-888-827-5554, ' +
    'fax 562-777-9196, alt email theflooringfamily.jmk@gmail.com. MDF Gesso Prime baseboard section ' +
    'NOT onboarded (house rule, mirrors AFD). Site only images Pacific Beauty + Atlantis + underlayment.',
};

const IMG = 'https://www.woodylamyfloor.com/image/';

// ── Flooring collections ────────────────────────────────────────────────
const SPC_BASE = {
  family: 'spc', category: 'lvp-plank', material: 'SPC',
  cost: 2.49, sqft_box: 23.95, pcs_box: 8,
  specs: {
    construction: '100% Waterproof Rigid Core (SPC)',
    thickness: '6 mm', length: '48 in',
    wear_layer: '20 mil (0.5 mm)',
    underlayer: 'Attached 1.5 mm EVA pad',
    edge_type: 'Painted V-Groove',
    installation_method: 'Floating (Unilin Click)',
    features: '100% Waterproof',
  },
};
const COLLECTIONS = [
  {
    collection: 'Grandeur', family: 'laminate', category: 'laminate', material: 'Laminate',
    cost: 2.39, sqft_box: 23.50, pcs_box: 6,
    specs: {
      construction: 'Waterproof Performance Laminate',
      thickness: '12 mm', width: '9.4 in', length: '60 in',
      abrasion_resistance: 'AC4',
      surface_texture: 'EIR Embossed, Ultra Matt (0 gloss)',
      edge_type: 'Painted V-Groove',
      installation_method: 'Floating (Unilin Click)',
      certification: 'FloorScore Certified, CARB2',
      core_type: 'Waterproof Black Core',
      features: 'Waterproof',
    },
    colors: [
      ['BCL12/EVE001', 'Everglade'], ['BCL12/OLY002', 'Olympia'],
      ['BCL12/ARI003', 'Aria'], ['BCL12/ELM004', 'Elmont'],
      ['BCL12/SAV005', 'Savoy'], ['BCL12/SOR006', 'Sorrento'],
      ['BCL12/SEV007', 'Sevilla'], ['BCL12/CAL008', 'Caldera'],
    ],
  },
  {
    ...SPC_BASE, collection: 'Native Beauty',
    specs: { ...SPC_BASE.specs, width: '9 in' },           // 1220 x 228 mm
    colors: [
      ['SPC6.0/MS8001', 'Moon Slate'], ['SPC6.0/AG8002', 'Arctic Grey'],
      ['SPC6.0/SC8003', 'Sand Canyon'], ['SPC6.0/CG8004', 'Cedar Grove'],
      ['SPC6.0/TC8005', 'Terra Cotta'], ['SPC6.0/AO8006', 'Auburn Oak'],
      ['SPC6.0/CO8007', 'Camel Oak'],
    ],
  },
  {
    ...SPC_BASE, collection: 'Timeless Beauty',
    specs: { ...SPC_BASE.specs, width: '9 in' },           // 1220 x 228 mm
    colors: [
      ['SPC6.0/AB4001', 'Almond Beige'], ['SPC6.0/FB4002', 'French Beige'],
      ['SPC6.0/MB4003', 'Mocha Beige'], ['SPC6.0/RB4004', 'Royal Beige'],
    ],
  },
  {
    ...SPC_BASE, collection: 'Pacific Beauty',
    specs: { ...SPC_BASE.specs, width: '9 in', edge_type: 'Micro Beveled' },
    colors: [
      ['SPC6.0/B6583-1', 'Balboa', 'PACIFIC%20BEAUTY/Balboa.jpg'],
      ['SPC6.0/J6583-2', 'Javis', 'PACIFIC%20BEAUTY/Javis.jpg'],
      ['SPC6.0/SC6583-3', 'Santa Cruz', 'PACIFIC%20BEAUTY/Santa%20Cruz.jpg'],
      ['SPC6.0/SR6583-6', 'Santa Rosa', 'PACIFIC%20BEAUTY/Santa%20Rosa.jpg'],
    ],
  },
  {
    ...SPC_BASE, collection: 'Atlantis',
    specs: { ...SPC_BASE.specs, width: '9 in' },           // 1220 x 227 mm
    colors: [
      ['SPC45/C7001', 'Capri', 'Atlantis/CAPRI_JC-6633-4%20Pave.jpg'],
      ['SPC45/S7002', 'Santorini', 'Atlantis/Santorini.png'],
      ['SPC45/M7003', 'Majorca', 'Atlantis/Majorca.png'],
      ['SPC45/C7004', 'Corsica', 'Atlantis/Corsica.png'],
      ['SPC45/K7005', 'Kekova', 'Atlantis/Kekova.png'],
      ['SPC45/C7006', 'Crete', 'Atlantis/Crete.png'],
      ['SPC45/S7007', 'Sicily', 'Atlantis/SICILY_JC-6633-5%20Pave.jpg'],
    ],
  },
  {
    ...SPC_BASE, collection: 'American Beauty',
    specs: { ...SPC_BASE.specs, width: '7 in' },           // 1220 x 180 mm
    colors: [
      ['SPC6.0/3835-1', 'Royal Oak'], ['SPC6.0/3835-2', 'White Oak'],
      ['SPC6.0/3835-4', 'Angel Oak'], ['SPC6.0/3835-5', 'Jackson Oak'],
      ['SPC6.0/3835-8', 'Boyington Oak'], ['SPC6.0/3835-9', 'Treaty Oak'],
      ['SPC6.0/3835-10', 'Hazelnut Oak'], ['SPC6.0/3835-11', 'Windsor Oak'],
      ['SPC6.0/3835-12', 'Hamilton Oak'], ['SPC6.0/3835-13', 'Columbian Oak'],
      ['SPC6.0/3835-14', 'Natural Oak'], ['SPC6.0/3835-15', 'Red Oak'],
      ['SPC6.0/3835-16', 'Golden Oak'],
    ],
  },
];

// ── Moldings (per piece; cost = PCS price, box rate in notes) ───────────
// No vendor item numbers on the molding pages -> synthesized codes.
const MOLD_TYPES = [
  ['QR', 'Quarter Round'], ['TM', 'Transition Profile'], ['RED', 'Reducer'],
  ['OSN', 'Overlap Stairnose'], ['EM', 'End Molding'], ['FSN', 'Flushed Stairnose'],
];
const MOLDINGS = [
  // [code suffix, name, cost(pcs), box price, pcs/box, dimension]
  { group: 'LAM', label: '12 mm Laminate', length: '8 ft', items: [
    ['QR', 12.49, 9.99, 20, '8 ft'], ['TM', 19.49, 16.49, 20, '8 ft'],
    ['RED', 19.49, 16.49, 20, '8 ft'], ['OSN', 21.99, 19.99, 10, '8 ft'],
    ['EM', 19.49, 16.49, 20, '8 ft'], ['FSN', 33.99, 30.99, 6, '8 ft'],
  ]},
  { group: 'SPC', label: 'SPC', length: '94.5 in', items: [
    ['QR', 14.99, 12.49, 20, '94.5 in x 28 mm x 15 mm'],
    ['TM', 23.99, 20.99, 20, '94.5 in x 45 mm x 10 mm'],
    ['RED', 23.99, 20.99, 20, '94.5 in x 45 mm x 10 mm'],
    ['OSN', 27.49, 25.49, 10, '94.5 in x 53 mm x 18 mm'],
    ['EM', 23.99, 20.99, 20, '94.5 in x 35 mm x 10 mm'],
    ['FSN', 37.99, 34.99, 6, '94.5 in x 110 mm x 25 mm'],
  ]},
];

// ── Underlayment (per roll) ─────────────────────────────────────────────
const UNDERLAYMENT = [
  { code: 'UND-COMBO-200', product: 'Combo Foam Underlayment', variant: '200 sq ft Roll',
    cost: 24.00, coverage: '200 sq ft/roll',
    desc: '3.0 mm EPE foam underlayment with aluminium foil moisture barrier. 200 sq ft per roll.',
    images: ['EPE30-L.jpg', 'products/moldings/combo_foam.jpg'] },
  { code: 'UND-CSTEP-200', product: 'Comfort Step Underlayment', variant: '200 sq ft Roll',
    cost: 68.00, coverage: '200 sq ft/roll',
    desc: '3.0 mm black EVA underlayment with aluminium foil moisture barrier. Premium sound-dampening pad for floating floors.',
    images: ['EVA30-L%20(1).jpg', 'products/moldings/comfort_step.jpg'] },
  { code: 'UND-CSTEP-100', product: 'Comfort Step Underlayment', variant: '100 sq ft Roll',
    cost: 34.00, coverage: '100 sq ft/roll',
    desc: '3.0 mm black EVA underlayment with aluminium foil moisture barrier. Premium sound-dampening pad for floating floors.',
    images: [] },
];

// ── Description builders (AFD style, brandless — hidden vendor) ─────────
function flooringDesc(col, colorName) {
  const s = col.specs;
  const size = `${s.width} x ${s.length} x ${s.thickness}`;
  if (col.family === 'laminate') {
    return {
      short: `Waterproof performance laminate — ${s.width} x ${s.length}, ${s.abrasion_resistance} rated.`,
      long: `${colorName} — ${s.thickness} waterproof performance laminate plank, ${s.width} x ${s.length}. ` +
        `${s.abrasion_resistance} abrasion rating with EIR embossed, ultra-matt (0 gloss) surface and painted V-groove edges. ` +
        `Unilin Click floating installation over a waterproof black core. FloorScore certified, CARB2 compliant. ` +
        `${col.sqft_box} sq ft per box.`,
    };
  }
  return {
    short: `SPC rigid-core waterproof vinyl plank — ${s.width} x ${s.length}, ${s.wear_layer} wear layer.`,
    long: `${colorName} — ${s.thickness} SPC rigid-core waterproof vinyl plank (${col.collection} collection), ${size}, ` +
      `with a ${s.wear_layer} wear layer, ${s.edge_type.toLowerCase()} edges and an attached 1.5 mm EVA pad. ` +
      `Unilin Click floating installation. 100% waterproof. ${col.sqft_box} sq ft per box.`,
  };
}

// ── Apply ────────────────────────────────────────────────────────────────
async function main() {
  // Plan summary
  const nColors = COLLECTIONS.reduce((n, c) => n + c.colors.length, 0);
  const nImaged = COLLECTIONS.reduce((n, c) => n + c.colors.filter(x => x[2]).length, 0);
  console.log(`TFF onboard plan: ${nColors} flooring colors (${COLLECTIONS.map(c => `${c.collection} ${c.colors.length}`).join(', ')})`);
  console.log(`  + 12 moldings + ${UNDERLAYMENT.length} underlayment skus; ${nImaged} colors imaged from site`);
  for (const col of COLLECTIONS) {
    console.log(`\n[${col.category}] ${col.collection} — cost $${col.cost}/sf, ${col.sqft_box} sf/box (${col.pcs_box} pcs)`);
    for (const [code, name, img] of col.colors) console.log(`   ${code.padEnd(18)} ${name.padEnd(16)}${img ? ' [img]' : ''}`);
  }
  if (!APPLY) { console.log('\nDRY RUN — re-run with --apply to insert.'); await pool.end(); return; }

  // Vendor (insert-only; resolve by name — never upsert by code, see AFD/ARK)
  let { rows: vRows } = await pool.query(`SELECT id FROM vendors WHERE name=$1 OR website=$2`, [VENDOR.name, VENDOR.website]);
  let vendorId = vRows[0]?.id;
  if (!vendorId) {
    const ins = await pool.query(
      `INSERT INTO vendors (name, code, website, phone, email, address, public_code, is_active, hide_public_name, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,true,false,$8) RETURNING id`,
      [VENDOR.name, VENDOR.code, VENDOR.website, VENDOR.phone, VENDOR.email, VENDOR.address, VENDOR.public_code, VENDOR.notes]);
    vendorId = ins.rows[0].id;
    console.log('\nCreated vendor TFF', vendorId);
  }

  const catIds = {};
  for (const slug of ['laminate', 'lvp-plank', 'transitions-moldings', 'underlayment']) {
    const r = await pool.query(`SELECT id FROM categories WHERE slug=$1`, [slug]);
    if (!r.rows.length) throw new Error(`missing category ${slug}`);
    catIds[slug] = r.rows[0].id;
  }
  const attrIds = {};
  {
    const r = await pool.query(`SELECT slug, id FROM attributes`);
    for (const row of r.rows) attrIds[row.slug] = row.id;
  }
  const setAttr = async (skuId, slug, val) => {
    if (!attrIds[slug] || val == null || val === '') return;
    await pool.query(
      `INSERT INTO sku_attributes (sku_id, attribute_id, value) VALUES ($1,$2,$3)
       ON CONFLICT (sku_id, attribute_id) DO UPDATE SET value=EXCLUDED.value`,
      [skuId, attrIds[slug], String(val).trim()]);
  };
  const addMedia = async (productId, url, type, sort) => pool.query(
    `INSERT INTO media_assets (product_id, asset_type, url, original_url, sort_order, source)
     VALUES ($1,$2,$3,$3,$4,'import')
     ON CONFLICT (product_id, asset_type, sort_order) WHERE sku_id IS NULL
     DO UPDATE SET url=EXCLUDED.url, original_url=EXCLUDED.original_url`,
    [productId, type, url, sort]);

  const { rows: ex } = await pool.query(
    `SELECT s.vendor_sku FROM skus s JOIN products p ON p.id=s.product_id WHERE p.vendor_id=$1`, [vendorId]);
  const existing = new Set(ex.map(r => r.vendor_sku));

  async function makeProduct(name, collection, catSlug, shortD, longD) {
    const found = await pool.query(
      `SELECT id FROM products WHERE vendor_id=$1 AND name=$2 AND collection=$3`, [vendorId, name, collection]);
    if (found.rows.length) return found.rows[0].id;
    const base = slugify(name);
    let slug = base, n = 1;
    for (;;) {
      const clash = await pool.query(`SELECT 1 FROM products WHERE slug=$1`, [slug]);
      if (!clash.rows.length) break;
      slug = `${base}-tff${n === 1 ? '' : n}`;
      n++;
    }
    const ins = await pool.query(
      `INSERT INTO products (vendor_id, name, collection, category_id, status, slug, description_short, description_long)
       VALUES ($1,$2,$3,$4,'active',$5,$6,$7) RETURNING id`,
      [vendorId, name, collection, catIds[catSlug], slug, shortD, longD]);
    return ins.rows[0].id;
  }

  let skuNew = 0, skuSkip = 0;
  const lamPlankSkus = [], spcPlankSkus = [], lamAccSkus = [], spcAccSkus = [], undSkus = [];

  // ---- Flooring ----
  for (const col of COLLECTIONS) {
    for (const [code, colorName, img] of col.colors) {
      if (existing.has(code)) { skuSkip++; continue; }
      const { short, long } = flooringDesc(col, colorName);
      const prodId = await makeProduct(colorName, col.collection, col.category, short, long);
      const internal = `TFF-${code.split('/').pop()}`;
      const s = col.specs;
      const ins = await pool.query(
        `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, status)
         VALUES ($1,$2,$3,$4,'box','active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
        [prodId, code, internal, `${s.width} x ${s.length} x ${s.thickness} Plank`]);
      if (!ins.rows.length) { skuSkip++; continue; }
      const skuId = ins.rows[0].id;
      skuNew++;
      (col.family === 'laminate' ? lamPlankSkus : spcPlankSkus).push(skuId);
      await upsertPricing(pool, skuId, { cost: col.cost, retail_price: col.cost * 2, price_basis: 'per_sqft' });
      await pool.query(
        `INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box) VALUES ($1,$2,$3)
         ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box=EXCLUDED.sqft_per_box, pieces_per_box=EXCLUDED.pieces_per_box`,
        [skuId, col.sqft_box, col.pcs_box]);
      await setAttr(skuId, 'color', colorName);
      await setAttr(skuId, 'material', col.material);
      await setAttr(skuId, 'collection', col.collection);
      await setAttr(skuId, 'size', `${s.width} x ${s.length} x ${s.thickness}`);
      for (const [slug, val] of Object.entries(s)) await setAttr(skuId, slug, val);
      if (img) await addMedia(prodId, IMG + img, 'primary', 0);
      console.log(`  + [${col.collection}] ${colorName} (${code}) $${col.cost}/sf${img ? ' [img]' : ''}`);
    }
  }

  // ---- Moldings ----
  for (const grp of MOLDINGS) {
    for (const [suffix, cost, boxPrice, pcsBox, dim] of grp.items) {
      const typeName = MOLD_TYPES.find(t => t[0] === suffix)[1];
      const code = `${grp.group}-${suffix}`;
      if (existing.has(code)) { skuSkip++; continue; }
      const name = `${grp.label} ${typeName}`;
      const desc = `${typeName} for ${grp.label.toLowerCase()} flooring — ${dim}. Sold per piece ` +
        `(${pcsBox} pcs per box).`;
      const prodId = await makeProduct(name, `${grp.label} Trim & Accessories`, 'transitions-moldings',
        desc.split(' — ')[0] + '.', desc);
      const ins = await pool.query(
        `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type, accessory_label, status)
         VALUES ($1,$2,$3,$4,'unit','accessory',$5,'active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
        [prodId, code, `TFF-${code}`, dim, typeName]);
      if (!ins.rows.length) { skuSkip++; continue; }
      const skuId = ins.rows[0].id;
      skuNew++;
      (grp.group === 'LAM' ? lamAccSkus : spcAccSkus).push(skuId);
      await upsertPricing(pool, skuId, { cost, retail_price: cost * 2, price_basis: 'per_unit' });
      await setAttr(skuId, 'material', grp.group === 'LAM' ? 'MDF' : 'SPC');
      await setAttr(skuId, 'length', grp.length);
      await setAttr(skuId, 'dimensions', dim);
      console.log(`  + [molding] ${name} (${code}) $${cost}/ea (box rate $${boxPrice})`);
    }
  }

  // ---- Underlayment ----
  for (const u of UNDERLAYMENT) {
    if (existing.has(u.code)) { skuSkip++; continue; }
    const prodId = await makeProduct(u.product, 'Underlayment', 'underlayment',
      u.desc.split('.')[0] + '.', u.desc);
    const ins = await pool.query(
      `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type, accessory_label, status)
       VALUES ($1,$2,$3,$4,'unit','accessory',$5,'active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
      [prodId, u.code, `TFF-${u.code}`, u.variant, u.product.replace(' Underlayment', '')]);
    if (!ins.rows.length) { skuSkip++; continue; }
    const skuId = ins.rows[0].id;
    skuNew++;
    undSkus.push(skuId);
    await upsertPricing(pool, skuId, { cost: u.cost, retail_price: u.cost * 2, price_basis: 'per_unit' });
    await setAttr(skuId, 'material', 'Foam / EVA');
    await setAttr(skuId, 'roll_length', u.coverage);
    for (let i = 0; i < u.images.length; i++)
      await addMedia(prodId, IMG + u.images[i], i === 0 ? 'primary' : 'alternate', i === 0 ? 0 : i);
    console.log(`  + [underlayment] ${u.product} ${u.variant} (${u.code}) $${u.cost}/roll`);
  }

  // ---- Matching accessories on every plank ----
  let links = 0;
  const link = async (parents, accs) => {
    for (const p of parents) for (let i = 0; i < accs.length; i++) {
      await pool.query(
        `INSERT INTO sku_accessories (parent_sku_id, accessory_sku_id, sort_order) VALUES ($1,$2,$3)
         ON CONFLICT (parent_sku_id, accessory_sku_id) DO UPDATE SET sort_order=EXCLUDED.sort_order`,
        [p, accs[i], i]);
      links++;
    }
  };
  await link(lamPlankSkus, [...lamAccSkus, ...undSkus]);
  await link(spcPlankSkus, [...spcAccSkus, ...undSkus]);

  console.log(`\nSKUs inserted: ${skuNew}; skipped existing: ${skuSkip}; accessory links: ${links}`);
  console.log('Imageless: Grandeur (8), Native Beauty (7), Timeless Beauty (4), American Beauty (13), all moldings — not on woodylamyfloor.com.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
