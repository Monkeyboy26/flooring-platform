// Product data conformance rules.
//
// Each rule checks the DATABASE (not scraper output) so it catches drift from
// any source: re-imports, manual admin edits, new scrapers. Rules return
// violation rows; backend/quality/runner.js diffs them against the
// quality_violations table (open/fixed/waived lifecycle).
//
// Rule shape:
//   key         stable identifier (never rename — fingerprints depend on it)
//   title       short human label
//   severity    'error' (customer-visible wrongness) | 'warn' (suspicious)
//   heavy       true = only runs when opts.checkImages (network-bound rules)
//   run(pool, { vendorId }) -> [{ sku_id, product_id, vendor_id, summary, detail, discriminator }]
//
// discriminator distinguishes multiple violations of the same rule on the same
// entity (defaults to ''). Keep summaries self-contained — they appear in the
// admin list and alert emails without further joins.

// Leaf categories where flooring is sold by the box with a coverage calculator.
const BOX_FLOORING_SLUGS = [
  'engineered-hardwood', 'solid-hardwood', 'waterproof-wood',
  'laminate', 'lvp-plank', 'lvt-tile',
];

// Mosaics / stacked stone sell per sheet (sell_by=unit, price_basis=per_unit).
const SHEET_SLUGS = ['mosaic-tile', 'stacked-stone'];

// Trim pieces inside mosaic categories legitimately sell by other conventions.
const TRIM_NAME_RE = '(bullnose|pencil|liner|\\mtrim\\M|corner|jolly|quarter round|chair rail|\\mrail\\M|molding|moulding|edge piece)';

// Slab categories: sell_by=unit + price_basis=per_sqft without packaging area
// is a legitimate pattern (area-less slabs get rep-entered dimensions).
const SLAB_SLUGS = [
  'granite-countertops', 'marble-countertops', 'porcelain-slabs', 'quartz-countertops',
  'quartzite-countertops', 'sintered-surfaces', 'soapstone-countertops',
  'prefab-countertops', 'vanity-tops', 'countertops',
];

// Name-vs-category contradiction table — shared by the name-category-mismatch
// rule and fix-name-category-2026-08.mjs (same detection = same fix; keep ONE
// copy). Each pattern fires ONLY inside its confusable categories (fireIn):
// e.g. Shaw sells a CARPET style named "Mosaic", Fujiwa's pool penny round is
// correctly pool-tile, "Carpet Tile Adhesive" is correctly an adhesive —
// global keyword matching would flag all of those.
export const NAME_CATEGORY_RULES = [
  { key: 'trim', label: 'tile trim', target: 'trim-accessories',
    pattern: 'bullnose|pencil liner|\\mv-?cap\\M|mud ?cap|chair rail|\\mlistello\\M',
    fireIn: ['porcelain-tile', 'ceramic-tile', 'natural-stone', 'wood-look-tile', 'backsplash-wall',
             'large-format-tile', 'functional-hardware', 'bath-accessories'] },
  // NOTE (2026-08-31): the former 'mosaic', 'penny-hex' and 'ledger' entries
  // are retired — the tile-leaf-mismatch rule below covers those directions
  // with structural evidence (sell basis, sheet packaging, material attrs) via
  // the same resolver the post-scrape validator uses. Non-tile / cross-family
  // patterns stay here.
  { key: 'ledger', label: 'ledger / stacked stone', target: 'stacked-stone',
    pattern: '\\mledger\\M|stack(ed)? ?stone',
    fireIn: ['hardware-specialty', 'functional-hardware'] },
  { key: 'coping', label: 'coping', target: 'pool-coping',
    pattern: '\\mcoping\\M',
    fireIn: ['porcelain-tile', 'ceramic-tile', 'natural-stone', 'pavers'] },
  { key: 'carpet-tile', label: 'carpet tile', target: 'carpet-tile',
    pattern: 'carpet ?tile',
    fireIn: ['broadloom-carpet', 'lvp-plank', 'porcelain-tile'] },
  { key: 'sheet-vinyl', label: 'sheet vinyl', target: 'sheet-vinyl',
    pattern: 'sheet ?vinyl',
    fireIn: ['lvp-plank', 'lvt-tile'] },
];

// Base FROM clause shared by sku-level rules.
const SKU_FROM = `
  FROM skus s
  JOIN products p ON p.id = s.product_id
  JOIN vendors v ON v.id = p.vendor_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN pricing pr ON pr.sku_id = s.id
  LEFT JOIN packaging pk ON pk.sku_id = s.id
  WHERE s.status = 'active' AND p.status = 'active' AND s.is_sample IS NOT TRUE
    AND ($1::uuid IS NULL OR v.id = $1)
`;

