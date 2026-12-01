// Onboard Padua Surfaces (PAD, Fullerton CA) from the Job Pack price list
// September 2026 (padua-pricelist-2026-09.docx in this dir; Job Pack = our
// buy price). Insert-only / idempotent: re-runs skip existing vendor_skus.
//
// UNHIDDEN vendor (like TFF): paduasurfaces.com is a public brand site with
// no public pricing (dealer login at paduainventory.com for stock/orders).
//
// Modeling mirrors CTC (porcelain tile, no vendor item codes -> synthesized):
//   - One product per collection ("{Collection} Porcelain Tile") with
//     color x size x finish field skus: sell_by=unit, per_sqft, packaging
//     from the price list (pcs/box + sf/box).
//   - Hexagon mosaics ($9.59/PC, 12"x12.5" sheet, 11 sheets/box) -> separate
//     "{Collection} Mosaic" product, per_unit sheet skus (1.04 sf coverage).
//   - Retail routes through base.js upsertPricing (2x in -> keystone + charm9
//     + margin floors), same as CTC/MMT/BCS/TFF onboards.
//
// Naming: SITE collection names win (public-facing); price-list aliases are
// recorded in vendor notes (NATURE WOOD -> River Wood, LOFT MODERNE -> Loft,
// "... NEXT" suffixes dropped). Pietra 1.0/2.0 have no site page -> imageless.
//
// Images (paduasurfaces.com, static /images/collections/{slug}/...):
//   - swatch-{color}.jpg  -> sku-level primary for every sku of that color,
//     first color's swatch doubles as the product-level primary (flat swatch
//     as primary per house rule, never a room scene).
//   - hero/gallery-N.jpg  -> product-level lifestyle (field product only).
//   External URLs localize via the nightly image-mirror cron.
//
//   docker exec -e DB_HOST=db flooring-api node data/padua/padua-onboard-2026-11-30.mjs [--apply]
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
  name: 'Padua Surfaces',
  code: 'PAD',
  public_code: '841',
  website: 'https://www.paduasurfaces.com',
  phone: '657-279-7553',
  email: 'info@paduasurfaces.com',
  address: '2430 Cypress Way, Fullerton, CA 92831',
  notes: 'Onboarded from the Job Pack price list September 2026 (Job Pack = buy price). ' +
    'Showroom/warehouse Fullerton, Mon-Fri 8:30-4:30 PT. Dealer portal paduainventory.com ' +
    '(live stock, orders, invoices). Price-list aliases vs site names: NATURE WOOD = River Wood, ' +
    'LOFT MODERNE = Loft, "NEXT" suffix dropped (Calacatta Borghini/Ceppo/Coastline/Italian Marble/' +
    'Metal Max/Statuario Smart); ITALIAN MARBLE color BIANCO. Dreamy Pearl = special order per site. ' +
    'Pietra 1.0/2.0 made in Spain, in/outdoor, not on the site (no imagery). Berna made in Spain.',
};

const IMG = 'https://www.paduasurfaces.com/images/collections/';

// shared field-size packaging (price list): [pcs/box, sf/box]
const PKG = {
  '12" x 24"': [8, 15.50],
  '24" x 48"': [2, 15.50],
  '24" x 24"': [4, 15.50],
  '9" x 48"':  [5, 14.85],
  '8" x 48"':  [8, 20.66],
};
const MOSAIC = { cost: 9.59, sheet: '12" x 12.5"', sqft: 1.04, label: '3.25" Hexagon Mosaic' };

// standard price tiers: 12x24/24x24 matte 2.09, polished 2.19; 24x48 matte 2.69, polished 2.79
const F = (size, finish, cost) => ({ size, finish, cost });
const STD4 = [F('12" x 24"', 'Matte', 2.09), F('12" x 24"', 'Polished', 2.19),
              F('24" x 48"', 'Matte', 2.69), F('24" x 48"', 'Polished', 2.79)];
const STD2M = [F('12" x 24"', 'Matte', 2.09), F('24" x 48"', 'Matte', 2.69)];

