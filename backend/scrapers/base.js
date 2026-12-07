import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { dedupeStoredName } from '../lib/productName.js';
import { netCategory } from '../lib/categoryClassifier.js';

export function launchBrowser() {
  const chromePath = process.env.PUPPETEER_EXECUTABLE_PATH
    || (fs.existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
        ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        : undefined);
  // In the container (non-root appuser, unwritable HOME) crashpad cannot create
  // its database and Chromium refuses to start — point HOME at /tmp and disable
  // crash reporting entirely.
  const inContainer = chromePath === '/usr/bin/chromium';
  return puppeteer.launch({
    headless: 'new',
    executablePath: chromePath,
    // Chromium's CDP is single-threaded per process; on the prod box (t3.large,
    // 2 burstable vCPUs shared with api+db) --single-process starved it so hard
    // that protocol calls (Network.enable, addScriptToEvaluateOnNewDocument) blew
    // past the 180s default and crashed every scrape ~8min in. Drop --single-process
    // so Chromium can use its normal multi-process model, and raise protocolTimeout
    // to absorb the remaining CPU-contention spikes. Fine on the fast local Mac too.
    protocolTimeout: 300000,
    env: inContainer
      ? { ...process.env, HOME: '/tmp', XDG_CONFIG_HOME: '/tmp/.config', XDG_CACHE_HOME: '/tmp/.cache' }
      : undefined,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-translate',
      '--no-first-run',
      '--disable-crash-reporter',
      '--disable-crashpad',
    ]
  });
}

export function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Convert a URL-style slug to Title Case.
 * "white-ribbon" → "White Ribbon"
 */
export function deslugify(slug) {
  if (!slug) return '';
  return slug
    // Restore fractions: "1-1-4" → "1\x001/4", "5-8" → "5/8"
    // Mixed numbers first: digit-digit-denominator where denominator is 2,3,4,8,16
    .replace(/(\d)-(\d+)-(\d+)/g, (m, whole, num, den) =>
      [2, 3, 4, 8, 16].includes(Number(den)) ? `${whole}\x00${num}/${den}` : m)
    // Simple fractions: digit-denominator (e.g., "5-8" → "5/8")
    .replace(/(\d)-(\d+)(?=[x×X\s-]|$)/g, (m, num, den) =>
      [2, 3, 4, 8, 16].includes(Number(den)) ? `${num}/${den}` : m)
    .replace(/[-_]+/g, ' ')
    .replace(/\x00/g, '-') // restore mixed-number hyphens (e.g., "1-1/4")
    .replace(/\b\w/g, c => c.toUpperCase())
    .trim();
}

/**
 * Normalize a size string: strip quotes/inch marks, collapse whitespace around "x".
 * "12 x 24" → "12x24", '12" x 24"' → "12x24"
 */
// Equivalent metric→imperial sizes that vendors round differently.
// Maps non-standard sizes to the industry-standard imperial equivalent.
const SIZE_EQUIVALENTS = {
  '12x25': '12x24',   // 30x63cm — most vendors use 12x24
};