export const RULES = [
  {
    key: 'name-artifacts',
    title: 'Name contains artifacts (N/A, null, double spaces, stray commas)',
    severity: 'error',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name
        ${SKU_FROM}
          AND (
            p.name ~* '(^|[^a-z0-9])n/a([^a-z0-9]|$)' OR s.variant_name ~* '(^|[^a-z0-9])n/a([^a-z0-9]|$)'
            OR p.name ~* '\\m(null|undefined)\\M' OR s.variant_name ~* '\\m(null|undefined)\\M'
            OR p.name ~ '  ' OR s.variant_name ~ '  '
            OR s.variant_name ~ '(^\\s*,|,\\s*,|,\\s*$)'
            OR p.name ~ '(^\\s*,|,\\s*,|,\\s*$)'
            OR s.variant_name ~* '(^|, )([^,]+), \\2(,|$)'
          )
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" has naming artifacts`,
        detail: { name: r.name, variant_name: r.variant_name },
      }));
    },
  },

  {
    key: 'variant-echoes-product',
    title: 'Variant name repeats the product name ("Lisbon — Lisbon Bullnose 3X12")',
    severity: 'warn',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name
        ${SKU_FROM}
          AND s.variant_name IS NOT NULL
          AND (
            LOWER(TRIM(s.variant_name)) = LOWER(TRIM(p.name))
            OR LOWER(s.variant_name) LIKE LOWER(p.name) || ' %'
            OR LOWER(s.variant_name) LIKE LOWER(p.name) || ',%'
          )
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: variant "${r.variant_name}" repeats product name "${r.name}" — displays doubled`,
        detail: { name: r.name, variant_name: r.variant_name },
      }));
    },
  },

  {
    key: 'name-category-mismatch',
    title: 'Product name contradicts its category (mosaic in field tile, ledger outside stacked stone, …)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      const out = [];
      for (const rule of NAME_CATEGORY_RULES) {
        const { rows } = await pool.query(`
          SELECT p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code, p.name, c.slug
          FROM products p
          JOIN vendors v ON v.id = p.vendor_id
          JOIN categories c ON c.id = p.category_id
          WHERE p.status = 'active' AND p.name ~* $2 AND c.slug = ANY($3)
            AND ($1::uuid IS NULL OR v.id = $1)
            ${rule.unless ? `AND p.name !~* '${rule.unless}'` : ''}
        `, [vendorId, rule.pattern, rule.fireIn]);
        for (const r of rows) {
          out.push({
            product_id: r.product_id, vendor_id: r.vendor_id,
            discriminator: rule.key,
            summary: `${r.vendor_code}: "${r.name}" looks like ${rule.label} but sits in ${r.slug} — expected ${rule.target}`,
            detail: { rule: rule.key, current: r.slug, expected: rule.target },
          });
        }
      }
      return out;
    },
  },

  {
    key: 'tile-leaf-mismatch',
    title: 'Tile-family product sits on a leaf its structural evidence contradicts',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // Same evidence + resolver as the post-scrape auto-correct
      // (quality/tileLeafValidator.js) run in detect-only mode: what remains
      // here is what auto-fix deliberately skipped — weak evidence, and strong
      // contradictions on pinned (category_source='manual') products.
      const { validateTileLeaves } = await import('./tileLeafValidator.js');
      const res = await validateTileLeaves(pool, { vendorId, apply: false });
      const vendorIds = new Map(); // vendor_code → vendor_id for findings
      // Report strong ones too: post-scrape/nightly the validator has already
      // applied them (so they won't appear here), but a standalone audit run
      // must still surface them; they auto-close once the validator runs.
      const findings = [...res.moved, ...res.flagged];
      if (findings.length) {
        const { rows } = await pool.query(`SELECT id, code FROM vendors`);
        for (const r of rows) vendorIds.set(r.code, r.id);
      }
      return findings.map(f => ({
        product_id: f.product_id, vendor_id: vendorIds.get(f.vendor_code) || null,
        discriminator: f.to,
        summary: `${f.vendor_code}: "${f.name}" evidence says ${f.to} (${f.reasons.join('; ')}) but sits in ${f.from}` +
          (f.pinned ? ' [pinned manual]' : ''),
        detail: { current: f.from, suggested: f.to, confidence: f.confidence, reasons: f.reasons, pinned: f.pinned },
      }));
    },
  },

  {
    key: 'non-leaf-category',
    title: 'Product sits in a parent (non-leaf) category — not browsable to a specific type',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // A parent bucket (e.g. "Luxury Vinyl", "Installation & Sundries") isn't a
      // browsable leaf — the product needs a specific subtype (lvp-plank,
      // tools-trowels, …). This is the durable guard: anything a scraper couldn't
      // classify to a leaf, or that regresses, surfaces here for the nightly diff.
      const { rows } = await pool.query(`
        SELECT p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code, p.name,
               c.name AS cat_name, c.slug
        FROM products p
        JOIN vendors v ON v.id = p.vendor_id
        JOIN categories c ON c.id = p.category_id
        WHERE p.status = 'active'
          AND EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = p.category_id)
          AND ($1::uuid IS NULL OR v.id = $1)
      `, [vendorId]);
      return rows.map(r => ({
        product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}" is in parent category "${r.cat_name}" — needs a specific subtype`,
        detail: { parent_category: r.slug },
      }));
    },
  },

  {
    key: 'missing-category',
    title: 'Active product has no category at all (NULL) — invisible to browse/filter',
    severity: 'error',
    async run(pool, { vendorId }) {
      // Complements non-leaf-category: that rule inner-joins categories, so a
      // NULL category slips past it. An active product with no category can't be
      // browsed or filtered to. The choke-point net (lib/categoryClassifier.js)
      // should prevent this; anything here is a name with zero classifiable
      // signal (usually a broken import) that needs a human/source fix.
      const { rows } = await pool.query(`
        SELECT p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code, p.name
        FROM products p
        JOIN vendors v ON v.id = p.vendor_id
        WHERE p.status = 'active' AND p.category_id IS NULL
          AND ($1::uuid IS NULL OR v.id = $1)
      `, [vendorId]);
      return rows.map(r => ({
        product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}" has no category — not browsable`,
        detail: {},
      }));
    },
  },

  {
    key: 'category-needs-review',
    title: 'Category is a best-guess (classifier had no confident match) — confirm the leaf',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // The categoryClassifier net could only best-guess this product's leaf from
      // its parent family (no keyword matched), so it flagged category_needs_review.
      // A human confirms the leaf or, better, adds a keyword rule to the central
      // classifier so it (and every sibling) classifies confidently next scrape.
      const { rows } = await pool.query(`
        SELECT p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code, p.name,
               c.name AS cat_name, c.slug
        FROM products p
        JOIN vendors v ON v.id = p.vendor_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.status = 'active' AND p.category_needs_review = true
          AND ($1::uuid IS NULL OR v.id = $1)
      `, [vendorId]);
      return rows.map(r => ({
        product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}" was best-guessed into ${r.cat_name || 'no category'} — confirm the leaf`,
        detail: { guessed_category: r.slug || null },
      }));
    },
  },

  {
    key: 'name-abbrev-soup',
    title: 'Product name is abbreviation soup (e.g. "Spectra Matte Bo/Ce/Ho/Na")',
    severity: 'warn',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT DISTINCT p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code, p.name
        ${SKU_FROM}
          AND (
            p.name ~ '\\m[A-Za-z]{2}(/[A-Za-z]{2}){2,}\\M'
            OR p.name ~ '( [A-Z][a-z]?){3}( |$)'
          )
      `, [vendorId]);
      return rows.map(r => ({
        product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: product name "${r.name}" looks like glued abbreviations`,
        detail: { name: r.name },
      }));
    },
  },

  {
    key: 'indistinguishable-variants',
    title: 'Multiple SKUs share the same display name (missing finish/size axis)',
    severity: 'error',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code, p.name,
               LOWER(COALESCE(s.variant_name, '')) AS vkey,
               MAX(s.variant_name) AS variant_name,
               COUNT(*)::int AS sku_count,
               ARRAY_AGG(s.internal_sku ORDER BY s.internal_sku) AS skus
        ${SKU_FROM}
        GROUP BY p.id, v.id, v.code, p.name, LOWER(COALESCE(s.variant_name, ''))
        HAVING COUNT(*) > 1
      `, [vendorId]);
      return rows.map(r => ({
        product_id: r.product_id, vendor_id: r.vendor_id,
        discriminator: r.vkey,
        summary: `${r.vendor_code}: ${r.sku_count} SKUs all display as "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" — customers can't tell them apart`,
        detail: { name: r.name, variant_name: r.variant_name, sku_count: r.sku_count, skus: r.skus.slice(0, 25) },
      }));
    },
  },

  {
    key: 'wood-vinyl-not-box',
    title: 'Wood/vinyl flooring not sold by box with coverage calc',
    severity: 'error',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, s.sell_by, pr.price_basis, pk.sqft_per_box, c.slug AS category
        ${SKU_FROM}
          AND c.slug = ANY($2)
          AND s.variant_type IS DISTINCT FROM 'accessory'
          AND (
            s.sell_by IS DISTINCT FROM 'box'
            OR pr.price_basis IS DISTINCT FROM 'per_sqft'
            OR COALESCE(pk.sqft_per_box, 0) <= 0
          )
      `, [vendorId, BOX_FLOORING_SLUGS]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: ${r.category} "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" is ${r.sell_by || 'no sell_by'}/${r.price_basis || 'no basis'}${!(r.sqft_per_box > 0) ? ', no sqft_per_box' : ''} — should be box/per_sqft with coverage`,
        detail: { category: r.category, sell_by: r.sell_by, price_basis: r.price_basis, sqft_per_box: r.sqft_per_box },
      }));
    },
  },

  {
    key: 'mosaic-not-per-sheet',
    title: 'Mosaic / stacked stone not sold per sheet',
    severity: 'error',
    async run(pool, { vendorId }) {
      // Loose stone veneer (MSI Ledgestone/Fieldstone crates, STX "Veneers" and
      // 4"/6"xRandom strips, engineered-stone flats) legitimately sells by the
      // sqft — it is not mesh-mounted sheet goods. Ledger PANELS (BED "Jumbo
      // Ledgers"/"Tumbled Ledgers": 8x20/8x22 panels, 3–4/box, real sqft_per_box)
      // are the same story — they cover a wall area and price per sqft by the box.
      // Completely unpriced SKUs are call-for-price, not a basis error — the rule
      // only judges priced rows.
      const VENEER_NAME_RE = '(veneer|fieldstone|ledgestone|\\mledgers?\\M|\\mashlar\\M|sq rec|engineered stone|\\mrandom\\M)';
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, s.sell_by, pr.price_basis, c.slug AS category
        ${SKU_FROM}
          AND c.slug = ANY($2)
          AND s.variant_type IS DISTINCT FROM 'accessory'
          AND p.name !~* $3 AND COALESCE(s.variant_name, '') !~* $3
          AND p.name !~* $4 AND COALESCE(s.variant_name, '') !~* $4
          AND pr.cost > 0
          AND (s.sell_by IS DISTINCT FROM 'unit' OR pr.price_basis IS DISTINCT FROM 'per_unit')
          -- the per-piece stone model (unit + per_sqft rate + packaged piece
          -- area) is also legitimate here: piece price = rate × area at runtime
          AND NOT (s.sell_by = 'unit' AND pr.price_basis = 'per_sqft'
                   AND COALESCE(pk.pieces_per_box, 0) = 1 AND COALESCE(pk.sqft_per_box, 0) > 0)
          -- loose small-format pieces in a real multi-piece carton (per-piece
          -- area < 0.5 sqft) are NOT mesh sheets — they sell per box at the SF
          -- price like field tile (owner 2026-09-05, Urbano Navy Mix; mirrors
          -- base.js _looseSmallPiece in msi-unified)
          AND NOT (s.sell_by = 'box' AND pr.price_basis = 'per_sqft'
                   AND COALESCE(pk.pieces_per_box, 0) > 1 AND COALESCE(pk.sqft_per_box, 0) > 0
                   AND pk.sqft_per_box / pk.pieces_per_box < 0.5)
      `, [vendorId, SHEET_SLUGS, TRIM_NAME_RE, VENEER_NAME_RE]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: ${r.category} "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" is ${r.sell_by || 'no sell_by'}/${r.price_basis || 'no basis'} — mosaics/ledger sell per sheet (unit/per_unit)`,
        detail: { category: r.category, sell_by: r.sell_by, price_basis: r.price_basis },
      }));
    },
  },

  {
    key: 'mosaic-underpriced',
    title: 'Mosaic priced below any plausible sheet price (stale import / wrong basis?)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // A mosaic SHEET under $3 (or mosaic tile under $2.50/sqft) is never a
      // real price — it's a stale import or a per-SF rate stored per sheet.
      // The Daltile 2026-09 case sold $34 Keystones sheets at $1.69 for months
      // without any other rule firing: below-cost needs retail < cost, and
      // cost-outlier only sees per_sqft rows with a 30-SKU category median.
      // Trim pieces are excluded (a $1.99 dot/pencil piece is legitimate).
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, pr.retail_price, pr.price_basis, c.slug AS category
        ${SKU_FROM}
          AND c.slug = ANY($2)
          AND s.variant_type IS DISTINCT FROM 'accessory'
          AND p.name !~* $3 AND COALESCE(s.variant_name, '') !~* $3
          AND pr.retail_price > 0
          AND ( (pr.price_basis IN ('per_unit', 'unit') AND pr.retail_price < 3)
             OR (pr.price_basis IN ('per_sqft', 'sqft') AND pr.retail_price < 2.5) )
      `, [vendorId, SHEET_SLUGS, TRIM_NAME_RE]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: ${r.category} "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" retails at $${parseFloat(r.retail_price).toFixed(2)} ${r.price_basis === 'per_unit' ? 'per sheet' : 'per sqft'} — below any plausible mosaic price, check for stale/wrong-basis import`,
        detail: { retail_price: parseFloat(r.retail_price), price_basis: r.price_basis, category: r.category },
      }));
    },
  },

  {
    key: 'zero-cost-with-retail',
    title: 'Active SKU sells with a retail price but cost is $0',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // cost is NOT NULL in the schema, so $0 is the de-facto "unknown" — but a
      // $0 cost under a live retail silently blinds every margin guard
      // (covering floor, cost-outlier, reports). Surface them.
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, pr.retail_price
        ${SKU_FROM}
          AND pr.cost = 0 AND pr.retail_price > 0
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" retails at $${r.retail_price} with $0 cost — margin guards blind`,
        detail: { retail_price: r.retail_price },
      }));
    },
  },

  {
    key: 'nonstandard-units',
    title: 'Nonstandard sell_by or price_basis value',
    severity: 'error',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, s.sell_by, pr.price_basis
        ${SKU_FROM}
          AND (
            s.sell_by IS NULL OR s.sell_by NOT IN ('box', 'unit', 'roll', 'sqft')
            OR (pr.sku_id IS NOT NULL AND (pr.price_basis IS NULL OR pr.price_basis NOT IN ('per_sqft', 'per_unit', 'per_sqyd')))
          )
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" has nonstandard units (sell_by=${r.sell_by || '∅'}, price_basis=${r.price_basis || '∅'})`,
        detail: { sell_by: r.sell_by, price_basis: r.price_basis },
      }));
    },
  },

  {
    key: 'unit-basis-mismatch',
    title: 'sell_by / price_basis combination inconsistent',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // Canonical pairs: box+per_sqft, unit+per_unit, roll+per_sqyd,
      // sqft+per_sqft (continuous square-foot goods — coping/pavers/loose stone,
      // a schema-sanctioned sell_by, see skus_sell_by_check).
      // Allowed exception: unit+per_sqft with packaging area (natural stone
      // per-piece model) or in slab categories (rep enters dimensions).
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, s.sell_by, pr.price_basis, c.slug AS category
        ${SKU_FROM}
          AND s.sell_by IN ('box', 'unit', 'roll', 'sqft')
          AND pr.price_basis IN ('per_sqft', 'per_unit', 'per_sqyd')
          AND NOT (
            (s.sell_by = 'box' AND pr.price_basis = 'per_sqft')
            OR (s.sell_by = 'sqft' AND pr.price_basis = 'per_sqft')
            OR (s.sell_by = 'unit' AND pr.price_basis = 'per_unit')
            OR (s.sell_by = 'roll' AND pr.price_basis = 'per_sqyd')
            OR (s.sell_by = 'unit' AND pr.price_basis = 'per_sqft'
                AND (COALESCE(pk.sqft_per_box, 0) > 0 OR c.slug = ANY($2)))
          )
      `, [vendorId, SLAB_SLUGS]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" mixes sell_by=${r.sell_by} with price_basis=${r.price_basis}`,
        detail: { sell_by: r.sell_by, price_basis: r.price_basis, category: r.category },
      }));
    },
  },

  {
    key: 'accessory-box-per-sqft',
    title: 'Accessory tagged box/per_sqft with box area — PO overcost risk',
    severity: 'error',
    async run(pool, { vendorId }) {
      // Accessories (trim/bullnose/deco/mosaic accents) are per-piece goods:
      // the platform convention is sell_by='unit' + price_basis='per_unit'. A
      // row tagged box+per_sqft with a real box area carries a per-piece cost
      // that computePoLineCost multiplies by sqft_per_box — the RD-10032 class
      // that overcosts vendor POs 11×–50× (swept 2026-09-17/25, see
      // fix-accessory-price-basis-2026-09.mjs). base.js now defaults omitted
      // accessory sell_by/basis to unit/per_unit, so any hit here is fresh
      // drift from a caller that EXPLICITLY sends the box convention. AZT is
      // excluded — its price lists are genuinely SF/BX rate-based (retagging
      // its pattern sets would UNDERcost POs instead).
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, s.sell_by, pr.price_basis, pr.cost, pk.sqft_per_box
        ${SKU_FROM}
          AND s.variant_type = 'accessory'
          AND s.sell_by = 'box'
          AND pr.price_basis IN ('per_sqft', 'sqft')
          AND COALESCE(pk.sqft_per_box, 0) > 1
          AND v.code <> 'AZT'
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: accessory "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" tagged box/per_sqft with ${r.sqft_per_box} sqft/box — a PO would multiply its piece cost by the box area`,
        detail: { sell_by: r.sell_by, price_basis: r.price_basis, cost: r.cost, sqft_per_box: r.sqft_per_box },
      }));
    },
  },

  {
    key: 'missing-box-packaging',
    title: 'Sold per sqft by the box but sqft_per_box missing',
    severity: 'error',
    async run(pool, { vendorId }) {
      // Wood/vinyl leaves excluded — wood-vinyl-not-box already covers them.
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, c.slug AS category
        ${SKU_FROM}
          AND s.sell_by = 'box' AND pr.price_basis = 'per_sqft'
          AND COALESCE(pk.sqft_per_box, 0) <= 0
          AND (c.slug IS NULL OR NOT (c.slug = ANY($2)))
      `, [vendorId, BOX_FLOORING_SLUGS]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" sells per sqft by box but has no sqft_per_box — coverage calc broken`,
        detail: { category: r.category },
      }));
    },
  },

  {
    key: 'negative-margin',
    title: 'Retail price below cost',
    severity: 'error',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, pr.cost, pr.retail_price
        ${SKU_FROM}
          AND pr.cost > 0 AND pr.retail_price > 0 AND pr.retail_price < pr.cost
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" retails at $${parseFloat(r.retail_price).toFixed(2)} below cost $${parseFloat(r.cost).toFixed(2)}`,
        detail: { cost: parseFloat(r.cost), retail_price: parseFloat(r.retail_price) },
      }));
    },
  },

  {
    key: 'cost-outlier',
    title: 'Per-sqft cost is a statistical outlier for its category (unit-basis error?)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // Catches per-each stored as per-SF and vice versa (the MSI 2026-08 bug):
      // cost wildly outside the category's median band. Medians computed over
      // ALL vendors, violations filtered to scope afterward.
      //
      // HIGH-side exemption: a genuinely premium line (Emser Issima marble,
      // Lucente glass) prices consistently across its sizes/colors, while a
      // basis error makes the bad SKU an outlier within its own collection
      // too. So a high cost is only flagged when the vendor+collection has no
      // consistency evidence (<4 priced SKUs) or the SKU strays >2x from the
      // collection median. LOW-side flags are never exempted — a whole line
      // consistently too cheap is exactly how the EF /9 bug looked.
      // Trade-off: a whole collection uniformly too EXPENSIVE escapes; the
      // below-cost and mosaic-underpriced rules cover the common inverses.
      const { rows } = await pool.query(`
        WITH persqft AS (
          SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
                 p.name, p.collection, s.variant_name, c.slug AS category, pr.cost
          FROM skus s
          JOIN products p ON p.id = s.product_id
          JOIN vendors v ON v.id = p.vendor_id
          JOIN categories c ON c.id = p.category_id
          JOIN pricing pr ON pr.sku_id = s.id
          WHERE s.status = 'active' AND p.status = 'active' AND s.is_sample IS NOT TRUE
            AND pr.price_basis = 'per_sqft' AND pr.cost > 0
            AND s.variant_type IS DISTINCT FROM 'accessory'
        ),
        stats AS (
          SELECT category,
                 PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY cost) AS median,
                 COUNT(*)::int AS n
          FROM persqft GROUP BY category HAVING COUNT(*) >= 30
        ),
        coll_stats AS (
          SELECT vendor_id, collection,
                 PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY cost) AS median,
                 COUNT(*)::int AS n
          FROM persqft WHERE collection IS NOT NULL AND collection <> ''
          GROUP BY vendor_id, collection HAVING COUNT(*) >= 4
        )
        SELECT ps.*, st.median, st.n
        FROM persqft ps
        JOIN stats st ON st.category = ps.category
        LEFT JOIN coll_stats cs ON cs.vendor_id = ps.vendor_id AND cs.collection = ps.collection
        WHERE (
            (ps.cost > st.median * 6
             AND (cs.median IS NULL OR ps.cost > cs.median * 2 OR ps.cost < cs.median * 0.5))
            OR ps.cost < st.median * 0.15
          )
          AND ($1::uuid IS NULL OR ps.vendor_id = $1)
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" costs $${parseFloat(r.cost).toFixed(2)}/sqft vs category median $${parseFloat(r.median).toFixed(2)} (${r.category}) — check price basis`,
        detail: { cost: parseFloat(r.cost), category_median: parseFloat(r.median), category: r.category, category_n: r.n },
      }));
    },
  },

  {
    key: 'suspected-slab',
    title: 'Large single-piece "tile" is probably a slab (per-slab convention)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // Slabs are priced per-slab (unit/per_unit) and live under countertops.
      // A single piece >= 25 sqft sitting in a tile category as box/per_sqft
      // is how the Roca 63x126 slabs (and Emser Zambia 47x109) hid.
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, c.slug AS category, pk.sqft_per_box
        ${SKU_FROM}
          AND c.slug IN ('porcelain-tile', 'ceramic-tile', 'natural-stone', 'large-format-tile', 'wood-look-tile')
          AND pk.sqft_per_box >= 25 AND COALESCE(pk.pieces_per_box, 1) = 1
          AND s.sell_by = 'box' AND pr.price_basis = 'per_sqft'
      `, [vendorId]);
      // Missing-piece-count trap: a 26-sqft carton of 17x17 field tiles with
      // pieces_per_box NULL is not a slab. When the variant states a size whose
      // piece area falls well short of the box area, the "single piece" is
      // really a carton (Cavanite II) — skip it. Mirrors applySlabSelling.
      const isRealSlab = (r) => {
        const m = /(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)/.exec(r.variant_name || '');
        if (!m) return true;
        const pieceArea = (parseFloat(m[1]) * parseFloat(m[2])) / 144;
        return !(pieceArea > 0 && pieceArea < parseFloat(r.sqft_per_box) * 0.8);
      };
      return rows.filter(isRealSlab).map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" is a ${parseFloat(r.sqft_per_box).toFixed(1)} sqft single piece in ${r.category} — probably a slab (should be per-slab under countertops)`,
        detail: { category: r.category, sqft_per_box: parseFloat(r.sqft_per_box) },
      }));
    },
  },

  {
    key: 'undercounted-pieces',
    title: 'Single-piece box whose area is a clean multiple of the piece (piece count undercounted)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // A box marked pieces_per_box=1 whose sqft_per_box is a clean integer
      // multiple (2-30) of the single-piece face area really holds that many
      // pieces (BED plank boxes, Daltile Assemble/Delegate). The clean-multiple
      // test is what separates this from area corruption (SlimLite, non-integer
      // 40x ratios). Slabs/mosaics excluded — their name size is thickness/chip,
      // not a face dimension. Mirrors fix-packaging-piececount-accessories-2026-08.mjs.
      const CATS = ['porcelain-tile', 'ceramic-tile', 'wood-look-tile', 'large-format-tile',
        'backsplash-wall', 'engineered-hardwood', 'solid-hardwood', 'laminate', 'lvp-plank', 'lvt-tile'];
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, pk.sqft_per_box AS sf,
               (regexp_match(s.variant_name,'([0-9]+(?:\\.[0-9]+)?)x([0-9]+(?:\\.[0-9]+)?)'))[1]::numeric AS w,
               (regexp_match(s.variant_name,'([0-9]+(?:\\.[0-9]+)?)x([0-9]+(?:\\.[0-9]+)?)'))[2]::numeric AS h
        ${SKU_FROM}
          AND s.sell_by = 'box' AND pk.pieces_per_box = 1 AND pk.sqft_per_box > 0
          AND s.variant_type IS DISTINCT FROM 'accessory'
          AND c.slug = ANY($2)
          AND s.variant_name ~ '[0-9]+(\\.[0-9]+)?x[0-9]+'
      `, [vendorId, CATS]);
      const out = [];
      for (const r of rows) {
        const w = parseFloat(r.w), h = parseFloat(r.h), sf = parseFloat(r.sf);
        if (!(w >= 3 && w <= 130 && h >= 3 && h <= 130)) continue;
        const pieceArea = w * h / 144;
        if (sf < pieceArea * 1.8) continue;
        const pcs = Math.round(sf / pieceArea);
        if (pcs < 2 || pcs > 30) continue;
        if (Math.abs(sf - pcs * pieceArea) > sf * 0.08) continue;
        out.push({
          sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
          summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" is 1 piece/box but ${sf} sqft ≈ ${pcs}× the ${w}x${h} piece — piece count likely ${pcs}`,
          detail: { sqft_per_box: sf, size: `${w}x${h}`, implied_pieces: pcs },
        });
      }
      return out;
    },
  },

  {
    key: 'carton-coverage-per-piece',
    title: 'Box coverage equals a single piece (per-piece area stored as carton sqft)',
    severity: 'error',
    async run(pool, { vendorId }) {
      // The inverse of undercounted-pieces: a box with pieces_per_box > 1 whose
      // sqft_per_box is ~= the area of ONE piece, not pieces × that. This is the
      // MSI 832 per-piece leak (scrapers/msi-unified.js:523-529, healed at
      // :1076-1079) that showed Balboa Amber as "0.987 sqft/box · $2.56 per box"
      // instead of "16.779 · $43.46". Customer-visible: wrong coverage AND wrong
      // per-box price (price × sqft_per_box). Cross-vendor via name-parsed size,
      // same technique as undercounted-pieces. Mosaics/slabs excluded (their name
      // size is chip/thickness, not a face dimension).
      const CATS = ['porcelain-tile', 'ceramic-tile', 'wood-look-tile', 'large-format-tile',
        'backsplash-wall', 'engineered-hardwood', 'solid-hardwood', 'laminate', 'lvp-plank', 'lvt-tile'];
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, pk.sqft_per_box AS sf, pk.pieces_per_box AS pcs,
               (regexp_match(s.variant_name,'([0-9]+(?:\\.[0-9]+)?)x([0-9]+(?:\\.[0-9]+)?)'))[1]::numeric AS w,
               (regexp_match(s.variant_name,'([0-9]+(?:\\.[0-9]+)?)x([0-9]+(?:\\.[0-9]+)?)'))[2]::numeric AS h
        ${SKU_FROM}
          AND s.sell_by = 'box' AND pk.pieces_per_box > 1 AND pk.sqft_per_box > 0
          AND s.variant_type IS DISTINCT FROM 'accessory'
          AND c.slug = ANY($2)
          AND s.variant_name ~ '[0-9]+(\\.[0-9]+)?x[0-9]+'
      `, [vendorId, CATS]);
      const out = [];
      for (const r of rows) {
        const w = parseFloat(r.w), h = parseFloat(r.h), sf = parseFloat(r.sf), pcs = parseInt(r.pcs, 10);
        // Cap at 63": no box-sold tile has a face dimension over ~5ft. A larger
        // number is metric (cm) dims in the name — e.g. WPT Bosco "22.5x119.5" is
        // really 9x48 — or a slab; parsing it as inches invents a giant piece.
        if (!(w >= 3 && w <= 63 && h >= 3 && h <= 63)) continue;
        const pieceArea = w * h / 144;
        const expected = pieceArea * pcs;
        // Leak signature: stored coverage ~= ONE piece (±15%) yet the carton holds
        // several — i.e. sqft_per_box is far below the real carton area.
        if (Math.abs(sf - pieceArea) > 0.15 * pieceArea) continue;
        if (sf >= expected * 0.6) continue;
        out.push({
          sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
          summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" lists ${sf} sqft/box for ${pcs}× the ${w}x${h} piece — coverage should be ~${expected.toFixed(2)} (per-piece area stored as carton)`,
          detail: { sqft_per_box: sf, pieces_per_box: pcs, size: `${w}x${h}`, expected_sqft_per_box: Math.round(expected * 10000) / 10000 },
        });
      }
      return out;
    },
  },

  {
    key: 'field-tile-sold-per-piece',
    title: 'Field tile sold per piece — its "per box" coverage is a single tile (should sell per sqft by the box)',
    severity: 'error',
    async run(pool, { vendorId }) {
      // A rectangular FIELD/subway/plank tile (3x6, 4x12, 12x24 …) priced
      // unit/per_unit whose sqft_per_box equals ONE tile's face area — i.e. the
      // storefront shows ".333 sqft/box" (a single 4x12) and charges the per-sqft
      // price per PIECE, ~3x too high (Bay Blue 4x12 rang up at $16.79/sqft vs
      // $5.59). Field tiles belong on box/per_sqft with real carton coverage.
      // EXCLUDES (legitimately per-piece): mosaics/deco sold per sheet, natural
      // stone (per-piece stone model), trim, and genuine single big slabs/panels.
      const SKIP = 'mosaic|mesh|\\mhex\\M|penny|basket|round|chevron|herring|pinwheel|'
        + 'estrella|floralis|\\mfan\\M|arabesque|picket|3d|ellipse|liner|pencil|'
        + 'bullnose|\\mtrim\\M|\\mcap\\M|corner|chair|quarter|jolly|listello|\\mdot\\M';
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, c.slug AS category, pr.retail_price, pk.sqft_per_box AS sf,
               (regexp_match(COALESCE(s.variant_name,'')||' '||p.name,'([0-9]+(?:\\.[0-9]+)?)x([0-9]+(?:\\.[0-9]+)?)'))[1]::numeric AS w,
               (regexp_match(COALESCE(s.variant_name,'')||' '||p.name,'([0-9]+(?:\\.[0-9]+)?)x([0-9]+(?:\\.[0-9]+)?)'))[2]::numeric AS h
        ${SKU_FROM}
          AND s.sell_by = 'unit' AND pr.price_basis = 'per_unit'
          AND s.variant_type IS DISTINCT FROM 'accessory'
          AND pk.sqft_per_box > 0 AND pk.sqft_per_box < 2.5
          AND c.slug IN ('porcelain-tile','ceramic-tile','wood-look-tile','large-format-tile','backsplash-wall')
          AND (COALESCE(s.variant_name,'')||' '||p.name) ~ '[0-9]+(\\.[0-9]+)?x[0-9]+'
          AND (COALESCE(s.variant_name,'')||' '||p.name) !~* '${SKIP}'
      `, [vendorId]);
      const out = [];
      for (const r of rows) {
        const w = parseFloat(r.w), h = parseFloat(r.h), sf = parseFloat(r.sf);
        if (!(w >= 1 && w <= 24 && h >= 4 && h <= 48)) continue; // a field/subway/plank rectangle
        const nominal = w * h / 144;
        // "per box" is ~one tile: sqft_per_box matches this single tile's face area
        if (Math.abs(sf - nominal) > 0.2 * nominal) continue;
        out.push({
          sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
          summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" sells per piece with a ${sf} sqft "box" (one ${w}x${h} tile) — a field tile should sell per sqft by the carton`,
          detail: { size: `${w}x${h}`, sqft_per_box: sf, category: r.category, retail_price: parseFloat(r.retail_price) },
        });
      }
      return out;
    },
  },

  {
    key: 'placeholder-price',
    title: 'Item has a placeholder price ($0 retail, or the $1.00 sentinel cost) instead of call-for-pricing',
    severity: 'error',
    async run(pool, { vendorId }) {
      // Unpriced items must be call-for-pricing (NO pricing row), never a fake
      // price. Two placeholder tells that reach customers: retail_price = $0 (shows
      // "$0.00" and is purchasable), and the $1.00 sentinel cost on an area-priced
      // covering item — no tile/plank costs exactly $1.00/sqft, so the covering
      // floor turns it into a fake ~$1.99 retail that sells below cost. Fix: delete
      // the pricing row (call-for-pricing) or enter the real price. Trim/accessory
      // ($1 can be legit per_unit) is not flagged by the cost tell.
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, pr.cost, pr.retail_price, pr.price_basis
        ${SKU_FROM}
          AND (
            pr.retail_price = 0
            OR (pr.cost = 1.00 AND pr.price_basis = 'per_sqft')
          )
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" has a placeholder price (cost $${parseFloat(r.cost).toFixed(2)}, retail $${parseFloat(r.retail_price).toFixed(2)}) — should be call-for-pricing or a real price`,
        detail: { cost: parseFloat(r.cost), retail_price: parseFloat(r.retail_price), price_basis: r.price_basis },
      }));
    },
  },

  {
    key: 'sheet-shares-field-price',
    title: 'Per-sheet mosaic/mesh shares a field tile’s exact price (collapsed pricing)',
    severity: 'error',
    async run(pool, { vendorId }) {
      // A per-sheet mosaic/mesh SKU (sold unit/per_unit, covers ~1-2 sqft) should
      // never carry the SAME cost as a plain field tile in the same product — they
      // price on different bases (per sheet vs per sqft). When they match, the
      // sheet inherited the field's per-SF number and is grossly underpriced: AZT
      // Bio Attitude's 1x24 stacked-stone mesh sold at the 8x48 plank's $3.67
      // instead of $18.89/sheet. Trim (bullnose/jolly/liner/pencil/corner) is
      // excluded — per-piece trim priced ~= field per-sqft is legitimate.
      // Perf: the cheap sell_by / price_basis equality filters run FIRST and the
      // (product_id, cost) equi-join collapses to a tiny candidate set BEFORE the
      // expensive multi-alternation regexes run in the outer WHERE. The old form
      // computed is_sheet/is_field regexes over every active priced SKU (~84k) and
      // then self-joined — >120s, which timed out and aborted the ENTIRE nightly
      // audit (so auto-close never ran). Keep the regexes outermost.
      const SHEET_POS = `~* 'mesh|mosaic|\\mhex\\M|stack|ledger|penny|herring|basket'`;
      const SHEET_NEG = `!~* 'bullnose|jolly|liner|pencil|corner|chair|\\mtrim\\M|\\mcap\\M|bull ?nose'`;
      const FIELD_POS = `~ '[0-9]+(\\.[0-9]+)?x[0-9]+'`;
      const FIELD_NEG = `!~* 'mesh|mosaic|\\mhex\\M|stack|ledger|penny|herring|basket|bullnose|jolly|liner|pencil|corner|chair|\\mtrim\\M|\\mcap\\M'`;
      const { rows } = await pool.query(`
        WITH u AS (
          SELECT s.id AS sku_id, s.product_id, v.id AS vendor_id, v.code AS vendor_code,
                 p.name, s.variant_name, pr.cost
          FROM skus s
          JOIN products p ON p.id = s.product_id
          JOIN vendors v ON v.id = p.vendor_id
          JOIN pricing pr ON pr.sku_id = s.id
          WHERE s.status = 'active' AND p.status = 'active' AND s.is_sample IS NOT TRUE
            AND pr.cost > 0 AND s.sell_by = 'unit' AND ($1::uuid IS NULL OR v.id = $1)
        ),
        b AS (
          SELECT s.product_id, s.variant_name AS field_variant, pr.cost
          FROM skus s
          JOIN products p ON p.id = s.product_id
          JOIN pricing pr ON pr.sku_id = s.id
          WHERE s.status = 'active' AND p.status = 'active' AND s.is_sample IS NOT TRUE
            AND pr.cost > 0 AND s.sell_by = 'box' AND pr.price_basis = 'per_sqft'
        ),
        cand AS (
          SELECT u.sku_id, u.product_id, u.vendor_id, u.vendor_code, u.name,
                 u.variant_name, u.cost, b.field_variant
          FROM u JOIN b ON b.product_id = u.product_id AND b.cost = u.cost
        )
        SELECT DISTINCT sku_id, product_id, vendor_id, vendor_code, name, variant_name, cost, field_variant
        FROM cand
        WHERE variant_name ${SHEET_POS} AND variant_name ${SHEET_NEG}
          AND field_variant ${FIELD_POS} AND field_variant ${FIELD_NEG}
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name} — ${r.variant_name}" (a sheet) costs $${parseFloat(r.cost).toFixed(2)}, identical to field tile "${r.field_variant}" — sheet likely inherited the field per-sqft price`,
        detail: { cost: parseFloat(r.cost), sheet: r.variant_name, field: r.field_variant },
      }));
    },
  },

  {
    key: 'missing-roll-width',
    title: 'Roll goods without roll_width_ft (cut math incomplete)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, p.id AS product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, s.variant_name, c.slug AS category
        ${SKU_FROM}
          AND s.sell_by = 'roll'
          AND COALESCE(pk.roll_width_ft, 0) <= 0
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: roll-sold "${r.name}${r.variant_name ? ' — ' + r.variant_name : ''}" has no roll_width_ft`,
        detail: { category: r.category },
      }));
    },
  },

  {
    key: 'image-color-mismatch',
    title: 'Primary image shows a different color (encodes a sibling SKU’s color)',
    severity: 'warn',
    async run(pool, { vendorId }) {
      // Deterministic color-correctness for the two vendors whose image URLs
      // encode a color code (EF Cloudinary, Shaw Widen). A naive "url code !=
      // sku code" check drowns in false positives: both vendors use a merch vs
      // PHOTO style-code offset (EF style 4940 -> photo 4960, all same color),
      // so ~1000 codes "disagree" while the color is right. The false-positive-
      // free signal is a CONFIRMED LEAK: the image's color matches a DIFFERENT
      // active sibling SKU's color in the same product — i.e. it literally shows
      // another color's photo. Reads COALESCE(original_url, url) so it still sees
      // the vendor URL after an image is mirrored to /uploads. Generalizes the
      // per-scraper guards (shaw-data-api.js, enrich-ef-cloudinary.cjs).
      const fnOf = (u) => (u || '').split('/').pop().split('?')[0];
      const EXTRACT = {
        EF: {
          sku: (vs) => { const p = (vs || '').split('-'); return p.length >= 3 ? (p[2] || '').replace(/^0+/, '') : null; },
          url: (u) => { const p = fnOf(u).split('_'); return p.length >= 2 ? (p[1] || '').replace(/^0+/, '') : null; },
        },
        SHAW: {
          sku: (vs) => { const m = String(vs || '').match(/(\d{3})(?!.*\d)/); return m ? m[1] : null; },
          url: (u) => { const m = fnOf(u).match(/_[0]*(\d{3,6})\./); return m ? m[1].slice(-3) : null; },
        },
      };
      const { rows } = await pool.query(`
        SELECT s.id AS sku_id, s.product_id, s.internal_sku, s.vendor_sku, v.code AS vendor_code,
               v.id AS vendor_id, p.name, COALESCE(ma.original_url, ma.url) AS src
        FROM skus s
        JOIN products p ON p.id = s.product_id
        JOIN vendors v ON v.id = p.vendor_id
        JOIN media_assets ma ON ma.sku_id = s.id AND ma.asset_type = 'primary'
        WHERE s.status = 'active' AND p.status = 'active'
          AND v.code IN ('EF', 'SHAW')
          AND COALESCE(ma.original_url, ma.url) ~ '^https?://'
          AND ($1::uuid IS NULL OR v.id = $1)
      `, [vendorId]);

      // Sibling color sets per product (to confirm a leak points at a real sibling).
      const skuColor = new Map();
      const prodColors = new Map();
      for (const r of rows) {
        const c = EXTRACT[r.vendor_code].sku(r.vendor_sku);
        if (!c) continue;
        skuColor.set(r.sku_id, c);
        if (!prodColors.has(r.product_id)) prodColors.set(r.product_id, new Set());
        prodColors.get(r.product_id).add(c);
      }
      const out = [];
      for (const r of rows) {
        const mine = skuColor.get(r.sku_id);
        const urlColor = EXTRACT[r.vendor_code].url(r.src);
        if (!mine || !urlColor || urlColor === mine) continue;
        const sibs = prodColors.get(r.product_id);
        if (!sibs || !sibs.has(urlColor)) continue; // not a sibling => code-offset, not a leak
        out.push({
          sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
          summary: `${r.vendor_code}: "${r.name}" primary image shows color ${urlColor} but this SKU is color ${mine} — image belongs to a sibling`,
          detail: { sku_color: mine, image_color: urlColor, src: r.src },
        });
      }
      return out;
    },
  },

  {
    key: 'image-vision-mismatch',
    title: 'AI vision: primary image color/material does not match the SKU',
    severity: 'warn',
    // Read-only detector: reads the CACHED verdicts in image_vision_checks
    // (populated out-of-band by verify-image-vision.mjs). It does NOT make any
    // OpenAI calls itself. Only confident mismatches (confidence >= 0.7) surface,
    // so a human (or a demote-to-lifestyle_hidden sweep) can hide the wrong
    // primary. The verdict is only a live violation while the checked image is
    // STILL the SKU's primary: once it's demoted out of 'primary' (the fix), the
    // row no longer reproduces and the nightly diff auto-closes it. media_id is
    // the exact row the verdict judged; a null linkage (legacy verdicts) stays
    // conservative and keeps firing.
    async run(pool, { vendorId }) {
      const { rows } = await pool.query(`
        SELECT ivc.sku_id, s.product_id, v.id AS vendor_id, v.code AS vendor_code,
               p.name, ivc.observed_color, ivc.confidence, ivc.note,
               (SELECT sa.value FROM sku_attributes sa JOIN attributes a ON a.id = sa.attribute_id
                  WHERE sa.sku_id = s.id AND a.slug = 'color' LIMIT 1) AS color
        FROM image_vision_checks ivc
        JOIN skus s ON s.id = ivc.sku_id
        JOIN products p ON p.id = s.product_id
        JOIN vendors v ON v.id = p.vendor_id
        WHERE ivc.matched = false AND ivc.confidence >= 0.7
          AND s.status = 'active' AND p.status = 'active'
          AND ($1::uuid IS NULL OR v.id = $1)
          AND (
            ivc.media_id IS NULL
            OR EXISTS (SELECT 1 FROM media_assets ma WHERE ma.id = ivc.media_id AND ma.asset_type = 'primary')
          )
      `, [vendorId]);
      return rows.map(r => ({
        sku_id: r.sku_id, product_id: r.product_id, vendor_id: r.vendor_id,
        summary: `${r.vendor_code}: "${r.name}" primary image looks like ${r.observed_color || 'a different color'} but SKU color is ${r.color || 'unknown'} (vision confidence ${r.confidence})`,
        detail: { sku_color: r.color, observed_color: r.observed_color, confidence: r.confidence, note: r.note },
      }));
    },
  },

  {
    key: 'broken-image',
    title: 'Primary image URL does not resolve',
    severity: 'warn',
    heavy: true, // network-bound; only runs when opts.checkImages
    async run(pool, { vendorId, imageLimit }) {
      const { rows } = await pool.query(`
        SELECT DISTINCT ON (ma.url)
               ma.id AS media_id, ma.url, p.id AS product_id, v.id AS vendor_id,
               v.code AS vendor_code, p.name
        FROM media_assets ma
        JOIN products p ON p.id = ma.product_id
        JOIN vendors v ON v.id = p.vendor_id
        WHERE ma.asset_type = 'primary' AND p.status = 'active'
          AND ma.url ~* '^https?://'
          AND ($1::uuid IS NULL OR v.id = $1)
        ORDER BY ma.url
        ${imageLimit ? 'LIMIT ' + parseInt(imageLimit, 10) : ''}
      `, [vendorId]);

      const CONCURRENCY = 16;
      const violations = [];
      let cursor = 0;
      async function worker() {
        while (cursor < rows.length) {
          const row = rows[cursor++];
          const status = await checkUrl(row.url);
          if (status !== 'ok') {
            violations.push({
              product_id: row.product_id, vendor_id: row.vendor_id,
              discriminator: row.url,
              summary: `${row.vendor_code}: primary image for "${row.name}" is broken (${status}): ${row.url}`,
              detail: { url: row.url, media_id: row.media_id, status },
            });
          }
        }
      }
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      return violations;
    },
  },
];

async function checkUrl(url) {
  // Some feeds store URLs with literal spaces / non-ASCII (5.9K Elysium rows);
  // Node's fetch rejects those outright, which read as "timeout/unreachable"
  // false positives. Encode only clearly-unencoded URLs (a literal space means
  // it isn't %-encoded already, so encodeURI can't double-encode).
  // Decode entity ampersands first (Roca "dolce&amp;vita") \u2014 encodeURI leaves
  // the literal "amp;" and the corrupted path 404s as a false positive.
  if (url.includes('&amp;')) url = url.replace(/&amp;/gi, '&');
  if (/[ \u0080-\uffff]/.test(url)) url = encodeURI(url);
  for (const method of ['HEAD', 'GET']) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(url, {
        method,
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) RomaQualityBot/1.0' },
      });
      clearTimeout(timer);
      if (res.body && method === 'GET') { try { await res.body.cancel(); } catch {} }
      if (res.ok) return 'ok';
      // Some CDNs reject HEAD — retry with GET before flagging.
      if (method === 'GET') return `http ${res.status}`;
      if (res.status !== 405 && res.status !== 403 && res.status !== 400) return `http ${res.status}`;
    } catch (err) {
      if (method === 'GET') return err.name === 'AbortError' ? 'timeout' : 'unreachable';
    }
  }
  return 'ok';
}