const COLLECTIONS = [
  { collection: 'Ace', slug: 'ace', look: 'Concrete', thickness: '9 mm',
    colors: ['Ivory', 'Beige', 'Charcoal'], field: STD2M, mosaic: 'Matte', deepInk: true,
    desc: 'Ace delivers a clean, versatile concrete-look surface for contemporary interiors with subtle tonal character, printed with Deep Ink technology.' },
  { collection: 'Berna', slug: 'berna', look: 'Wood', thickness: '8.5 mm', madeIn: 'Spain',
    colors: ['Sand', 'Camel', 'Umber'], field: [F('9" x 48"', 'Matte', 2.89)],
    desc: 'Berna brings the warmth and grain of alpine oak to a long, slender porcelain plank, printed from thirty-one different faces so a run of floor never visibly repeats. Made in Spain.' },
  { collection: 'Calacatta Borghini', slug: 'calacatta-borghini', look: 'Marble', thickness: '9 mm',
    colors: ['Calacatta Borghini'], swatchFile: 'swatch-calacatta.jpg', field: STD4, mosaic: 'Matte',
    desc: 'Calacatta Borghini captures expressive marble character and sophisticated veining in a porcelain collection designed for striking floors and walls.' },
  { collection: 'Ceppo', slug: 'ceppo', look: 'Stone', thickness: '9.2 mm',
    colors: ['Light', 'Medium', 'Dark'], field: [F('24" x 24"', 'Matte', 2.09)], mosaic: 'Matte',
    desc: 'Ceppo takes inspiration from the unmistakable aggregate character of Ceppo stone, creating an expressive architectural porcelain surface.' },
  { collection: 'Coastline', slug: 'coastline', look: 'Marble', thickness: '9 mm',
    colors: ['Malibu', 'Pebble Beach'],
    field: [F('12" x 24"', 'Matte', 2.09), F('12" x 24"', 'Polished', 2.19)], mosaic: 'Matte',
    desc: 'Coastline uses distinctive horizontal movement and layered stone character to create a relaxed but sophisticated architectural surface.' },
  { collection: 'Dreamy', slug: 'dreamy', look: 'Marble', thickness: '9 mm',
    colors: ['White', 'Cream', 'Pearl'], field: [F('24" x 48"', 'Polished', 2.79)], mosaic: 'Polished',
    desc: 'Dreamy brings soft marble movement and a sophisticated neutral palette into a porcelain collection created for elegant contemporary spaces.' },
  { collection: 'Italian Marble', slug: 'italian-marble', look: 'Marble', thickness: '9 mm',
    colors: ['Bianco'], swatchFile: 'swatch-italian.jpg', field: STD4, mosaic: 'Matte',
    desc: 'Italian Marble offers a refined and restrained interpretation of classic marble with delicate movement suited to sophisticated modern interiors.' },
  { collection: 'Limestone', slug: 'limestone', look: 'Stone', thickness: '9 mm',
    colors: ['Chalk', 'Cream', 'Coal'], field: [F('24" x 48"', 'Matte', 2.69)], mosaic: 'Matte',
    desc: 'Limestone brings understated natural stone character to contemporary spaces through warm neutral colors and a refined porcelain surface.' },
  { collection: 'Loft', slug: 'loft', look: 'Concrete', thickness: '9 mm',
    colors: ['Perla', 'Ice'], field: [F('12" x 24"', 'Matte', 2.09)],
    desc: 'Loft offers a restrained concrete-inspired surface and soft neutral palette designed to complement clean contemporary environments.' },
  { collection: 'Metal Max', slug: 'metal-max', look: 'Concrete', thickness: '9.2-10 mm',
    colors: ['Light Grey', 'Medium Grey', 'Dark Grey'], application: 'Indoor & Outdoor',
    field: [F('12" x 24"', 'Matte', 2.09), F('24" x 48"', 'Matte', 2.69),
            F('24" x 48"', 'Anti-Slip R11', 2.69)], mosaic: 'Matte',
    desc: 'Metal Max combines concrete and metallic influences in a sophisticated porcelain collection designed for contemporary residential and commercial environments, indoors and out.' },
  { collection: 'Miura', slug: 'miura', look: 'Stone', thickness: '9 mm',
    colors: ['White', 'Beige'], field: STD2M, mosaic: 'Matte',
    desc: 'Miura interprets the distinctive character of travertine through a refined porcelain surface, bringing natural movement and contemporary simplicity to modern interiors.' },
  { collection: 'Monza', slug: 'monza', look: 'Stone', thickness: '9.2-10 mm',
    colors: ['Spring', 'Wind', 'Storm', 'Coal'], field: STD2M, mosaic: 'Matte',
    desc: 'Monza combines sophisticated stone character with a versatile range of neutral tones, from bright and understated to deeper architectural shades.' },
  { collection: 'Motley', slug: 'motley', look: 'Stone', thickness: '9.2-10 mm',
    colors: ['Leucos', 'Litos', 'Geo', 'Nero'], field: STD2M, mosaic: 'Matte',
    desc: 'Motley draws inspiration from natural sedimentary stone and slate, combining visible texture, tonal variation and contemporary character.' },
  { collection: 'Nova', slug: 'nova', look: 'Stone', thickness: '9 mm',
    colors: ['Light', 'Beige'], field: [F('24" x 48"', 'Matte', 2.69)], mosaic: 'Matte',
    desc: 'Nova captures the natural elegance of stone with a soft, refined look that brings warmth and sophistication to any space.' },
  { collection: 'Pietra 1.0', slug: null, look: 'Stone', madeIn: 'Spain', application: 'Indoor & Outdoor',
    colors: ['Beige'],
    field: [{ size: '24" x 48"', finish: 'Matte', cost: 3.59, pkg: [3, 23.25] },
            { size: '48" x 48"', finish: 'Matte', cost: 4.59, pkg: [2, 30.99] }],
    desc: 'Pietra 1.0 is a stone-look porcelain paver rated for indoor and outdoor application. Made in Spain.' },
  { collection: 'Pietra 2.0', slug: null, look: 'Stone', madeIn: 'Spain', application: 'Indoor & Outdoor',
    colors: ['Beige', 'White'],
    field: [{ size: '24" x 48"', finish: 'Matte', cost: 3.59, pkg: [3, 23.25] },
            { size: '48" x 48"', finish: 'Matte', cost: 4.59, pkg: [2, 30.99] }],
    desc: 'Pietra 2.0 is a stone-look porcelain paver rated for indoor and outdoor application. Made in Spain.' },
  { collection: 'River Wood', slug: 'river-wood', look: 'Wood', thickness: '10 mm',
    colors: ['Limed', 'Pure', 'Vintage', 'Eiger'], field: [F('8" x 48"', 'Matte', 2.99)],
    desc: 'River Wood captures the warmth, grain and natural variation of wood in a durable porcelain plank designed for contemporary interiors.' },
  { collection: 'Stage Travertine', slug: 'stage-travertine', look: 'Stone', thickness: '9 mm',
    colors: ['White', 'Beige'], field: STD2M, mosaic: 'Matte',
    desc: 'Stage Travertine celebrates the natural movement and warmth of travertine in a contemporary porcelain collection designed for residential and commercial environments.' },
  { collection: 'Statuario Smart', slug: 'statuario-smart', look: 'Marble', thickness: '9 mm',
    colors: ['Statuario Smart'], swatchFile: 'swatch-statuario.jpg', field: STD4, mosaic: 'Matte',
    desc: 'Statuario Smart interprets the timeless character of classic Statuario marble through a bright, elegant and versatile porcelain surface.' },
];