export function normalizeSize(raw) {
  if (!raw) return '';
  let s = raw
    .replace(/["″'']/g, '')
    // Collapse whitespace around the dimension separator only BETWEEN digits —
    // a bare /\s*[xX×]\s*/ also matched the trailing x of a shape word and ate
    // the following space ("Hex 20x24" → "Hex20x24", "Hex 2x2 Mesh" → "Hex2x2 Mesh")
    .replace(/(\d)\s*[xX×]\s*(\d)/g, '$1x$2')
    .trim();
  // Remap vendor-specific size roundings to standard sizes
  if (SIZE_EQUIVALENTS[s]) s = SIZE_EQUIVALENTS[s];
  return s;
}

/**
 * Build a variant name from size + optional qualifiers (finish, shape, etc.).
 * Filters out empty values, joins with ", ".
 * ("12x24", "Matte") → "12x24, Matte"
 * ("12x24", "Matte", "Mosaic") → "12x24, Matte, Mosaic"
 */
export function buildVariantName(size, ...qualifiers) {
  const parts = [normalizeSize(size), ...qualifiers].filter(Boolean);
  return parts.join(', ') || null;
}

export function slugify(text) {
  return (text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

// ──────────────────────────────────────────────
// Data validation — shared across all scrapers
// ──────────────────────────────────────────────

const VALID_PRODUCT_STATUSES = ['draft', 'active', 'inactive', 'discontinued'];
const VALID_SKU_STATUSES = ['active', 'draft', 'inactive'];
const VALID_SELL_BY = ['box', 'unit', 'roll', 'sqft'];
const VALID_VARIANT_TYPES = [null, 'accessory', 'floor_tile', 'wall_tile', 'mosaic', 'lvt', 'quarry_tile', 'stone_tile', 'floor_deco'];
const VALID_PRICE_BASIS = ['per_sqft', 'per_unit', 'per_sqyd'];
// Legacy labels some feeds/importers still emit — canonicalize instead of
// storing them (storefront pricing display keys off the canonical values).
const LEGACY_PRICE_BASIS = { sqft: 'per_sqft', unit: 'per_unit', sqyd: 'per_sqyd', each: 'per_unit' };
const VALID_ASSET_TYPES = ['primary', 'alternate', 'lifestyle', 'spec_pdf', 'swatch'];

// ──────────────────────────────────────────────
// Per-sheet selling rule (mosaics / ledger / stacked stone)
// ──────────────────────────────────────────────
// Business rule (confirmed by Kian, see selling-conventions): mosaics, ledger
// panels, and stacked stone are ALWAYS sold per sheet (`sell_by='unit'`,
// `price_basis='per_unit'`), even when the vendor packs them in boxes and quotes
// a per-sqft price. Customers buy single sheets. Vendor EDI/pricelist feeds hand
// us these as SF-priced boxes, so every tile scraper must funnel mosaic/stacked
// -stone SKUs through applySheetSelling() before writing pricing.
export const PER_SHEET_CATEGORY_SLUGS = new Set(['mosaic-tile', 'stacked-stone']);

// Largest per-sqft box coverage we'll assume is a single sheet when the feed
// gives no piece count. Real mosaic sheets top out around 2 sqft (12x24 mesh);
// anything bigger with no piece count is a multi-sheet box of unknown count and
// can't be safely converted to a per-sheet price.
const SINGLE_SHEET_MAX_SQFT = 3;

// Genuine trim/accessory pieces (bullnose, pencil liner, cove base, …) sell per
// piece, never per sheet — so they're excluded from the per-sheet conversion
// even when they land in a mosaic category. We detect them by name because
// variant_type='accessory' is unreliable (e.g. the Emser feed tags whole mosaic
// sheets as accessory when the manufacturer column isn't "EMSER TILE").
export const TRIM_NAME_RE = /bullnose|pencil|liner|listell|cove\s*base|quarter\s*round|quarter-round|chair\s*rail|jolly|v-?cap|\bsbn\b|moulding|molding|stair|\btrim\b|beak|\brail\b/i;
export function isTrimPiece(name) { return TRIM_NAME_RE.test(name || ''); }

/**
 * Derive the square footage of ONE sheet from box packaging.
 *   - pieces_per_box > 1  → box coverage ÷ sheet count
 *   - small box, no count → the box IS one sheet
 *   - large box, no count → null (ambiguous; caller must not convert price)
 */
export function deriveSheetSqft(sqft_per_box, pieces_per_box) {
  const sb = Number(sqft_per_box) || 0;
  const pc = Number(pieces_per_box) || 0;
  if (pc > 1 && sb > 0) return sb / pc;
  if (sb > 0 && sb <= SINGLE_SHEET_MAX_SQFT) return sb;
  return null;
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Enforce the per-sheet rule for a mosaic/stacked-stone SKU. Given the resolved
 * category slug plus the vendor's per-sqft pricing + box packaging, returns the
 * sell_by / price_basis and per-sheet-converted cost/retail/sale prices.
 *
 * Pass `name` (product + variant) so genuine trim pieces are excluded.
 *
 * Returns `{ ...unchanged, converted:false }` when the rule doesn't apply (not a
 * per-sheet category, a trim piece, or already sold per unit) and
 * `{ ...unchanged, converted:false, ambiguous:true }` when the sheet coverage
 * can't be derived (so the caller leaves it as a box rather than mis-pricing).
 *
 * Also returns `coveringFloor` — true for mosaic/stacked-stone sheets sold per
 * unit. Pass it into upsertPricing's opts so the $1.50-over-cost retail floor is
 * enforced on these coverings (per_unit alone can't tell a mosaic sheet from an
 * accessory/hardware/trim piece, which are excluded). See [[covering-margin-floor]].
 */
export function applySheetSelling({
  categorySlug, sellBy, name,
  sqft_per_box, pieces_per_box, cost, retail_price, sale_price,
}) {
  const passthrough = (extra = {}) => ({
    sellBy, priceBasis: sellBy === 'box' ? 'per_sqft' : 'per_unit',
    cost, retail_price, sale_price, converted: false, coveringFloor: false, ...extra,
  });

  // A product is sold per sheet when it's in a per-sheet category (mosaic-tile /
  // stacked-stone) OR its name says "mosaic" — some feeds file mosaics under a
  // field-tile category (Daltile/THD put Marazzi & Hexagon mosaics in
  // porcelain-tile), so the category alone under-catches. The literal word
  // "mosaic" is used deliberately (not shape words like "herringbone") to avoid
  // matching large-format field tile. Substring match so foreign spellings
  // ("Mosaico", "Mosaici") and plurals are caught, mirroring the migration.
  const isSheetProduct = PER_SHEET_CATEGORY_SLUGS.has(categorySlug) || /mosaic/i.test(name || '');
  if (!isSheetProduct) return passthrough();
  if (isTrimPiece(name)) return passthrough();
  // Already per-unit (or roll) — nothing to convert, just normalize the basis.
  // coveringFloor:true so upsertPricing enforces the $1.50/sheet retail floor
  // on this mosaic/stacked-stone sheet (per_unit alone is ambiguous — it also
  // holds trim/hardware/accessories, which must NOT be floored). See [[covering-margin-floor]].
  if (sellBy && sellBy !== 'box') {
    return { sellBy, priceBasis: 'per_unit', cost, retail_price, sale_price, converted: false, coveringFloor: true };
  }

  const sheetSqft = deriveSheetSqft(sqft_per_box, pieces_per_box);
  if (!sheetSqft) return passthrough({ ambiguous: true });

  return {
    sellBy: 'unit',
    priceBasis: 'per_unit',
    cost: cost != null ? round2(cost * sheetSqft) : cost,
    retail_price: retail_price != null ? round2(retail_price * sheetSqft) : retail_price,
    sale_price: sale_price != null ? round2(sale_price * sheetSqft) : sale_price,
    converted: true,
    coveringFloor: true,
    sheetSqft,
  };
}

/**
 * Slab selling conversion — the per-slab twin of applySheetSelling.
 *
 * Slabs/gauged panels are priced per-slab (unit/per_unit), but several feeds
 * (Emser 832 Expanse/Slim panels, Roca 63x126) quote a per-sqft rate on a
 * single-piece "box". A single piece >= 25 sqft coming through as box+per_sqft
 * is a slab hiding as tile (mirrors the suspected-slab quality rule): convert
 * the rate to a per-slab price (rate x piece area) so the storefront rings up
 * the panel price, not the rate as if it were the panel price. Multi-piece
 * cartons and normal tile pass through untouched. Call AFTER applySheetSelling
 * with its resulting plan.
 */
export function applySlabSelling({ sellBy, priceBasis, sqft_per_box, pieces_per_box, cost, retail_price, sale_price, name }) {
  const passthrough = { sellBy, priceBasis, cost, retail_price, sale_price, converted: false };
  const area = parseFloat(sqft_per_box);
  const pieces = parseFloat(pieces_per_box) || 1;
  if (sellBy !== 'box' || priceBasis !== 'per_sqft') return passthrough;
  if (!(area >= 25) || pieces > 1) return passthrough;
  // Missing-piece-count trap: a 26-sqft carton of 17x17 field tiles (pieces
  // unknown -> 1) is NOT a slab. If the name states a size whose piece area
  // falls well short of the box area, the "single piece" is really a carton.
  const m = /(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)/.exec(name || '');
  if (m) {
    const pieceArea = (parseFloat(m[1]) * parseFloat(m[2])) / 144;
    if (pieceArea > 0 && pieceArea < area * 0.8) return passthrough;
  }
  return {
    sellBy: 'unit',
    priceBasis: 'per_unit',
    cost: cost != null ? round2(cost * area) : cost,
    retail_price: retail_price != null ? round2(retail_price * area) : retail_price,
    sale_price: sale_price != null ? round2(sale_price * area) : sale_price,
    converted: true,
    slabSqft: area,
  };
}

/**
 * Validate product data before upsert. Returns { valid, warnings, cleaned }.
 * `cleaned` contains sanitized values; `warnings` lists issues that were auto-fixed.
 * Throws on critical errors (missing required fields).
 */
export function validateProduct({ vendor_id, name, collection, category_id, brand_id, description_short, description_long }) {
  const warnings = [];

  if (!vendor_id) throw new Error('validateProduct: vendor_id is required');
  if (!name || !name.trim()) throw new Error('validateProduct: name is required');

  let cleanName = name.trim();
  // Collapse excessive whitespace
  cleanName = cleanName.replace(/\s{2,}/g, ' ');
  if (cleanName !== name) warnings.push(`Product name whitespace normalized: "${name}" → "${cleanName}"`);

  // Detect suspiciously long names (likely parse errors)
  if (cleanName.length > 300) {
    warnings.push(`Product name unusually long (${cleanName.length} chars), truncating`);
    cleanName = cleanName.slice(0, 300);
  }

  let cleanCollection = (collection || '').trim().replace(/\s{2,}/g, ' ');

  return {
    valid: true,
    warnings,
    cleaned: { vendor_id, name: cleanName, collection: cleanCollection, category_id: category_id || null, brand_id: brand_id || null, description_short: description_short || null, description_long: description_long || null }
  };
}

/**
 * Validate SKU data before upsert. Returns { valid, warnings, cleaned }.
 */
export function validateSku({ product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type }) {
  const warnings = [];

  if (!product_id) throw new Error('validateSku: product_id is required');
  if (!internal_sku || !internal_sku.trim()) throw new Error('validateSku: internal_sku is required');

  let cleanVendorSku = (vendor_sku || '').trim();
  let cleanInternalSku = internal_sku.trim();
  let cleanVariantName = variant_name ? variant_name.trim().replace(/\s{2,}/g, ' ') : null;

  // Validate variant_type enum
  let cleanVariantType = variant_type || null;
  if (cleanVariantType && !VALID_VARIANT_TYPES.includes(cleanVariantType)) {
    warnings.push(`Invalid variant_type "${cleanVariantType}", setting to null`);
    cleanVariantType = null;
  }

  // Validate sell_by enum. The omitted-value default is per-piece 'unit' for
  // accessories (trim/bullnose/deco), 'box' for everything else — the blanket
  // 'box' default paired with upsertPricing's per_sqft default is what minted
  // the box+per_sqft accessory class that overcosts vendor POs 11×
  // (see fix-accessory-price-basis-2026-09.mjs). Explicit values always win.
  const defaultSellBy = cleanVariantType === 'accessory' ? 'unit' : 'box';
  let cleanSellBy = sell_by || defaultSellBy;
  if (!VALID_SELL_BY.includes(cleanSellBy)) {
    warnings.push(`Invalid sell_by "${cleanSellBy}", defaulting to "${defaultSellBy}"`);
    cleanSellBy = defaultSellBy;
  }

  return {
    valid: true,
    warnings,
    cleaned: { product_id, vendor_sku: cleanVendorSku, internal_sku: cleanInternalSku, variant_name: cleanVariantName, sell_by: cleanSellBy, variant_type: cleanVariantType }
  };
}

/**
 * Validate pricing data before upsert. Returns { valid, warnings, cleaned }.
 */
export function validatePricing({ cost, retail_price, price_basis, cut_price, roll_price, cut_cost, roll_cost, roll_min_sqft, map_price }) {
  const warnings = [];

  const parsedCost = cost != null ? parseFloat(cost) : null;
  const parsedRetail = retail_price != null ? parseFloat(retail_price) : null;

  // Price sanity checks
  if (parsedCost != null) {
    if (isNaN(parsedCost) || parsedCost < 0) {
      warnings.push(`Invalid cost "${cost}", setting to null`);
    } else if (parsedCost > 500) {
      warnings.push(`Unusually high cost: $${parsedCost}/unit — verify this is correct`);
    }
  }

  if (parsedRetail != null) {
    if (isNaN(parsedRetail) || parsedRetail < 0) {
      warnings.push(`Invalid retail_price "${retail_price}", setting to null`);
    } else if (parsedRetail > 1000) {
      warnings.push(`Unusually high retail price: $${parsedRetail}/unit — verify this is correct`);
    }
  }

  // Negative margin check
  if (parsedCost > 0 && parsedRetail > 0 && parsedCost > parsedRetail) {
    warnings.push(`Negative margin: cost $${parsedCost} > retail $${parsedRetail}`);
  }

  // Validate price_basis enum (canonicalize legacy labels silently). An OMITTED
  // basis stays null: upsertPricing treats it as per_sqft for its floor logic but
  // will NOT overwrite an existing row's basis with it (manual basis fixes — e.g.
  // per-piece accessories retagged per_unit — must survive rescrapes).
  let cleanPriceBasis = price_basis || null;
  if (cleanPriceBasis != null) {
    cleanPriceBasis = LEGACY_PRICE_BASIS[cleanPriceBasis] || cleanPriceBasis;
    if (!VALID_PRICE_BASIS.includes(cleanPriceBasis)) {
      warnings.push(`Invalid price_basis "${cleanPriceBasis}", defaulting to "per_sqft"`);
      cleanPriceBasis = 'per_sqft';
    }
  }

  return {
    valid: true,
    warnings,
    cleaned: {
      cost: (parsedCost != null && !isNaN(parsedCost) && parsedCost >= 0) ? parsedCost : null,
      retail_price: (parsedRetail != null && !isNaN(parsedRetail) && parsedRetail >= 0) ? parsedRetail : null,
      price_basis: cleanPriceBasis,
      cut_price: cut_price || null,
      roll_price: roll_price || null,
      cut_cost: cut_cost || null,
      roll_cost: roll_cost || null,
      roll_min_sqft: roll_min_sqft || null,
      map_price: map_price || null
    }
  };
}

/**
 * Validate packaging data. Returns { valid, warnings, cleaned }.
 */
export function validatePackaging({ sqft_per_box, pieces_per_box, weight_per_box_lbs, boxes_per_pallet, sqft_per_pallet, weight_per_pallet_lbs, roll_width_ft, roll_length_ft, freight_class }) {
  const warnings = [];

  const parsed = {
    sqft_per_box: sqft_per_box ? parseFloat(sqft_per_box) : null,
    pieces_per_box: pieces_per_box ? parseInt(pieces_per_box) : null,
    weight_per_box_lbs: weight_per_box_lbs ? parseFloat(weight_per_box_lbs) : null,
    boxes_per_pallet: boxes_per_pallet ? parseInt(boxes_per_pallet) : null,
    sqft_per_pallet: sqft_per_pallet ? parseFloat(sqft_per_pallet) : null,
    weight_per_pallet_lbs: weight_per_pallet_lbs ? parseFloat(weight_per_pallet_lbs) : null,
    roll_width_ft: roll_width_ft ? parseFloat(roll_width_ft) : null,
    roll_length_ft: roll_length_ft ? parseFloat(roll_length_ft) : null,
    freight_class: freight_class || null
  };

  // Sanity: sqft_per_box should be reasonable (0.1 to 200)
  if (parsed.sqft_per_box != null && (parsed.sqft_per_box <= 0 || parsed.sqft_per_box > 200)) {
    warnings.push(`Rejected sqft_per_box: ${parsed.sqft_per_box} (outside 0.1–200 range)`);
    parsed.sqft_per_box = null;
  }

  // Sanity: weight_per_box should be reasonable (0.1 to 200 lbs)
  if (parsed.weight_per_box_lbs != null && (parsed.weight_per_box_lbs <= 0 || parsed.weight_per_box_lbs > 200)) {
    warnings.push(`Suspicious weight_per_box: ${parsed.weight_per_box_lbs} lbs`);
  }

  return { valid: true, warnings, cleaned: parsed };
}

/**
 * Log validation warnings to scrape job if job context available.
 * Call after validate*() to persist warnings for review.
 */
export async function logValidationWarnings(pool, jobId, skuRef, warnings) {
  if (!warnings.length || !jobId) return;
  const prefix = skuRef ? `[${skuRef}] ` : '';
  for (const w of warnings) {
    await appendLog(pool, jobId, `⚠ VALIDATION: ${prefix}${w}`);
  }
}

/**
 * Upsert product by (vendor_id, collection, name). Returns product id.
 * Automatically validates and sanitizes input before upserting.
 */
export async function upsertProduct(pool, rawData, opts = {}) {
  // Validate and sanitize
  const { warnings, cleaned } = validateProduct(rawData);
  if (warnings.length && opts.jobId) {
    logValidationWarnings(pool, opts.jobId, cleaned.name, warnings).catch(() => {});
  }

  const { vendor_id, collection, category_id, brand_id, description_short, description_long } = cleaned;
  // Collapse redundant collection/token echoes baked into the incoming name so
  // re-imports don't re-introduce "B&W Marble B&W Breach" / "... Matte Matte"
  // style dupes. Shared with the storefront title builder and the one-time
  // dedupe-product-names backfill. See lib/productName.js dedupeStoredName.
  const name = dedupeStoredName(collection || '', cleaned.name) || cleaned.name;
  // Collection-prefixed slug, collapsing leading words the name shares with the
  // collection so a series word never repeats: "Icon Mosaics" + "Icon Silver
  // Hex" → icon-mosaics-silver-hex, not icon-mosaics-icon-silver-hex.
  let slugBase = name;
  if (collection && !name.toLowerCase().startsWith(collection.toLowerCase())) {
    const colToks = collection.toLowerCase().split(/\s+/);
    const nameToks = name.split(/\s+/);
    let k = 0;
    while (k < nameToks.length && k < colToks.length
           && nameToks[k].toLowerCase() === colToks[k]) k++;
    const rest = nameToks.slice(k).join(' ');
    slugBase = rest ? (collection + ' ' + rest) : collection;
  }
  const slug = slugify(slugBase) || null;
  let result;
  try {
    result = await pool.query(`
      INSERT INTO products (vendor_id, name, collection, category_id, brand_id, status, description_short, description_long, slug)
      VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, $8)
      ON CONFLICT ON CONSTRAINT products_vendor_collection_name_unique DO UPDATE SET
        category_id = CASE WHEN products.category_source = 'manual' THEN products.category_id
                           ELSE COALESCE(EXCLUDED.category_id, products.category_id) END,
        brand_id = COALESCE(EXCLUDED.brand_id, products.brand_id),
        description_short = COALESCE(EXCLUDED.description_short, products.description_short),
        description_long = COALESCE(EXCLUDED.description_long, products.description_long),
        slug = COALESCE(products.slug, EXCLUDED.slug),
        updated_at = CURRENT_TIMESTAMP
      RETURNING id, (xmax = 0) AS is_new, category_id, category_source
    `, [vendor_id, name, collection || '', category_id || null, brand_id || null, description_short || null, description_long || null, slug]);
  } catch (err) {
    // Slug collision — retry without slug (will be assigned by backfill script)
    if (err.code === '23505' && err.constraint === 'products_slug_unique') {
      result = await pool.query(`
        INSERT INTO products (vendor_id, name, collection, category_id, brand_id, status, description_short, description_long)
        VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7)
        ON CONFLICT ON CONSTRAINT products_vendor_collection_name_unique DO UPDATE SET
          category_id = CASE WHEN products.category_source = 'manual' THEN products.category_id
                             ELSE COALESCE(EXCLUDED.category_id, products.category_id) END,
          brand_id = COALESCE(EXCLUDED.brand_id, products.brand_id),
          description_short = COALESCE(EXCLUDED.description_short, products.description_short),
          description_long = COALESCE(EXCLUDED.description_long, products.description_long),
          updated_at = CURRENT_TIMESTAMP
        RETURNING id, (xmax = 0) AS is_new, category_id, category_source
      `, [vendor_id, name, collection || '', category_id || null, brand_id || null, description_short || null, description_long || null]);
    } else {
      throw err;
    }
  }
  // Categorization safety net — the single guarantee that NO product, from any
  // scraper present or future, ships on a NULL or parent (non-leaf) category.
  // The scraper's own category logic runs first (COALESCE above); this only
  // fires when the *stored* result is still NULL or a parent, and never
  // overrides a leaf the scraper already chose. Best-guess landings are flagged
  // category_needs_review=true for the nightly quality diff. See
  // lib/categoryClassifier.js. Never let a net failure break the import.
  const productId = result.rows[0].id;
  try {
    const net = await netCategory(pool, { name, collection, categoryId: result.rows[0].category_id });
    if (net.changed && result.rows[0].category_source !== 'manual') {
      await pool.query(
        `UPDATE products SET category_id = $1, category_needs_review = $2,
                category_source = 'classifier', updated_at = CURRENT_TIMESTAMP
         WHERE id = $3 AND (category_id IS NULL OR category_id = $4)
           AND category_source <> 'manual'`,
        [net.categoryId, net.needsReview, productId, result.rows[0].category_id]
      );
      result.rows[0].category_id = net.categoryId;
    }
  } catch (e) {
    if (opts.jobId) logValidationWarnings(pool, opts.jobId, name, [`category net: ${e.message}`]).catch(() => {});
  }

  // Refresh search vector for this product
  pool.query('SELECT refresh_search_vectors($1)', [productId]).catch(() => {});
  return result.rows[0];
}

/**
 * Resolve a brand_id from a brand code or name.
 * Uses an in-memory cache to avoid repeated DB lookups.
 * Returns UUID or null if not found.
 */
const _brandCache = new Map();
export async function resolveBrandId(pool, codeOrName) {
  if (!codeOrName) return null;
  const key = codeOrName.trim().toUpperCase();
  if (_brandCache.has(key)) return _brandCache.get(key);
  const result = await pool.query(
    `SELECT id FROM brands WHERE UPPER(code) = $1 OR UPPER(name) = $1 LIMIT 1`,
    [key]
  );
  const id = result.rows.length ? result.rows[0].id : null;
  _brandCache.set(key, id);
  return id;
}

/**
 * Upsert SKU by internal_sku. Returns sku id.
 * Automatically validates and sanitizes input before upserting.
 */
export async function upsertSku(pool, rawData, opts = {}) {
  const { warnings, cleaned } = validateSku(rawData);
  if (warnings.length && opts.jobId) {
    logValidationWarnings(pool, opts.jobId, cleaned.internal_sku, warnings).catch(() => {});
  }

  const { product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type } = cleaned;
  // sell_by is AUTHORITATIVE by default (incoming value wins on update). Pass
  // opts.sellByAuthoritative=false when the incoming sell_by is only a weak
  // category heuristic (e.g. Arizona's resolveSellBy fallback when a SKU doesn't
  // match the price list): then a rescrape must NOT clobber an existing curated
  // sell_by (a mesh sheet hand-set to unit/per_unit would otherwise revert to
  // the category default 'box' every run). New rows still seed the heuristic.
  const sellByAuthoritative = opts.sellByAuthoritative !== false;
  const result = await pool.query(`
    INSERT INTO skus (product_id, vendor_sku, internal_sku, variant_name, sell_by, variant_type)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (internal_sku) DO UPDATE SET
      product_id = EXCLUDED.product_id,
      vendor_sku = COALESCE(EXCLUDED.vendor_sku, skus.vendor_sku),
      -- Preserve an ENRICHED variant name (existing = incoming + appended
      -- distinguishing attrs, e.g. "Almond" -> "Almond, Matte, 5x5" from the
      -- 2026-08 conformance backfill) instead of letting a rescrape revert it.
      -- A genuine vendor rename (different base) still wins.
      variant_name = CASE
        WHEN EXCLUDED.variant_name IS NOT NULL
         AND skus.variant_name ILIKE EXCLUDED.variant_name || ',%'
        THEN skus.variant_name
        ELSE COALESCE(EXCLUDED.variant_name, skus.variant_name)
      END,
      sell_by = CASE WHEN $7 THEN COALESCE(EXCLUDED.sell_by, skus.sell_by)
                     ELSE skus.sell_by END,
      variant_type = EXCLUDED.variant_type,
      updated_at = CURRENT_TIMESTAMP
    RETURNING id, (xmax = 0) AS is_new
  `, [product_id, vendor_sku, internal_sku, variant_name || null,
    // sell_by arrives pre-defaulted by validateSku: per-piece 'unit' for
    // accessories, 'box' otherwise (see the comment there).
    sell_by, variant_type || null, sellByAuthoritative]);

  const row = result.rows[0];
  // When a SKU moves to a new product, clean up orphaned media_assets from the old product
  if (!row.is_new) {
    await pool.query(`
      DELETE FROM media_assets
      WHERE sku_id = $1 AND product_id != $2
    `, [row.id, product_id]);
  }

  return row;
}

/**
 * Normalize an attribute value based on its slug.
 * - size: strip quotes/inch marks, collapse whitespace around x → "12x24"
 * - color: title-case ALL CAPS values
 * - Other: trim whitespace
 */
export function normalizeAttributeValue(slug, value) {
  if (!value || !value.trim()) return null;
  let v = value.trim().replace(/\s{2,}/g, ' ');

  // Vendor-feed placeholders are noise, not values — they leak into composed
  // titles ("Extero Silver N/a 16x24") and filter facets. Store nothing.
  if (/^(n\/?\s?a|n\.a\.|none|null|-{1,2}|tbd|unknown)$/i.test(v)) return null;

  if (slug === 'size') {
    // Reject packaging quantities masquerading as sizes ("12 EA/CTN", "2 EA/CT")
    if (/\b(EA|CTN?|PCS?|BOX|PLT|GAL|OZ)\b/i.test(v)) return null;
    // Strip unit suffixes: "7.48 in" → "7.48", "12 inch" → "12", "300 mm" → "300"
    v = v.replace(/\s*(in|inch|inches|mm|cm)\s*$/i, '').trim();
    // Normalize sizes: "12" x 24"" → "12x24", "12 x 24" → "12x24"
    v = v.replace(/["″'']/g, '').replace(/\s*[xX×]\s*/g, 'x').trim();
    // Normalize common actual→nominal widths (e.g., 7.48" actual = 7.5" marketing)
    v = v.replace(/^7\.48$/, '7.5');
  } else if (slug === 'color') {
    // Title-case ALL CAPS colors: "AUTUMN GREY" → "Autumn Grey"
    if (v === v.toUpperCase() && v.length > 2 && /[A-Z]/.test(v)) {
      v = v.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
    }
  }

  return v;
}

/**
 * Upsert sku_attribute by (sku_id, attribute slug).
 * Looks up attribute_id from slug, then inserts or updates.
 * Automatically normalizes values based on attribute type.
 */
export async function upsertSkuAttribute(pool, sku_id, attributeSlug, value) {
  const normalized = normalizeAttributeValue(attributeSlug, value);
  if (!normalized) return;
  const attr = await pool.query('SELECT id FROM attributes WHERE slug = $1', [attributeSlug]);
  if (!attr.rows.length) return;
  const attribute_id = attr.rows[0].id;
  await pool.query(`
    INSERT INTO sku_attributes (sku_id, attribute_id, value)
    VALUES ($1, $2, $3)
    ON CONFLICT (sku_id, attribute_id) DO UPDATE SET value = EXCLUDED.value
  `, [sku_id, attribute_id, normalized]);
}

/**
 * Append a log line to a scrape job and optionally update counters.
 */
export async function appendLog(pool, jobId, message, counters) {
  const timestamp = new Date().toISOString().slice(11, 19);
  const line = `[${timestamp}] ${message}\n`;
  let query = `UPDATE scrape_jobs SET log = log || $2`;
  const params = [jobId, line];
  let paramIdx = 3;

  if (counters) {
    if (counters.products_found != null) {
      query += `, products_found = $${paramIdx}`;
      params.push(counters.products_found);
      paramIdx++;
    }
    if (counters.products_created != null) {
      query += `, products_created = $${paramIdx}`;
      params.push(counters.products_created);
      paramIdx++;
    }
    if (counters.products_updated != null) {
      query += `, products_updated = $${paramIdx}`;
      params.push(counters.products_updated);
      paramIdx++;
    }
    if (counters.skus_created != null) {
      query += `, skus_created = $${paramIdx}`;
      params.push(counters.skus_created);
      paramIdx++;
    }
  }

  query += ` WHERE id = $1`;
  await pool.query(query, params);
}

/**
 * Upsert packaging by sku_id (PK). Returns nothing.
 * Automatically validates and sanitizes input before upserting.
 */
export async function upsertPackaging(pool, sku_id, rawData, opts = {}) {
  const { warnings, cleaned } = validatePackaging(rawData);
  if (warnings.length && opts.jobId) {
    logValidationWarnings(pool, opts.jobId, sku_id, warnings).catch(() => {});
  }

  const { sqft_per_box, pieces_per_box, weight_per_box_lbs, boxes_per_pallet, sqft_per_pallet, weight_per_pallet_lbs, roll_width_ft, roll_length_ft, freight_class } = cleaned;
  await pool.query(`
    INSERT INTO packaging (sku_id, sqft_per_box, pieces_per_box, weight_per_box_lbs, boxes_per_pallet, sqft_per_pallet, weight_per_pallet_lbs, roll_width_ft, roll_length_ft, freight_class)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (sku_id) DO UPDATE SET
      sqft_per_box = COALESCE(EXCLUDED.sqft_per_box, packaging.sqft_per_box),
      pieces_per_box = COALESCE(EXCLUDED.pieces_per_box, packaging.pieces_per_box),
      weight_per_box_lbs = COALESCE(EXCLUDED.weight_per_box_lbs, packaging.weight_per_box_lbs),
      boxes_per_pallet = COALESCE(EXCLUDED.boxes_per_pallet, packaging.boxes_per_pallet),
      sqft_per_pallet = COALESCE(EXCLUDED.sqft_per_pallet, packaging.sqft_per_pallet),
      weight_per_pallet_lbs = COALESCE(EXCLUDED.weight_per_pallet_lbs, packaging.weight_per_pallet_lbs),
      roll_width_ft = COALESCE(EXCLUDED.roll_width_ft, packaging.roll_width_ft),
      roll_length_ft = COALESCE(EXCLUDED.roll_length_ft, packaging.roll_length_ft),
      freight_class = COALESCE(EXCLUDED.freight_class, packaging.freight_class)
  `, [sku_id, sqft_per_box || null, pieces_per_box || null, weight_per_box_lbs || null, boxes_per_pallet || null, sqft_per_pallet || null, weight_per_pallet_lbs || null, roll_width_ft || null, roll_length_ft || null, freight_class || null]);
}

/**
 * Upsert pricing by sku_id (PK). Returns nothing.
 * Automatically validates and sanitizes input before upserting.
 */
export async function upsertPricing(pool, sku_id, rawData, opts = {}) {
  const { warnings, cleaned } = validatePricing(rawData);
  if (warnings.length && opts.jobId) {
    logValidationWarnings(pool, opts.jobId, sku_id, warnings).catch(() => {});
  }

  const { cost, retail_price, price_basis: explicitBasis, cut_price, roll_price, cut_cost, roll_cost, roll_min_sqft, map_price } = cleaned;

  // SKU context, resolved once: category slug drives the tile/mosaic margin
  // floors below; variant_type drives the accessory basis default.
  let catSlug = null, skuVariantType = null;
  try {
    const cr = await pool.query(
      `SELECT c.slug, s.variant_type
         FROM skus s JOIN products p ON s.product_id = p.id
         LEFT JOIN categories c ON p.category_id = c.id
        WHERE s.id = $1`, [sku_id]);
    if (cr.rows.length) { catSlug = cr.rows[0].slug; skuVariantType = cr.rows[0].variant_type; }
  } catch { /* no sku context → category margin / accessory default simply don't apply */ }

  // Effective basis for the floor/keystone logic below: an omitted basis behaves
  // as the default for the SKU's kind. Accessories are per-piece goods, so a NEW
  // accessory row defaults to per_unit — the legacy blanket per_sqft default is
  // what minted the box+per_sqft accessory class whose piece cost the PO math
  // multiplies by the box area (11× overcost, see
  // fix-accessory-price-basis-2026-09.mjs). Only explicitBasis is ever WRITTEN
  // on update; the default applies to the INSERT alone.
  const defaultBasis = skuVariantType === 'accessory' ? 'per_unit' : 'per_sqft';
  const price_basis = explicitBasis || defaultBasis;

  // Keystone reprice guard (2026-07, retuned 2026-09-22 to 1.70x): the store's
  // standard markup is retail = 1.70x cost. Scrapers/imports still hand us retail =
  // ~2x cost (the legacy keystone), which would revert the reprice on every rescrape.
  // Rewrite any incoming retail that sits at ~2x its cost to 1.70x cost (nickel-round).
  // Feeds priced at another ratio (MSRP, MAP, 2.5x, etc.) pass through untouched.
  // Mirrors database/migrations/2026-09-22-reprice-1.65x-to-1.70x.sql (band 1.95–2.05).
  // Callers that already emit store-standard retail (e.g. EF, which applies its
  // own 1.70×/floor markup) pass opts.skipKeystoneReprice so an intentional
  // floored price at a ~2× ratio isn't second-guessed back down to 1.70×.
  const applyKeystone = (c, r) => {
    if (opts.skipKeystoneReprice) return r;
    const cn = c != null ? Number(c) : null;
    const rn = r != null ? Number(r) : null;
    if (cn && rn && cn > 0 && rn / cn >= 1.95 && rn / cn <= 2.05) {
      return Math.round(cn * 1.70 / 0.05) * 0.05;
    }
    return r;
  };
  // Retail pricing rules, applied to retail_price after keystone (owner, 2026-08-16):
  //   1. Covering margin floor — retail must clear at least $1.50 over cost on
  //      covering products. Scope: sold BY AREA (price_basis per_sqft/sqft —
  //      flooring, wall & field tile) always, plus per-sheet mosaics/stacked stone
  //      (per_unit) which callers flag via opts.coveringFloor. per_unit alone is
  //      ambiguous (also accessories/hardware/trim, NOT floored). Carpet (per_sqyd)
  //      floored separately by carpetFloor below. See [[covering-margin-floor]].
  //   2. Charm pricing — EVERY retail price ends in a 9: round DOWN to the nearest
  //      value whose last cent is 9 (…X.09/X.19/…/X.99, 10¢ apart). Never rounds up
  //      (the covering/margin floor below is the only thing that can lift it back).
  //      Applies to retail_price only, not carpet cut/roll or cost.
  //      See [[nine-ending-prices]].
  // The floor wins over "nearest": if the nearest 9-ending sits under cost+$1.50 on
  // a covering product, bump to the next 9-ending up. Only ever touches rows with a
  // real retail (never invents a price on a $0/unpriced row). Hard rules — run
  // regardless of skipKeystoneReprice.
  const RETAIL_MIN_MARGIN = 1.50;
  const isAreaCovering = price_basis === 'per_sqft' || price_basis === 'sqft';

  // Category-scoped minimum gross margin (owner, 2026-09-22; baseline raised $0.99 →
  // $1.50 on 2026-11-08): the standard covering margin is now $1.50, and a mosaic
  // sheet must clear at least $4.50. Tile now matches the standard $1.50; only the
  // mosaic sheet goes higher. Category is the authoritative signal, resolved once from
  // the sku's product, so it also catches a mosaic whose scraper never set
  // opts.coveringFloor and applies the margin floor to it. Charm pricing still
  // applies, so the retail lands on the next 9-ending at/above cost+margin. Like the
  // baseline floor, it needs a real cost — a $0/unknown-cost row can't have a margin
  // computed, so it's left alone. See [[category-margin-floors]].
  const TILE_MIN_MARGIN = 1.50;
  const MOSAIC_MIN_MARGIN = 4.50;
  const TILE_FLOOR_SLUGS = new Set(['tile', 'backsplash-tile', 'ceramic-tile',
    'commercial-tile', 'fluted-tile', 'large-format-tile', 'pavers', 'pool-coping',
    'pool-tile', 'porcelain-tile', 'talavera-tile', 'terrazzo-tile',
    'wood-look-tile']);
  const isMosaicCat = catSlug === 'mosaic-tile';
  const isTileCat = TILE_FLOOR_SLUGS.has(catSlug);
  // The $4.50 margin is a per-SHEET minimum (per_unit). A mosaic sold by area, and
  // all other tile, take the $1.50 tile margin instead; everything else also $1.50.
  const isPerSheetMosaic = isMosaicCat && price_basis === 'per_unit';
  const minMargin = isPerSheetMosaic ? MOSAIC_MIN_MARGIN
    : (isTileCat || isMosaicCat) ? TILE_MIN_MARGIN : RETAIL_MIN_MARGIN;

  // Tile/mosaic are covering by category even when basis/flag wouldn't say so.
  const applyCoveringFloor = isAreaCovering || (price_basis === 'per_unit' && opts.coveringFloor === true) || isMosaicCat || isTileCat;
  // Effective floor for retail = cost + the category minimum margin (only when we
  // have a real cost; no cost → no computable margin → no floor).
  const floorMinFor = () => {
    const cn = applyCoveringFloor ? (Number(cost != null ? cost : 0) || 0) : 0;
    return cn > 0 ? cn + minMargin : 0;
  };
  // Largest value ending in 9 (…X.09/X.19/…/X.99) that is ≤ v — round DOWN only,
  // never up. Integer cents avoid float drift; floored at $0.09 (min 9-ending).
  const nearestNine = (v) => {
    const cents = Math.round(Number(v) * 100);
    const k = Math.floor((cents - 9) / 10);
    return Math.max(9, k * 10 + 9) / 100;
  };
  const priceRetail = (price) => {
    if (price == null) return price;
    const rn = Number(price);
    if (!(rn > 0)) return price; // never invent a price on $0/unpriced
    const floorMin = floorMinFor();
    let nine = nearestNine(Math.max(rn, floorMin));
    if (floorMin > 0 && nine < floorMin - 1e-9) nine = Math.round((nine + 0.10) * 100) / 100;
    return nine;
  };
  const retailAdj = priceRetail(applyKeystone(cost, retail_price));

  // The covering floor also guards retail_locked (Home-Depot-matched) prices:
  // they're preserved as-is EXCEPT they may never sit under the effective floor
  // (cost+$1.50 and/or the tile/mosaic absolute floor; owner 2026-08-16, 2026-09-22).
  // coveringFloorValue = smallest 9-ending ≥ that floor; the UPDATE GREATEST()s it
  // against the locked price so a cost increase (or a below-floor tile/mosaic) lifts
  // the price to floor. Only ever RAISES — never lowers a locked price and never
  // overwrites it with the vendor's retail. Null when there is no applicable floor
  // (locked price then fully preserved). See [[covering-margin-floor]].
  const coveringFloorValue = floorMinFor() > 0 ? priceRetail(floorMinFor()) : null;

  // Carpet margin floor: carpet retail (cut_price / roll_price, per sq yd) must
  // clear at least $1 profit per sq ft — i.e. cost/sqyd + $9 (9 sqft per sqyd).
  // Applies to per-sqyd (carpet) pricing only; each price floored against its own
  // cost (cut_cost/roll_cost, falling back to cost). Nickel-rounded UP so it never
  // dips back under the floor. A hard business rule — runs regardless of keystone.
  const isCarpetPricing = price_basis === 'per_sqyd' || cut_price != null || roll_price != null;
  const CARPET_MIN_MARGIN_SQYD = 9; // $1/sqft × 9 sqft
  const carpetFloor = (price, c) => {
    if (!isCarpetPricing || price == null) return price;
    const pn = Number(price);
    const cn = Number(c != null ? c : (cost != null ? cost : 0)) || 0;
    // Only floor a carpet that has both a real price and a real cost — never
    // invent a price on a $0 (unpriced) or unknown-cost row.
    if (pn <= 0 || cn <= 0) return price;
    const min = cn + CARPET_MIN_MARGIN_SQYD;
    return pn < min ? Math.round(Math.ceil(min / 0.05) * 0.05 * 100) / 100 : pn;
  };
  const cutAdj = carpetFloor(applyKeystone(cut_cost, cut_price), cut_cost);
  const rollAdj = carpetFloor(applyKeystone(roll_cost, roll_price), roll_cost);

  // INSERT uses COALESCE($N, 0) for NOT NULL columns so partial upserts
  // (e.g. cost-only) don't violate constraints on new rows.
  // UPDATE uses COALESCE($N, pricing.col) so NULL params preserve existing values.
  await pool.query(`
    INSERT INTO pricing (sku_id, cost, retail_price, price_basis, cut_price, roll_price, cut_cost, roll_cost, roll_min_sqft, map_price)
    VALUES ($1, COALESCE($2, 0::numeric), COALESCE($3, 0::numeric), COALESCE($4, $12), $5, $6, $7, $8, $9, $10)
    ON CONFLICT (sku_id) DO UPDATE SET
      cost = COALESCE($2, pricing.cost),
      -- retail_locked rows (e.g. Home-Depot-matched prices) keep their retail no
      -- matter what a scrape sends, so rescrapes can't overwrite a manual price —
      -- EXCEPT they may never sit under the covering floor: GREATEST() lifts a
      -- locked price to cost+$1.50 (as a 9-ending) when a cost increase would put
      -- it under. $11 is null for non-covering/cost-less upserts (price preserved).
      -- Unlocked rows get the same floor lift: a COST-ONLY update (retail $3 null,
      -- e.g. a vendor EDI price refresh) used to keep the stale retail untouched,
      -- which is how 493 Daltile tiles ended up retailing below the 2026-11-13
      -- cost increase. Incoming retail is already floored by priceRetail(), so
      -- the GREATEST only bites on cost-only updates. Raise-only, never lowers.
      retail_price = CASE WHEN pricing.retail_locked
        THEN GREATEST(pricing.retail_price, COALESCE($11, 0::numeric))
        ELSE GREATEST(COALESCE($3, pricing.retail_price), COALESCE($11, 0::numeric)) END,
      -- Basis only moves when the caller EXPLICITLY sends one — the old
      -- unconditional 'per_sqft' default re-clobbered manual basis fixes on every
      -- rescrape (e.g. per-piece accessories retagged per_unit). New rows default
      -- via $12 (per_unit for accessories, per_sqft otherwise) in the INSERT.
      price_basis = COALESCE($4, pricing.price_basis),
      cut_price = COALESCE($5, pricing.cut_price),
      roll_price = COALESCE($6, pricing.roll_price),
      cut_cost = COALESCE($7, pricing.cut_cost),
      roll_cost = COALESCE($8, pricing.roll_cost),
      roll_min_sqft = COALESCE($9, pricing.roll_min_sqft),
      map_price = COALESCE($10, pricing.map_price)
  `, [sku_id, cost != null ? cost : null, retailAdj != null ? retailAdj : null, explicitBasis || null, cutAdj || null, rollAdj || null, cut_cost || null, roll_cost || null, roll_min_sqft || null, map_price || null, coveringFloorValue != null ? coveringFloorValue : null, defaultBasis]);
}

/**
 * Upsert inventory snapshot by (sku_id, warehouse). Used for scraped warehouse stock.
 */
export async function upsertInventorySnapshot(pool, sku_id, warehouse, { qty_on_hand_sqft, qty_in_transit_sqft, qty_on_hand, qty_in_transit }) {
  // Stock logic across the app reads qty_on_hand (boxes/units) — derive it from
  // sqft via packaging when the caller only has square footage.
  if (qty_on_hand == null || qty_in_transit == null) {
    const pk = await pool.query('SELECT sqft_per_box FROM packaging WHERE sku_id = $1', [sku_id]);
    const spb = pk.rows.length ? parseFloat(pk.rows[0].sqft_per_box) : null;
    const toUnits = (sqft) => {
      const v = sqft || 0;
      if (spb > 0) return Math.floor(v / spb);
      return v > 0 ? Math.round(v) : 0;
    };
    if (qty_on_hand == null) qty_on_hand = toUnits(qty_on_hand_sqft);
    if (qty_in_transit == null) qty_in_transit = toUnits(qty_in_transit_sqft);
  }
  await pool.query(`
    INSERT INTO inventory_snapshots (sku_id, warehouse, qty_on_hand, qty_in_transit, qty_on_hand_sqft, qty_in_transit_sqft, snapshot_time, fresh_until)
    VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '24 hours')
    ON CONFLICT (sku_id, warehouse) DO UPDATE SET
      qty_on_hand = EXCLUDED.qty_on_hand,
      qty_in_transit = EXCLUDED.qty_in_transit,
      qty_on_hand_sqft = EXCLUDED.qty_on_hand_sqft,
      qty_in_transit_sqft = EXCLUDED.qty_in_transit_sqft,
      snapshot_time = CURRENT_TIMESTAMP,
      fresh_until = CURRENT_TIMESTAMP + INTERVAL '24 hours'
  `, [sku_id, warehouse, qty_on_hand, qty_in_transit, qty_on_hand_sqft || 0, qty_in_transit_sqft || 0]);
}

/**
 * Add an error entry to a scrape job's errors JSONB array.
 */
export async function addJobError(pool, jobId, error) {
  await pool.query(`
    UPDATE scrape_jobs SET errors = errors || $2::jsonb WHERE id = $1
  `, [jobId, JSON.stringify([{ message: error, time: new Date().toISOString() }])]);
}

/**
 * Download an image from a URL to a local file path.
 * Creates parent directories as needed. Returns destPath on success, null on failure.
 */
export async function downloadImage(imageUrl, destPath) {
  try {
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    const resp = await fetch(imageUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(30000)
    });
    if (!resp.ok) return null;
    await pipeline(resp.body, fs.createWriteStream(destPath));
    return destPath;
  } catch (err) {
    // Clean up partial file
    try { await fs.promises.unlink(destPath); } catch { }
    return null;
  }
}

/**
 * Upsert a media_assets row.
 * Uses separate partial unique indexes for SKU-level vs product-level images.
 * Returns { id, is_new }.
 */
/**
 * Normalize an image URL so it actually resolves.
 * Decodes the HTML-entity ampersand ("&amp;" → "&") that leaks in from scraped
 * href/src attributes (e.g. Roca "dolce&amp;vita" paths) — the literal "amp;"
 * corrupts the path and neither the /api/img proxy nor the broken-image checker
 * fix it (both only encodeURI). Spaces / non-ASCII are deliberately left alone:
 * the proxy and checker already encodeURI those at fetch time, and pre-encoding
 * a space to %20 here would let that downstream encodeURI double-encode it
 * (%20 → %2520) and break the URL.
 */
export function normalizeImageUrl(url) {
  if (!url || typeof url !== 'string') return url;
  return url.replace(/&amp;/gi, '&');
}

// ── Persistent asset_type overrides ──────────────────────────────────────────
// Image asset_type is assigned positionally (saveSkuImages/saveProductImages:
// index 0 → primary, 1-2 → alternate, 3+ → lifestyle) with only a filename-
// keyword override (isLifestyleUrl). Content-vs-position mismatches slip through:
// a room scene with a plain filename gets 'alternate'; a flat tile face that
// happens to land at index 3+ gets 'lifestyle'. Re-scrapes re-apply the same
// positional logic, so a one-off DB correction reverts. This table is the durable
// store — upsertMediaAsset consults it on EVERY write (all vendors) and forces the
// stored asset_type when a row's url/original_url contains an override's url_match.
// Seed a correction with:
//   INSERT INTO media_asset_overrides (url_match, asset_type, note) VALUES (...);
// url_match is a substring (use something specific — a CDN content hash or a full
// filename — so it can't collide with unrelated products).
const MEDIA_OVERRIDES_TTL_MS = 5 * 60 * 1000;
let _mediaOverridesCache = null;
let _mediaOverridesLoadedAt = 0;

async function loadMediaOverrides(pool) {
  const now = Date.now();
  if (_mediaOverridesCache && now - _mediaOverridesLoadedAt < MEDIA_OVERRIDES_TTL_MS) {
    return _mediaOverridesCache;
  }
  try {
    const { rows } = await pool.query('SELECT url_match, asset_type FROM media_asset_overrides');
    _mediaOverridesCache = rows;
  } catch {
    // Table may not exist yet (fresh install before migrations run) — no overrides.
    _mediaOverridesCache = [];
  }
  _mediaOverridesLoadedAt = now;
  return _mediaOverridesCache;
}

export async function upsertMediaAsset(pool, { product_id, sku_id, asset_type, url, original_url, sort_order }) {
  // Always use HTTPS for image URLs
  if (url && url.startsWith('http://')) url = url.replace('http://', 'https://');
  // Decode entity ampersands so the stored URL resolves.
  url = normalizeImageUrl(url);
  if (original_url) original_url = normalizeImageUrl(original_url);
  let at = asset_type || 'primary';
  const so = sort_order || 0;
  const ou = original_url || null;

  // Persistent asset_type override (see media_asset_overrides above). Applied
  // before the lifestyle_hidden guard so forcing a row away from 'lifestyle'
  // (e.g. a flat face mis-tagged by position) skips that guard, and forcing a
  // row TO 'lifestyle' still respects an existing soft-demotion.
  const overrides = await loadMediaOverrides(pool);
  if (overrides.length) {
    const hay = `${url || ''}\n${ou || ''}`;
    const hit = overrides.find(o => o.url_match && hay.includes(o.url_match));
    if (hit) at = hit.asset_type;
  }

  // Don't resurrect a soft-demoted room scene. A vision pass can relabel a
  // mismatched 'lifestyle' image to 'lifestyle_hidden' (e.g. Daltile publishes
  // one collection-level room scene per series and the feed attaches it to every
  // color, so it shows the wrong color for most variants — see
  // fix-daltile-lifestyle-demote.mjs). Re-scrapes re-offer that same room scene;
  // if it's already hidden for this target, leave it hidden instead of adding a
  // fresh visible 'lifestyle' row.
  if (at === 'lifestyle') {
    const scope = sku_id
      ? { sql: 'sku_id = $1', params: [sku_id] }
      : { sql: 'product_id = $1 AND sku_id IS NULL', params: [product_id] };
    const { rows: hidden } = await pool.query(
      `SELECT id FROM media_assets
         WHERE ${scope.sql} AND asset_type = 'lifestyle_hidden'
           AND (url = $${scope.params.length + 1} OR original_url = $${scope.params.length + 1}
                OR url = $${scope.params.length + 2} OR original_url = $${scope.params.length + 2})
         LIMIT 1`,
      [...scope.params, url, ou]
    );
    if (hidden.length) return { id: hidden[0].id, is_new: false, hidden: true };
  }

  let result;
  if (sku_id) {
    // SKU-level image: conflict on (product_id, sku_id, asset_type, sort_order) WHERE sku_id IS NOT NULL
    result = await pool.query(`
      INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (product_id, sku_id, asset_type, sort_order) WHERE sku_id IS NOT NULL DO UPDATE SET
        url = EXCLUDED.url,
        original_url = EXCLUDED.original_url
      RETURNING id, (xmax = 0) AS is_new
    `, [product_id, sku_id, at, url, ou, so]);
  } else {
    // Product-level image: conflict on (product_id, asset_type, sort_order) WHERE sku_id IS NULL
    result = await pool.query(`
      INSERT INTO media_assets (product_id, sku_id, asset_type, url, original_url, sort_order)
      VALUES ($1, NULL, $2, $3, $4, $5)
      ON CONFLICT (product_id, asset_type, sort_order) WHERE sku_id IS NULL DO UPDATE SET
        url = EXCLUDED.url,
        original_url = EXCLUDED.original_url
      RETURNING id, (xmax = 0) AS is_new
    `, [product_id, at, url, ou, so]);
  }
  return result.rows[0];
}

/**
 * Extract file extension from an image URL. Defaults to '.jpg'.
 */
export function resolveImageExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.(jpg|jpeg|png|webp|gif)(\?|$)/i);
    if (match) return '.' + match[1].toLowerCase().replace('jpeg', 'jpg');
  } catch { }
  return '.jpg';
}

/**
 * Extract large images from a page, filtering out icons, logos, and tiny elements.
 * Uses actual rendered dimensions (naturalWidth/naturalHeight) to exclude small images.
 *
 * @param {import('puppeteer').Page} page - Puppeteer page object
 * @param {Set<string>} [excludeUrls] - URLs to skip (e.g., site-wide images from collectSiteWideImages)
 * @param {number} [minDimension=150] - Minimum width AND height in pixels
 * @returns {Promise<Array<{src: string, width: number, height: number, alt: string}>>} sorted by area descending
 */
export async function extractLargeImages(page, excludeUrls = new Set(), minDimension = 150) {
  const EXCLUDE_PATTERNS = [
    'logo', 'icon', 'favicon', 'social', 'sprite', 'pixel', 'tracking',
    'blank', 'spacer', 'nav', 'menu', 'footer', 'header', 'badge', 'flag',
    'spinner', 'loader', 'avatar', 'caret',
    // Directional UI icons only — bare 'chevron'/'arrow'/'close' clash with
    // tile pattern names (Chevron, Arrow) and photo descriptors (close-up)
    'chevron-left', 'chevron-right', 'chevron-up', 'chevron-down',
    'chevron_left', 'chevron_right', 'chevron_up', 'chevron_down',
    'arrow-left', 'arrow-right', 'arrow-up', 'arrow-down',
    'arrow_left', 'arrow_right', 'arrow_up', 'arrow_down',
    'close-btn', 'close-icon', 'btn-close', 'icon-close',
    'search', 'cart', 'phone', 'email', 'map-pin', 'marker', 'play-btn',
    'share', 'print', 'pdf-icon', 'download-icon', 'ClaimU',
    '1x1', '1px', 'transparent.gif', 'transparent.png',
  ];

  const excludeArray = [...excludeUrls];

  return page.evaluate((excludePatterns, excludeUrlList, minDim) => {
    const results = [];
    const seen = new Set();

    for (const img of document.querySelectorAll('img')) {
      if (!img.complete || img.naturalHeight === 0) continue;
      if (img.naturalWidth < minDim || img.naturalHeight < minDim) continue;

      const src = img.currentSrc || img.src || img.dataset?.src || '';
      if (!src || !src.startsWith('http')) continue;

      const srcLower = src.toLowerCase();
      const srcClean = srcLower.split('?')[0];

      // Skip excluded URL patterns
      if (excludePatterns.some(p => srcLower.includes(p))) continue;

      // Skip site-wide images
      if (excludeUrlList.some(u => srcLower.includes(u.toLowerCase()))) continue;

      // Deduplicate by cleaned URL
      if (seen.has(srcClean)) continue;
      seen.add(srcClean);

      results.push({
        src,
        width: img.naturalWidth,
        height: img.naturalHeight,
        alt: (img.alt || '').trim(),
      });
    }

    // Sort by pixel area descending (largest images first)
    results.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    return results;
  }, EXCLUDE_PATTERNS, excludeArray, minDimension);
}

/**
 * Navigate to a brand's homepage and collect all image URLs present.
 * These represent site-wide elements (logos, banners, nav icons) that
 * should be excluded from product-specific image results.
 *
 * @param {import('puppeteer').Page} page - Puppeteer page object
 * @param {string} baseUrl - Brand homepage URL
 * @returns {Promise<Set<string>>} Set of image URLs to exclude
 */
export async function collectSiteWideImages(page, baseUrl) {
  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    await delay(2000);

    const urls = await page.evaluate(() => {
      const results = [];
      for (const img of document.querySelectorAll('img')) {
        const src = img.currentSrc || img.src || '';
        if (src && src.startsWith('http')) {
          // Normalize: strip query params for comparison
          results.push(src.split('?')[0].toLowerCase());
        }
      }
      return results;
    });

    return new Set(urls);
  } catch {
    return new Set();
  }
}

/**
 * Fuzzy-match a scraped product name to a DB product name.
 * Returns a confidence score between 0 and 1.
 *
 * @param {string} scraped - Name from the vendor website
 * @param {string} dbName - Name from our database
 * @returns {number} Confidence score 0–1
 */
export function fuzzyMatch(scraped, dbName) {
  if (!scraped || !dbName) return 0;

  // Normalize: lowercase, strip punctuation, collapse whitespace
  const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
  const a = normalize(scraped);
  const b = normalize(dbName);

  if (!a || !b) return 0;

  // Exact match
  if (a === b) return 1;

  // Containment check
  if (a.includes(b) || b.includes(a)) return 0.9;

  // Word overlap ratio
  const wordsA = new Set(a.split(' '));
  const wordsB = new Set(b.split(' '));
  const intersection = [...wordsA].filter(w => wordsB.has(w));
  const union = new Set([...wordsA, ...wordsB]);

  if (union.size === 0) return 0;

  const jaccard = intersection.length / union.size;

  // Boost if all words from the shorter name are in the longer name
  const shorter = wordsA.size <= wordsB.size ? wordsA : wordsB;
  const longer = wordsA.size <= wordsB.size ? wordsB : wordsA;
  const allShorterInLonger = [...shorter].every(w => longer.has(w));
  if (allShorterInLonger && shorter.size >= 2) return Math.max(jaccard, 0.85);

  return jaccard;
}

// Keywords that suggest a lifestyle/room-scene image (module-level for reuse)
const LIFESTYLE_KEYWORDS = [
  'room', 'scene', 'lifestyle', 'installed', 'roomscene', 'setting',
  'interior', 'kitchen', 'bath', 'bathroom', 'living', 'outdoor', 'pool',
  'backyard', 'application', 'install', 'showroom',
  'ambiance', 'vignette', 'hero', 'banner', 'header',
  'spotlight', 'promo', 'campaign', '1920x1080', '_4k',
  '.mp4', '.mov', '.webm',
  'amb0', 'amb1', '_amb_', '-amb-', 'amb_', 'ambi_',
  '_amb.', '-amb.', '-amb ',                               // "amb" abbreviation patterns (01_amb.jpg, amb.2_pav, AMB ELEVATION)
  'crop_upscale',
  'ambience', 'gallery', 'roomview', 'room-view', 'insitu', 'in-situ',
  'inspiration', 'styled',
  // Italian room-scene words (common on Italian tile vendor sites)
  'ambiente', 'bagno', 'cucina', 'ristorante', 'terrazza', 'soggiorno',
  'camera_', 'camera-',                                      // Italian "camera" = room (Camera_Bagno, Camera-Beige)
  'posa', 'esterno', 'ingresso', 'veranda', 'giardino',     // Italian: installation, exterior, entrance, veranda, garden
  'pavimento', 'rivestimento', 'vetrina', 'negozio',         // Italian: floor, wall covering, display, shop
  'parete', 'salotto', 'ufficio', 'balcone', 'realizzazione', // Italian: wall, lounge, office, balcony, realization
  // Spanish room-scene words
  'detalle',                                                  // Spanish: detail view / room detail
  '_bano', '-bano',                                           // Spanish: bathroom (baño) — prefixed to avoid matching "urbano"
  'cocina', 'proyecto',                                       // Spanish: kitchen, project
  // Additional room-scene / showroom patterns
  ' amb ',                                                    // space-delimited "amb" abbreviation (e.g., "DETALLE Amb Madison")
  'restaurant',                                               // restaurant scene
  '_shop.', '_shop_',                                         // showroom/shop display photo
  'beauty center', 'beauty_center',                           // salon/beauty center scene
  'smart working', 'smart_working',                           // home office scene
  // Room types
  'reception', 'lobby', 'lounge', 'hotel', 'corridor', 'patio',
  'bedroom', 'dining', 'terrace', 'garden',
  // Renders and marketing
  'render', 'rendering',
];

/**
 * Check whether a URL looks like a lifestyle/room-scene image based on filename keywords.
 * Optionally pass productName to avoid false positives when product/collection names
 * contain lifestyle-sounding words (e.g., "Moda Living", "Gallery Grey").
 * @param {string} url
 * @param {string} [productName] - product name to exclude from keyword matching
 * @returns {boolean}
 */
export function isLifestyleUrl(url, productName) {
  const filename = url.toLowerCase().split('/').pop().split('?')[0];
  if (!productName) return LIFESTYLE_KEYWORDS.some(kw => filename.includes(kw));
  const prodLow = productName.toLowerCase();
  return LIFESTYLE_KEYWORDS.some(kw => filename.includes(kw) && !prodLow.includes(kw));
}

/**
 * Sort image URLs to prefer product-only shots (white/transparent background)
 * over lifestyle/room-scene images. Returns a new sorted array (does not mutate).
 *
 * Philosophy: TRUST the vendor's original gallery order by default. Only re-rank
 * when there's a strong signal (lifestyle keyword → demote, or known product-shot
 * pattern → promote). When scores tie, the vendor's original order is preserved.
 *
 * Use as: const sorted = preferProductShot(imageUrls, 'colorName');
 * Or with variant hints: preferProductShot(imageUrls, 'colorName', { size: '12x12', finish: 'Honed' });
 */
export function preferProductShot(urls, colorHint, variantHints) {
  if (!urls || urls.length <= 1) return urls || [];

  // Strong indicators of a clean product shot (swatch on white/transparent bg)
  const PRODUCT_KEYWORDS = [
    'swatch', 'chip', 'product', 'closeup', 'close-up',
    'sample', 'solo', 'isolated', 'cutout', 'cut-out', 'studio',
    'white-bg', 'transparent', 'no-bg', 'nobg', 'variation', 'resize',
  ];

  // LIFESTYLE_KEYWORDS is defined at module level (shared with isLifestyleUrl)

  // Normalize color hint for URL matching
  const colorSlug = colorHint
    ? colorHint.toLowerCase().replace(/[^a-z0-9]+/g, '')
    : null;

  // Normalize variant hints for URL matching (e.g., "12x12" → "12x12", "Honed" → "honed")
  const sizeSlug = variantHints?.size
    ? variantHints.size.toLowerCase().replace(/[^a-z0-9x]+/g, '') : null;
  const finishSlug = variantHints?.finish
    ? variantHints.finish.toLowerCase().replace(/[^a-z0-9]+/g, '') : null;

  function scoreUrl(url, originalIndex) {
    const lower = url.toLowerCase();
    const filename = lower.split('/').pop().split('?')[0];
    let score = 0;

    // PNG files are more likely to have transparent backgrounds
    if (filename.endsWith('.png')) score += 2;

    // Arizona Tile convention: filenames ending in -P before the extension are product shots
    if (/-p\.\w+$/.test(filename)) score += 6;

    for (const kw of PRODUCT_KEYWORDS) {
      if (filename.includes(kw)) { score += 3; break; }
    }
    // Penalize lifestyle keywords, but skip if the keyword is part of the product name
    // (e.g., color "Amber" contains "amb", collection "Gallery" contains "gallery")
    const prodNameLow = variantHints?.productName?.toLowerCase() || '';
    for (const kw of LIFESTYLE_KEYWORDS) {
      if (filename.includes(kw) && !prodNameLow.includes(kw)) { score -= 20; break; }
    }

    // Penalize accessory-type images
    const ACCESSORY_KEYWORDS = [
      'stair-tread', 'stair-nose', 'flush-stair', 't-mold', 'quarter-round',
      'reducer', 'end-cap', 'bullnose', 'riser-tread', 'trim-piece',
    ];
    for (const kw of ACCESSORY_KEYWORDS) {
      if (filename.includes(kw)) { score -= 25; break; }
    }

    // Penalize composite/multi-product images — filenames listing multiple colors
    // separated by commas (URL-encoded %2c or literal) are shared collage images.
    // Exclude European decimal commas (digit,digit like "37,5x75").
    const decodedFilename = decodeURIComponent(filename);
    const productCommas = (decodedFilename.match(/,(?!\d)/g) || []).length;
    if (productCommas >= 1) score -= 15;
    // "multi-finish" or "multi" prefix patterns also indicate composites
    if (/\bmulti[- ]?(finish|color|product)/i.test(decodedFilename)) score -= 10;

    // Color-aware boost: if URL filename contains the color name, it's likely
    // the right product shot for this color (not a shared/wrong-color image)
    if (colorSlug && colorSlug.length >= 3) {
      if (filename.includes(colorSlug)) score += 5;
    }

    // Variant-aware boost: prefer images whose filename matches the specific size and finish
    const fnNorm = filename.replace(/[^a-z0-9x]+/g, '');
    if (sizeSlug && sizeSlug.length >= 3 && fnNorm.includes(sizeSlug)) score += 8;
    if (finishSlug && finishSlug.length >= 3 && fnNorm.includes(finishSlug)) score += 8;

    // Stable sort: preserve vendor's original gallery order as tiebreaker.
    // A tiny penalty per position ensures original order wins when scores are equal.
    score -= originalIndex * 0.001;

    return score;
  }

  const sorted = urls
    .map((url, i) => ({ url, score: scoreUrl(url, i) }))
    .sort((a, b) => b.score - a.score)
    .map(x => x.url);

  // Hard guarantee: lifestyle image must never be primary
  const pName = variantHints?.productName || null;
  if (sorted.length > 1 && isLifestyleUrl(sorted[0], pName)) {
    const firstNonLifestyle = sorted.findIndex(u => !isLifestyleUrl(u, pName));
    if (firstNonLifestyle > 0) {
      const swap = sorted[firstNonLifestyle];
      sorted[firstNonLifestyle] = sorted[0];
      sorted[0] = swap;
    }
  }

  return sorted;
}

/**
 * Filter a set of images down to those relevant to a specific color/variant.
 * Checks filenames and alt text for color-related signals.
 *
 * @param {Array<{url: string, alt?: string}> | string[]} images - Image objects or URL strings
 * @param {string} colorName - e.g. "Autumn Grey"
 * @param {object} [opts]
 * @param {string[]} [opts.otherColors] - Names of OTHER colors on this page (for exclusion)
 * @param {string} [opts.productName] - Product name (treated as neutral, not a color signal)
 * @returns {{ matched: string[], shared: string[] }}
 */
export function filterImagesByVariant(images, colorName, opts = {}) {
  if (!images || !images.length || !colorName) {
    const urls = (images || []).map(img => typeof img === 'string' ? img : img.url);
    return { matched: [], shared: urls };
  }

  const { otherColors = [], productName } = opts;

  // Normalize to slug: "Autumn Grey" → "autumngrey"
  const toSlug = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  // Individual words (min 3 chars to avoid noise like "el", "de")
  const toWords = (s) => s.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(w => w.length >= 3);

  const targetSlug = toSlug(colorName);
  const targetWords = toWords(colorName);

  // Build exclusion slugs from other colors
  const otherSlugs = otherColors
    .map(c => toSlug(c))
    .filter(s => s.length >= 3 && s !== targetSlug);

  // Product name words are neutral (should not count as color signals)
  const neutralWords = new Set(productName ? toWords(productName) : []);

  const matched = [];
  const shared = [];

  for (const img of images) {
    const url = typeof img === 'string' ? img : img.url;
    const alt = (typeof img === 'string' ? '' : img.alt) || '';

    // Build search text from filename + alt
    const filename = url.toLowerCase().split('/').pop().split('?')[0];
    const searchText = filename + ' ' + alt.toLowerCase();
    const searchSlug = toSlug(searchText);

    // Check for positive match (target color)
    const hasTargetSlug = targetSlug.length >= 3 && searchSlug.includes(targetSlug);
    const targetWordsFiltered = targetWords.filter(w => !neutralWords.has(w));
    const hasAllTargetWords = targetWordsFiltered.length > 0 &&
      targetWordsFiltered.every(w => searchText.includes(w));

    // Check for negative match (another color)
    const hasOtherColor = otherSlugs.some(slug => searchSlug.includes(slug));

    if (hasTargetSlug || hasAllTargetWords) {
      matched.push(url);
    } else if (hasOtherColor) {
      // Skip — belongs to another color
    } else {
      shared.push(url);
    }
  }

  return { matched, shared };
}

/**
 * Extract PDF links from a page, filtered to spec/technical documents.
 * Returns array of { url, label } objects.
 *
 * @param {import('puppeteer').Page} page - Puppeteer page object
 * @returns {Promise<Array<{url: string, label: string}>>}
 */
export async function extractSpecPDFs(page) {
  const SPEC_KEYWORDS = [
    'spec', 'technical', 'install', 'maintenance', 'warranty',
    'care', 'data sheet', 'datasheet', 'guide', 'brochure',
  ];

  return page.evaluate((keywords) => {
    const results = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href]')) {
      const href = (a.getAttribute('href') || '').trim();
      if (!href.match(/\.pdf(\?|#|$)/i)) continue;
      const url = href.startsWith('http') ? href : new URL(href, location.origin).href;
      const urlLower = url.toLowerCase();
      if (seen.has(urlLower)) continue;
      const label = (a.textContent || '').trim() || (a.getAttribute('title') || '').trim() || '';
      const combined = (label + ' ' + urlLower).toLowerCase();
      if (keywords.some(kw => combined.includes(kw))) {
        seen.add(urlLower);
        results.push({ url, label: label || url.split('/').pop().replace('.pdf', '') });
      }
    }
    return results;
  }, SPEC_KEYWORDS);
}

/**
 * Normalize Tri-West product names for better matching against manufacturer sites.
 *
 * - Strips "Brand - " prefix from collection names (e.g., "Provenza - ICONIC" → "ICONIC")
 * - Title-cases ALL-CAPS color names (e.g., "AUTUMN GREY" → "Autumn Grey")
 * - Removes trailing dimension strings already captured as size attributes
 *
 * @param {string} rawName - Raw name from Tri-West DNav portal
 * @returns {string} Normalized name
 */
export function normalizeTriwestName(rawName) {
  if (!rawName) return '';
  let name = rawName.trim();

  // Strip "Brand - " prefix (handles "Provenza - ICONIC", "Shaw - Floorte Pro", etc.)
  name = name.replace(/^[A-Za-z][A-Za-z\s&.-]+\s*[-–—]\s*/, '');

  // Remove trailing dimension strings like "12x24", "7" x 48"", "3/4 x 5"
  name = name.replace(/\s+\d+["″']?\s*[xX×]\s*\d+["″']?\s*$/, '');
  name = name.replace(/\s+\d+\/\d+\s*[xX×]\s*\d+["″']?\s*$/, '');

  // Title-case if ALL CAPS (2+ words all uppercase)
  if (name === name.toUpperCase() && name.includes(' ')) {
    name = name
      .toLowerCase()
      .replace(/\b\w/g, c => c.toUpperCase());
  }

  return name.trim();
}

// ──────────────────────────────────────────────
// Image guardrails — shared utilities for scrapers
// ──────────────────────────────────────────────

/**
 * URL-based junk filter for image arrays (no Puppeteer needed).
 * Use this when you already have a list of image URL strings and want to
 * strip logos, icons, placeholders, social assets, and other non-product junk.
 *
 * Also deduplicates by stripping WordPress thumbnail dimension suffixes
 * (e.g., -300x200.jpg → .jpg) and query strings before comparing.
 *
 * @param {string[]} urls - Raw image URLs
 * @param {object} [opts]
 * @param {number} [opts.maxImages=8] - Maximum images to return
 * @param {string[]} [opts.extraExclude] - Additional substrings to reject
 * @returns {string[]} Cleaned, deduplicated URLs (order preserved)
 */
export function filterImageUrls(urls, opts = {}) {
  const { maxImages = 8, extraExclude = [] } = opts;

  const EXCLUDE = [
    // Bare 'icon' is BANNED here: it substring-matches real product lines
    // (AZT "Icon-Black.jpeg", Bosphorus "Iconica", Shaw "Iconic", "Rubicon")
    // and silently discards their entire galleries. Match UI-icon shapes only.
    '/icons/', '-icon.', '_icon.', 'icon.png', 'icon-192', 'icon-512',
    'icon-search', 'icon-menu', 'icon-cart', 'icon-user', 'icon-play',
    'logo', 'favicon', 'social', 'sprite', 'pixel', 'tracking',
    'blank', 'spacer', 'nav', 'menu', 'footer', 'header', 'badge', 'flag',
    'spinner', 'loader', 'avatar', 'caret',
    // Directional UI icons only — bare 'chevron'/'arrow'/'close' clash with
    // tile pattern names (Chevron, Arrow) and photo descriptors (close-up)
    'chevron-left', 'chevron-right', 'chevron-up', 'chevron-down',
    'chevron_left', 'chevron_right', 'chevron_up', 'chevron_down',
    'arrow-left', 'arrow-right', 'arrow-up', 'arrow-down',
    'arrow_left', 'arrow_right', 'arrow_up', 'arrow_down',
    'close-btn', 'close-icon', 'btn-close', 'icon-close',
    'search', 'cart', 'phone', 'email', 'map-pin', 'marker', 'play-btn',
    'share', 'print', 'pdf-icon', 'download-icon',
    '1x1', '1px', 'transparent.gif', 'transparent.png',
    'placeholder', 'woocommerce-placeholder',
    'gravatar', 'wp-emoji', 'smilies',
    ...extraExclude,
  ];

  const seen = new Set();
  const result = [];

  for (const rawUrl of urls) {
    if (!rawUrl || typeof rawUrl !== 'string') continue;
    const lower = rawUrl.toLowerCase();

    // Must be an absolute URL
    if (!lower.startsWith('http')) continue;

    // Reject junk patterns
    if (EXCLUDE.some(p => lower.includes(p))) continue;

    // Reject non-image extensions
    const path = lower.split('?')[0];
    if (path.match(/\.(svg|pdf|mp4|webm|gif)$/)) continue;

    // Normalize: strip WP thumbnail suffixes and query strings for dedup
    const normalized = path.replace(/-\d+x\d+(\.[a-zA-Z]+)$/, '$1');
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    // Keep the full-size version (strip WP thumbnail suffix from actual URL)
    result.push(rawUrl.replace(/-\d+x\d+(\.[a-zA-Z]+)(\?|$)/, '$1$2'));

    if (result.length >= maxImages) break;
  }

  return result;
}

/**
 * Save images at the PRODUCT level (sku_id = NULL).
 * This is the correct default for scrapers where all SKUs of a product share
 * the same images. The storefront API falls back to product-level images when
 * no SKU-level images exist.
 *
 * Assigns asset types: index 0 → primary, 1-2 → alternate, 3+ → lifestyle.
 *
 * @param {import('pg').Pool} pool - Database pool
 * @param {number} productId - Product ID
 * @param {string[]} imageUrls - Already-filtered image URLs (use filterImageUrls first)
 * @param {object} [opts]
 * @param {number} [opts.maxImages=6] - Max images to save
 * @returns {Promise<number>} Number of images saved
 */
export async function saveProductImages(pool, productId, imageUrls, opts = {}) {
  const { maxImages = 6, productName = null } = opts;
  const toSave = imageUrls.slice(0, maxImages);

  // Safety net: ensure a lifestyle image is never stored as primary
  if (toSave.length > 1 && isLifestyleUrl(toSave[0], productName)) {
    const swapIdx = toSave.findIndex(u => !isLifestyleUrl(u, productName));
    if (swapIdx > 0) [toSave[0], toSave[swapIdx]] = [toSave[swapIdx], toSave[0]];
  }

  let saved = 0;

  for (let i = 0; i < toSave.length; i++) {
    const assetType = i === 0 ? 'primary' : (i <= 2 ? 'alternate' : 'lifestyle');
    await upsertMediaAsset(pool, {
      product_id: productId,
      sku_id: null,
      asset_type: assetType,
      url: toSave[i],
      original_url: toSave[i],
      sort_order: i,
    });
    saved++;
  }

  return saved;
}

/**
 * Save images at the SKU level (sku_id set).
 * Use when a scraper page is known to show images for a single specific SKU/color.
 * The storefront API prefers SKU-level images over product-level ones.
 *
 * Assigns asset types: index 0 → primary, 1-2 → alternate, 3+ → lifestyle.
 *
 * @param {import('pg').Pool} pool - Database pool
 * @param {number} productId - Product ID
 * @param {number} skuId - SKU ID
 * @param {string[]} imageUrls - Already-filtered image URLs (use filterImageUrls first)
 * @param {object} [opts]
 * @param {number} [opts.maxImages=8] - Max images to save
 * @returns {Promise<number>} Number of images saved
 */
export async function saveSkuImages(pool, productId, skuId, imageUrls, opts = {}) {
  const { maxImages = 8, productName = null } = opts;
  const toSave = imageUrls.slice(0, maxImages);

  // Safety net: ensure a lifestyle image is never stored as primary.
  // Pass productName to avoid false positives (e.g., color "Amber" matching keyword "amb").
  if (isLifestyleUrl(toSave[0], productName)) {
    const swapIdx = toSave.findIndex(u => !isLifestyleUrl(u, productName));
    if (swapIdx > 0) [toSave[0], toSave[swapIdx]] = [toSave[swapIdx], toSave[0]];
  }

  let saved = 0;

  for (let i = 0; i < toSave.length; i++) {
    // Never assign asset_type 'primary' to a lifestyle URL — store as 'lifestyle' instead.
    // The browse grid COALESCE chain will still find it via sku_any_images as last resort.
    const isLifestyle = isLifestyleUrl(toSave[i], productName);
    const assetType = isLifestyle ? 'lifestyle'
      : i === 0 ? 'primary'
      : i <= 2 ? 'alternate'
      : 'lifestyle';
    await upsertMediaAsset(pool, {
      product_id: productId,
      sku_id: skuId,
      asset_type: assetType,
      url: toSave[i],
      original_url: toSave[i],
      sort_order: i,
    });
    saved++;
  }

  return saved;
}