// lifestyle shots per site slug (hero + gallery, exact filenames from the site)
const LIFESTYLE = {
  'ace': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg'],
  'berna': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg'],
  'calacatta-borghini': ['gallery-1.jpg'],
  'ceppo': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg'],
  'coastline': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg'],
  'dreamy': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg'],
  'italian-marble': ['hero.jpg', 'gallery-1.jpg'],
  'limestone': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg'],
  'loft': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg'],
  'metal-max': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg'],
  'miura': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg'],
  'monza': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg'],
  'motley': ['gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg', 'gallery-5.jpg'],
  'nova': ['gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg'],
  'river-wood': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg', 'gallery-4.jpg'],
  'stage-travertine': ['gallery-1.jpg', 'gallery-2-v2.jpg'],
  'statuario-smart': ['hero.jpg', 'gallery-1.jpg', 'gallery-2.jpg', 'gallery-3.jpg'],
};

const swatchUrl = col => color =>
  col.slug ? IMG + col.slug + '/' + (col.swatchFile || `swatch-${slugify(color)}.jpg`) : null;

const skuCode = (...bits) => bits.filter(Boolean).join(' ')
  .toUpperCase().replace(/[^A-Z0-9.]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

// ── plan ────────────────────────────────────────────────────────────────────
let planSkus = 0, planImaged = 0;
for (const c of COLLECTIONS) {
  const per = c.field.length + (c.mosaic ? 1 : 0);
  planSkus += per * c.colors.length;
  if (c.slug) planImaged += per * c.colors.length;
  console.log(`${c.collection.padEnd(20)} ${String(c.colors.length).padStart(2)} colors x ${per} variants` +
    `${c.mosaic ? ' (+mosaic)' : ''}${c.slug ? '' : '  [NO SITE IMAGES]'}`);
}
console.log(`\nPadua onboard plan: ${COLLECTIONS.length} collections, ${planSkus} skus (${planImaged} imaged via site swatches)`);
if (!APPLY) { console.log('\nDRY RUN — re-run with --apply to insert.'); await pool.end(); process.exit(0); }

// ── apply ───────────────────────────────────────────────────────────────────
async function main() {
  let { rows: vRows } = await pool.query(`SELECT id FROM vendors WHERE name=$1 OR code=$2`, [VENDOR.name, VENDOR.code]);
  let vendorId = vRows[0]?.id;
  if (!vendorId) {
    const ins = await pool.query(
      `INSERT INTO vendors (name, code, website, phone, email, address, public_code, is_active, hide_public_name, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,true,false,$8) RETURNING id`,
      [VENDOR.name, VENDOR.code, VENDOR.website, VENDOR.phone, VENDOR.email, VENDOR.address, VENDOR.public_code, VENDOR.notes]);
    vendorId = ins.rows[0].id;
    console.log('Created vendor PAD', vendorId);
  }

  const catIds = {};
  for (const slug of ['porcelain-tile', 'mosaic-tile']) {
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
  const addProdMedia = (productId, url, type, sort) => pool.query(
    `INSERT INTO media_assets (product_id, asset_type, url, original_url, sort_order, source)
     VALUES ($1,$2,$3,$3,$4,'paduasurfaces.com')
     ON CONFLICT (product_id, asset_type, sort_order) WHERE sku_id IS NULL
     DO UPDATE SET url=EXCLUDED.url, original_url=EXCLUDED.original_url`,
    [productId, type, url, sort]);
  const addSkuMedia = (productId, skuId, url) => pool.query(
    `INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order, source)
     VALUES ($1,$2,'primary',$3,$3,0,'paduasurfaces.com')
     ON CONFLICT (product_id, sku_id, asset_type, sort_order) WHERE sku_id IS NOT NULL
     DO UPDATE SET url=EXCLUDED.url, original_url=EXCLUDED.original_url`,
    [productId, skuId, url]);

  const { rows: ex } = await pool.query(
    `SELECT s.vendor_sku FROM skus s JOIN products p ON p.id=s.product_id WHERE p.vendor_id=$1`, [vendorId]);
  const existing = new Set(ex.map(r => r.vendor_sku));

  async function makeProduct(name, collection, catSlug, shortD, longD) {
    const found = await pool.query(
      `SELECT id FROM products WHERE vendor_id=$1 AND name=$2`, [vendorId, name]);
    if (found.rows.length) return found.rows[0].id;
    const base = slugify(name);
    let slug = base, n = 1;
    for (;;) {
      const clash = await pool.query(`SELECT 1 FROM products WHERE slug=$1`, [slug]);
      if (!clash.rows.length) break;
      slug = `${base}-pad${n === 1 ? '' : n}`;
      n++;
    }
    const ins = await pool.query(
      `INSERT INTO products (vendor_id, name, collection, category_id, status, slug, description_short, description_long)
       VALUES ($1,$2,$3,$4,'active',$5,$6,$7) RETURNING id`,
      [vendorId, name, collection, catIds[catSlug], slug, shortD, longD]);
    return ins.rows[0].id;
  }

  let skuNew = 0, skuSkip = 0, swatches = 0, lifestyles = 0;
  for (const c of COLLECTIONS) {
    const sw = swatchUrl(c);
    const sizes = [...new Set(c.field.map(f => f.size))].join(' · ');
    const finishes = [...new Set(c.field.map(f => f.finish))].join(' · ');
    const longD = `${c.desc} ${c.look}-look porcelain${c.thickness ? `, ${c.thickness} thick` : ''}. ` +
      `Sizes: ${sizes}. Finish: ${finishes}.${c.mosaic ? ` Coordinating ${MOSAIC.label} (${MOSAIC.sheet} sheet).` : ''}` +
      `${c.application ? ` ${c.application} application.` : ''}`;
    const shortD = `${c.look}-look porcelain tile — ${sizes}.`;

    // field product
    const prodName = `${c.collection} Porcelain Tile`;
    const prodId = await makeProduct(prodName, c.collection, 'porcelain-tile', shortD, longD);
    for (let li = 0; li < (c.slug && LIFESTYLE[c.slug] ? LIFESTYLE[c.slug].length : 0); li++) {
      await addProdMedia(prodId, IMG + c.slug + '/' + LIFESTYLE[c.slug][li], 'lifestyle', li);
      lifestyles++;
    }
    if (sw(c.colors[0])) await addProdMedia(prodId, sw(c.colors[0]), 'primary', 0);

    for (const color of c.colors) {
      for (const f of c.field) {
        const code = skuCode(c.collection, color, f.size, f.finish !== 'Matte' ? f.finish : '');
        if (existing.has(code)) { skuSkip++; continue; }
        const [pcs, sqft] = f.pkg || PKG[f.size];
        const finishDisp = c.deepInk ? 'Matte (Deep Ink)' : f.finish;
        const variant = [color, f.size, f.finish !== 'Matte' ? f.finish : ''].filter(Boolean).join(', ');
        const ins = await pool.query(
          `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, status)
           VALUES ($1,$2,$3,$4,'unit','active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
          [prodId, code, `PAD-${code}`, variant]);
        if (!ins.rows.length) { skuSkip++; continue; }
        const skuId = ins.rows[0].id;
        skuNew++;
        await upsertPricing(pool, skuId, { cost: f.cost, retail_price: f.cost * 2, price_basis: 'per_sqft' });
        await pool.query(
          `INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box=EXCLUDED.sqft_per_box, pieces_per_box=EXCLUDED.pieces_per_box`,
          [skuId, sqft, pcs]);
        await setAttr(skuId, 'color', color);
        await setAttr(skuId, 'material', 'Porcelain');
        await setAttr(skuId, 'collection', c.collection);
        await setAttr(skuId, 'size', f.size);
        await setAttr(skuId, 'finish', finishDisp);
        await setAttr(skuId, 'thickness', c.thickness);
        await setAttr(skuId, 'application', c.application);
        await setAttr(skuId, 'country_of_origin', c.madeIn);
        if (sw(color)) { await addSkuMedia(prodId, skuId, sw(color)); swatches++; }
        console.log(`  + ${prodName}: ${variant} (${code}) $${f.cost}/sf`);
      }
    }

    // mosaic product
    if (c.mosaic) {
      const mosName = `${c.collection} Mosaic`;
      const mosLong = `${MOSAIC.label} in the ${c.collection} ${c.look.toLowerCase()}-look porcelain series — ` +
        `${MOSAIC.sheet} mesh-mounted sheet, ${c.mosaic.toLowerCase()} finish. Sold per sheet (11 sheets per box).`;
      const mosId = await makeProduct(mosName, c.collection, 'mosaic-tile',
        `${MOSAIC.label}, ${MOSAIC.sheet} sheet.`, mosLong);
      if (sw(c.colors[0])) await addProdMedia(mosId, sw(c.colors[0]), 'primary', 0);
      for (const color of c.colors) {
        const code = skuCode(c.collection, color, 'HEX-MOSAIC');
        if (existing.has(code)) { skuSkip++; continue; }
        const variant = `${color}, ${MOSAIC.sheet} Hexagon Sheet`;
        const ins = await pool.query(
          `INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, status)
           VALUES ($1,$2,$3,$4,'unit','active') ON CONFLICT (internal_sku) DO NOTHING RETURNING id`,
          [mosId, code, `PAD-${code}`, variant]);
        if (!ins.rows.length) { skuSkip++; continue; }
        const skuId = ins.rows[0].id;
        skuNew++;
        await upsertPricing(pool, skuId, { cost: MOSAIC.cost, retail_price: MOSAIC.cost * 2, price_basis: 'per_unit' });
        await pool.query(
          `INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box) VALUES ($1,$2,$3)
           ON CONFLICT (sku_id) DO UPDATE SET sqft_per_box=EXCLUDED.sqft_per_box, pieces_per_box=EXCLUDED.pieces_per_box`,
          [skuId, MOSAIC.sqft, 1]);
        await setAttr(skuId, 'color', color);
        await setAttr(skuId, 'material', 'Porcelain');
        await setAttr(skuId, 'collection', c.collection);
        await setAttr(skuId, 'size', MOSAIC.sheet);
        await setAttr(skuId, 'finish', c.mosaic);
        if (sw(color)) { await addSkuMedia(mosId, skuId, sw(color)); swatches++; }
        console.log(`  + ${mosName}: ${variant} (${code}) $${MOSAIC.cost}/sheet`);
      }
    }
  }

  console.log(`\nSKUs inserted: ${skuNew}; skipped existing: ${skuSkip}; sku swatches: ${swatches}; lifestyle assets: ${lifestyles}`);
  console.log('Imageless: Pietra 1.0 (2 skus), Pietra 2.0 (4 skus) — no page on paduasurfaces.com.');
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
