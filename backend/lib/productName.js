// Canonical product-name composition — the SINGLE source of truth (backend copy)
// for how a SKU is titled. This is an EXACT port of fullProductName() and its
// helpers from frontend/storefront.jsx (the PDP title builder), so a line item
// on any document, email, or staff screen reads identically to the storefront
// product-detail page. See [[line-item-display]].
//
// Keep this in lock-step with the storefront.jsx originals:
//   formatCarpetValue / formatSizeDim / formatVariantName / _CATEGORY_SUFFIX_MAP /
//   appendTypeSuffix / stripTypeSuffix / fullProductName
//
// Input shape (mirrors the /api/storefront/skus/:id response the PDP consumes):
//   { product_name, collection, variant_name, variant_type, accessory_label,
//     category_name, format_label, vendor_code, vendor_name, sell_by,
//     attributes: [{ slug, value }, ...] }   // color, size, finish, pattern,
//                                             // product_line, brand, sub_line,
//                                             // overall_length
// All fields optional; the function degrades gracefully when data is missing.

// ---- Stored-name de-duplication -------------------------------------------
// Many vendor feeds bake the collection into products.name AND repeat it inside
// the raw color, producing redundant titles:
//   col "B&W Marble"       name "B&W Marble B&W Breach"                        → "B&W Marble Breach"
//   col "Ledger Panels"    name "Ledger Panels Autumn Ledger"                  → "Ledger Panels Autumn"
//   col "Calacatta Dorado" name "Calacatta Dorado Malaysia Calacatta Dorado M" → "Calacatta Dorado Malaysia M"
//   (any vendor)           name "American Olean Botticino Matte Matte"         → "American Olean Botticino Matte"
// The rules only ever remove tokens that duplicate the collection or an adjacent
// word, so a legitimately-repeating name ("Blanc du Blanc") is left intact.
// Used by the storefront title builder (defensive net), the one-time backfill,
// and the shared scraper upsertProduct() so re-imports don't re-introduce echoes.
function _dedupTok(tok) { return tok.toLowerCase().replace(/[.,]+$/, ''); }

function collapseAdjacentDupWords(tokens) {
  const out = [];
  for (const t of tokens) {
    // Collapse repeated words AND repeated alphanumeric codes ("Matte Matte",
    // EF "SP250 SP250", Shaw "Xv816 XV816"). Purely numeric tokens ("Slu 50 50
    // Bags") are distinct values, not a typo-style repeat — keep those.
    if (out.length && !/^[\d.,/]+$/.test(t) && _dedupTok(out[out.length - 1]) === _dedupTok(t)) continue;
    out.push(t);
  }
  return out;
}

// ---- Seam de-duplication ---------------------------------------------------
// Composed titles join independent segments (collection + name, base name +
// accessory label, name + variant). When the earlier segment's trailing words
// repeat at the start of the later one — collection "TOP BATH (R) Aqua Bath" +
// name "Aqua Bath Ring", collection "Tarkett VCT Premium Solid" + name "Solid
// White", base "37\" Vanity Top & Bowl Kit" + label "Vanity Top & Bowl Kit —
// Boulder" — drop the duplicated run from the later segment. Comparison is
// case/punctuation-insensitive; a run is only trimmed when it carries a real
// word or a dimension (never just units/stopwords/numerals), so "9 1/4 in x"
// style measurement tails are never touched.
const _seamTok = (t) => t.toLowerCase().replace(/["″”'’]/g, '').replace(/×/g, 'x').replace(/^[.,;:()]+|[.,;:()]+$/g, '');
function trimSeamOverlap(prev, next, strictSingle = false, maxRun = 6) {
  if (!prev || !next) return next;
  const pT = String(prev).trim().split(/\s+/);
  const nT = String(next).trim().split(/\s+/);
  for (let k = Math.min(pT.length, nT.length, maxRun); k >= 1; k--) {
    let hit = true;
    for (let i = 0; i < k; i++) {
      if (_seamTok(pT[pT.length - k + i]) !== _seamTok(nT[i])) { hit = false; break; }
    }
    if (!hit) continue;
    const run = nT.slice(0, k).map(_seamTok);
    if (!run.some(t => /[a-z]{3,}/.test(t) || /\d+x\d+/.test(t))) return next;
    let rest = nT.slice(k).join(' ').replace(/^[\s—–-]+/, '');
    // Compound-noun guard for accessory labels (strictSingle): a one-word
    // overlap may be half of a type name ("East End" + "End Cap") — only trim
    // it when what remains opens with a non-letter ("Trim (3\"x12\")" → the
    // size), never when it would decapitate a word phrase ("End Cap" → "Cap").
    if (strictSingle && k === 1 && /^[a-z]/i.test(rest)) return next;
    // The trimmed run may have carried an opening paren ("Name (Name 60x120
    // ...)"), stranding its closer — with no opener left, any ")" is an orphan.
    if (!rest.includes('(')) rest = rest.replace(/\)/g, '').replace(/\s{2,}/g, ' ').trim();
    return rest;
  }
  return next;
}

function dedupeStoredName(collection, name) {
  if (!name || typeof name !== 'string') return name;
  // Parenthetical echo: "(White)" after "Marin Pearl White", "(Multifios
  // Breton)" after "Multifios Breton" — a parenthetical whose every word
  // already appears elsewhere in the name adds nothing. "(R)" marks and
  // genuinely informative parentheticals share no/extra tokens and survive.
  name = name.replace(/\s*\(([^()]+)\)/g, (m, inner) => {
    const outside = name.replace(m, ' ').toLowerCase();
    const outToks = new Set(outside.split(/[^a-z0-9.″"']+/).filter(Boolean));
    const inToks = inner.toLowerCase().split(/[^a-z0-9.″"']+/).filter(Boolean);
    return (inToks.length && inToks.every(t => outToks.has(t))) ? '' : m;
  }).replace(/\s{2,}/g, ' ').trim();
  const col = (collection || '').trim();
  const colToks = col.split(/\s+/).filter(Boolean);
  const nC = colToks.length;
  const colN = colToks.map(_dedupTok);
  // Alternation collections ("Chevron & Herringbone", "Backsplash & Wall") name two
  // options; the color's leading token ("Chevron Blue" vs "Herringbone Blue") is a
  // meaningful selector, not a redundant echo. Leave these entirely untouched — even
  // adjacent-word collapse would merge the collection's trailing option with a color
  // that repeats it ("...Herringbone Herringbone Blue"), erasing the distinction. A
  // standalone "&"/"and" token marks alternation; an ampersand *inside* a token
  // ("B&W") does not, so "B&W Marble" is still de-duped.
  const isAlternation = colN.some(t => t === '&' || t === 'and');
  if (isAlternation) return name.trim().replace(/\s+/g, ' ');

  let toks = collapseAdjacentDupWords(name.trim().split(/\s+/).filter(Boolean));
  if (!col) return toks.join(' ');
  // Only treat the tail as "color" when the name begins with the full collection
  if (toks.length <= nC) return toks.join(' ');
  for (let i = 0; i < nC; i++) if (_dedupTok(toks[i]) !== colN[i]) return toks.join(' ');
  let rest = toks.slice(nC);
  // (1) leading positional echo of the collection (e.g. "B&W" in "B&W Breach")
  {
    let a = 0;
    while (a < rest.length && a < colN.length && _dedupTok(rest[a]) === colN[a]) a++;
    if (a > 0) rest = rest.slice(a);
  }
  // (2) interior repeat of the ENTIRE collection later in the name — e.g.
  //     "River Malaysia River White" → "River Malaysia White", "Alaska NG Alaska
  //     Grey" → "Alaska NG Grey". Safe even for single-token collections because
  //     only a full repeat of the whole collection string is removed (never a lone
  //     token that might be part of a compound color).
  {
    const rn = rest.map(_dedupTok);
    let s = 0;
    while (s + nC <= rn.length) {
      let hit = true;
      for (let k = 0; k < nC; k++) if (rn[s + k] !== colN[k]) { hit = false; break; }
      if (hit) { rest.splice(s, nC); rn.splice(s, nC); } else s++;
    }
  }
  // (3) trailing echo of the collection's leading token (appended category word,
  //     e.g. "Ledger", "Slate", "Large"). Restricted to the first token to avoid
  //     stripping common trailing color words ("...Wood", "...Stone").
  while (rest.length && _dedupTok(rest[rest.length - 1]) === colN[0]) rest.pop();
  // Preserve the name's ORIGINAL casing for the collection-prefix tokens (don't
  // re-case to the collection's casing — that would turn "Colorfast X" into
  // "COLORFAST X"). Only the redundant tokens are removed.
  const out = collapseAdjacentDupWords(toks.slice(0, nC).concat(rest)).join(' ').trim();
  return out || col;
}

function formatCarpetValue(val) {
  if (!val || typeof val !== 'string') return val;
  // Fiber format: "PILE 100 NYLON" → "100% Nylon"
  const fiberMatch = val.match(/^(?:PILE\s+)?(\d+)\s+(.+)$/i);
  if (fiberMatch && /^[A-Z0-9\s]+$/.test(val) && /NYLON|POLYESTER|PET|OLEFIN|WOOL|TRIEXTA|POLYPROPYLENE/i.test(val)) {
    const fiber = fiberMatch[2].trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
      .replace(/\bPet\b/g, 'PET Polyester').replace(/\bBcf\b/g, 'BCF');
    return fiberMatch[1] + '% ' + fiber;
  }
  // Title-case ALL-CAPS EDI values
  if (val === val.toUpperCase() && val.length > 2) {
    return val.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
      .replace(/\b(That|It|Don|Can|Won|Isn|Ain|Couldn|Wouldn|Shouldn|Didn|Wasn|Weren|Hasn|Haven|Let|What|Who|Where|There|Here) (S|T|Re|Ve|Ll|D|M)\b/g, (m, w, c) => w + "'" + c.toLowerCase())
      .replace(/\bBcf\b/g, 'BCF').replace(/\bPet\b/g, 'PET')
      .replace(/\bSd\b/g, 'SD').replace(/\bP\.e\.t\b/gi, 'PET')
      .replace(/\bIii\b/g, 'III').replace(/\bIi\b/g, 'II').replace(/\bIv\b/g, 'IV')
      .replace(/\bViii\b/g, 'VIII').replace(/\bVii\b/g, 'VII').replace(/\bVi\b/g, 'VI');
  }
  return val;
}

function formatSizeDim(val) {
  if (!val || typeof val !== 'string') return val;
  if (/^PATTERN$/i.test(val)) return 'Pattern';
  const isFeet = /FT$/i.test(val);
  const isEZ = /EZ$/i.test(val);
  const cleaned = val.replace(/\s*(EZ|FT)\s*$/gi, '').trim();
  // ["″]? after each dimension so inch-mark sizes ("4\" x 4\"", Patricio Tile) render
  // as "4″ × 4″" instead of falling through to the raw carpet-value fallback.
  const m = cleaned.match(/^(\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?)\s*["″]?\s*[xX×]\s*(\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?)\s*["″]?(.*)$/);
  if (!m) return formatCarpetValue(val);
  let d1 = m[1].replace(/\.00$/, ''), d2 = m[2].replace(/\.00$/, '');
  const suffix = (m[3] || '').trim();
  const unit = isFeet ? '′' : '″';
  return d1 + unit + ' × ' + d2 + unit + (suffix ? ' ' + suffix : '') + (isEZ ? ' Mosaic' : '');
}

function formatVariantName(name) {
  if (!name) return '';
  // Already cased (has a lowercase letter) and multi-word → leave as-is. An
  // ALL-CAPS multi-word name ("PATH 24x47") is NOT clean — fall through so it
  // gets title-cased to "Path 24x47".
  if (/[a-z]/.test(name) && name.includes(' ')) return name;
  // Protect fraction slashes (e.g. "4-1/2") from the "/" split below
  const parts = name.replace(/(\d)\/(\d)/g, '$1⁄$2').split(/\s*\/\s*/);
  return parts.map(part => {
    // Restore fraction slashes
    let formatted = part.replace(/(\d)⁄(\d)/g, '$1/$2');
    // Replace hyphens with spaces
    formatted = formatted.replace(/-/g, ' ');
    // Restore fraction patterns: "7 3 16" → "7-3/16" (number space number space number)
    formatted = formatted.replace(/(\d+)\s(\d+)\s(\d+)/g, '$1-$2/$3');
    // Restore dimension "x" lowercase
    formatted = formatted.replace(/\bX\b/g, 'x');
    // Title case each word (uppercase first letter, lowercase the rest so
    // ALL-CAPS colors like "PATH" become "Path", not "PATH")
    formatted = formatted.replace(/\b\w+/g, w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    // Keep "x" lowercase between dimensions
    formatted = formatted.replace(/(\d)\s*X\s*(\d)/g, '$1 x $2');
    return formatted.trim();
  }).join(' — ');
}

const _CATEGORY_SUFFIX_MAP = {
  'engineered hardwood':'Engineered Hardwood','solid hardwood':'Solid Hardwood',
  'hardwood':'Hardwood','waterproof wood':'Waterproof Wood',
  'porcelain tile':'Porcelain Tile','ceramic tile':'Ceramic Tile','mosaic tile':'Mosaic Tile',
  'natural stone':'Natural Stone Tile','backsplash tile':'Backsplash Tile',
  'backsplash & wall tile':'Wall Tile','decorative tile':'Decorative Tile',
  'pool tile':'Pool Tile','wood look tile':'Wood Look Tile',
  'large format tile':'Large Format Tile','fluted tile':'Fluted Tile',
  'commercial tile':'Commercial Tile',
  'porcelain slabs':'Porcelain Slab',
  'quartz countertops':'Quartz Countertop','quartz':'Quartz Countertop',
  'granite countertops':'Granite Countertop','quartzite countertops':'Quartzite Countertop',
  'marble countertops':'Marble Countertop','soapstone countertops':'Soapstone Countertop',
  'prefabricated countertops':'Prefabricated Countertop','countertops':'Countertop',
  'lvp (plank)':'Luxury Vinyl Plank','lvp':'Luxury Vinyl Plank',
  'lvt (tile)':'Luxury Vinyl Tile','lvt':'Luxury Vinyl Tile',
  'luxury vinyl':'Luxury Vinyl','spc':'SPC Vinyl','wpc':'WPC Vinyl',
  'laminate':'Laminate','laminate flooring':'Laminate',
  'carpet':'Carpet','carpet tile':'Carpet Tile',
  'rubber flooring':'Rubber Flooring','artificial turf':'Artificial Turf',
  'vanity':'Vanity','vanity tops':'Vanity Top','vanities':'Vanity',
  'faucets':'Faucet','bathroom faucets':'Faucet','kitchen faucets':'Faucet',
  'mirrors':'Mirror','sinks':'Sink','kitchen sinks':'Sink','bathroom sinks':'Sink',
  'shower systems':'Shower System',
  'transitions & moldings':'Molding','transitions':'Molding','moldings':'Molding',
  'moulding':'Molding','wall base':'Wall Base','underlayment':'Underlayment',
  'stair treads & nosing':'Stair Tread',
  'hardscaping':'Paver','pavers':'Paver','stacked stone':'Stacked Stone',
  'sheet vinyl':'Sheet Vinyl','vct':'VCT','vbt':'VBT',
};

function appendTypeSuffix(text, categoryName) {
  if (!categoryName) return text;
  const suffix = _CATEGORY_SUFFIX_MAP[categoryName.toLowerCase().trim()];
  if (!suffix) return text;
  const lower = text.toLowerCase();
  const words = suffix.toLowerCase().split(/\s+/);
  if (lower.includes(suffix.toLowerCase())) return text;
  if (words.length > 1 && words.every(w => lower.includes(w))) return text;
  // If the primary keyword (e.g. "Mosaic", "Hardwood") already appears in the
  // name — including plural ("Bianco Carrara Mosaics") — skip
  if (words.length > 0 && new RegExp('\\b' + words[0] + 's?\\b', 'i').test(text)) return text;
  // "X Slab" under a countertop/slab category — 'Slab' already says it
  if (/\bslabs?\b/i.test(text) && /countertop|slab/i.test(suffix)) return text;
  return text + ' ' + suffix;
}

function stripTypeSuffix(text, categoryName) {
  if (!categoryName) return text;
  const suffix = _CATEGORY_SUFFIX_MAP[categoryName.toLowerCase().trim()];
  if (!suffix) return text;
  const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('\\s+' + escaped + '\\s*$', 'i');
  return text.replace(re, '').trim();
}

export { collapseAdjacentDupWords, dedupeStoredName };

export function fullProductName(sku) {
  const rawName = sku.product_name || '';
  const col = sku.collection || '';
  // Defensive net: strip any collection/token echo still baked into the stored
  // product_name (belt-and-suspenders alongside the DB backfill). See dedupeStoredName.
  let name = formatCarpetValue(dedupeStoredName(col, rawName));

  // Accessories: show "Collection Color — Accessory Type" (e.g., "Prime 3 — End Cap, 8'")
  if (sku.variant_type === 'accessory') {
    let baseName = name;
    // Strip category suffix from display_name (e.g., "Prime 3 Engineered Hardwood" → "Prime 3")
    baseName = stripTypeSuffix(baseName, sku.category_name);
    const label = sku.accessory_label || sku.variant_name || '';
    // Label echo: every word of the label already lives in the product name
    // ("River Rock Vessel Sink" — label "River Rock") — appending it doubles
    // the title. Keep the full stored name instead (incl. its type suffix).
    if (label) {
      const nameToks = new Set(name.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean));
      const labToks = label.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);
      if (labToks.length && labToks.every(t => nameToks.has(t))) return name;
    }
    // A label that LEADS with the base name's trailing words re-appends them
    // ("37\" Vanity Top & Bowl Kit" + "Vanity Top & Bowl Kit — Boulder") —
    // keep only the part that adds information. strictSingle: see the
    // compound-noun guard ("East End" + "End Cap" stays intact).
    const trimmedLabel = label ? trimSeamOverlap(baseName, label, true) : label;
    return trimmedLabel ? baseName + ' — ' + trimmedLabel : baseName;
  }

  // Strip leading size prefix from product name (e.g. "12x24r Marble Onice Supreme Marfil" → "Marble Onice Supreme Marfil")
  name = name.replace(/^\d+\s*[xX×]\s*\d+\w?\s+/, '');
  // Strip trailing category suffix so we can re-append it at the very end,
  // after variant/size info (avoids "Acqua Ceramic Tile 24x24" → want "Acqua 24x24 Ceramic Tile")
  name = stripTypeSuffix(name, sku.category_name);

  // Append format label (e.g. "4x8", "Hex", "Rombo") for format-grouped products.
  // For construction formats (Engineered/Solid) the word already lives in the
  // category suffix ("Engineered Hardwood"/"Solid Hardwood"), so drop a redundant
  // trailing "(Solid)"/"(Engineered)" from the name and skip the append to avoid
  // "... Solid Solid Hardwood".
  if (sku.format_label) {
    name = name.replace(/\s*\((?:solid|engineered)\)\s*$/i, '').trim();
    const catLower = (sku.category_name || '').toLowerCase();
    const fl = sku.format_label.toLowerCase();
    // Skip the append when the format word is already in the category suffix
    // ("Engineered Hardwood") or already ends the product name (grouped
    // products named e.g. "Modern Elegance Plank" → avoid "Plank Plank").
    if (!catLower.includes(fl) && !name.toLowerCase().endsWith(fl)) {
      name = name + ' ' + sku.format_label;
    }
  }

  // Vendors that use collection as a browsing taxonomy (not a product-line prefix)
  // e.g. Bellezza's "Marble Look", "Concrete & Industrial" are grouping concepts, not product names
  const TAXONOMY_COLLECTION_VENDORS = new Set(['BLZ']);
  const TAXONOMY_COLLECTION_VENDOR_NAMES = new Set(['BELLEZZA CERAMICA']);
  // Some vendors file accessories under a generic bucket "collection" that just
  // repeats the category and shares no identity with the product name (Genuine
  // Materials' "Sink Collection" over "Rectangular White Ceramic Undermount Sink").
  // Prefixing it both doubles the title and — because the bucket contains the
  // category keyword "Sink" — suppresses the appendTypeSuffix re-add, yielding
  // "Sink Collection Rectangular White Ceramic Undermount". Treat these bucket
  // names as taxonomy so the title is just the product name (+ type suffix).
  // "Terrazzo In-Stock" is a pricelist-section label whose "In-Stock" words
  // defeat the token-echo check (names already say "… Terrazzo Tile").
  const TAXONOMY_COLLECTION_NAMES = new Set(['sink collection', 'terrazzo in-stock']);
  const skipCollectionInTitle = TAXONOMY_COLLECTION_VENDORS.has((sku.vendor_code || '').toUpperCase())
    || TAXONOMY_COLLECTION_VENDOR_NAMES.has((sku.vendor_name || '').toUpperCase())
    || TAXONOMY_COLLECTION_NAMES.has((col || '').toLowerCase().trim());

  // If collection name appears inside product name, remove it to avoid repetition
  // e.g. name="Marble Onice Supreme Marfil", col="Onice Supreme" → "Marble Marfil"
  let showCollection = '';
  if (col && name && !skipCollectionInTitle) {
    const colLower = col.toLowerCase();
    const nameLower = name.toLowerCase();
    if (colLower === nameLower) {
      // Collection is identical to product name — skip to avoid "Blockade II Blockade II"
      showCollection = '';
    } else if (colLower.startsWith(nameLower + ' ') || colLower.startsWith(nameLower + '-')) {
      // Collection is a superset of product name (e.g., col="Engineered White", name="Engineered")
      // Use collection as the canonical name to avoid "Engineered White Engineered"
      name = col;
      showCollection = '';
    } else if (nameLower.startsWith(colLower + ' ') || nameLower.startsWith(colLower + '-')) {
      // Product name starts with collection — skip collection display, keep full name
      showCollection = '';
    } else if (nameLower.includes(' ' + colLower + ' ') || nameLower.endsWith(' ' + colLower)) {
      // Collection name embedded in middle/end of product name — skip collection display
      showCollection = '';
    } else if ((() => {
      // Reordered echo: every word of the collection already appears in the
      // product name ("Bubble Pebble 3D" vs "Green 3D Bubble Pebble Mosaic"),
      // just not as one contiguous substring — prefixing the collection would
      // double the title. Whole-word tokens only ("Arena" never matches
      // "Arenas"); "&"/"and" don't count as content words.
      const nameToks = new Set(nameLower.split(/[^a-z0-9']+/).filter(Boolean));
      const colToks = colLower.split(/[^a-z0-9']+/).filter(t => t && t !== 'and');
      return colToks.length > 0 && colToks.every(t => nameToks.has(t));
    })()) {
      showCollection = '';
    } else if ((() => {
      // Format-suffixed collection echo: collection and name share their
      // leading word(s) and the collection's ONLY other words are format
      // words — "Icon Mosaics" + "Icon Black", "Aequa Pavers" + "Aequa
      // Castor", "Anthea Stacked Stone" + "Anthea Dark". Scrapers split one
      // vendor series into per-format collections by suffixing the format
      // word, so prefixing the collection would double the series name
      // ("Icon Mosaics Icon Black 2x2"). The format still surfaces via the
      // variant/category suffix, so skip the prefix. A collection whose
      // extra words carry identity ("Natural Gold" vs "Natural Stone Ledger
      // Panel") is left untouched.
      const FORMAT_WORDS = new Set(['mosaic', 'mosaics', 'tile', 'tiles', 'paver', 'pavers',
        'slab', 'slabs', 'plank', 'planks', 'panel', 'panels', 'stacked', 'stone',
        'ledger', 'wall', 'pebbles']);
      const nToks = nameLower.split(/[^a-z0-9']+/).filter(Boolean);
      const cToks = colLower.split(/[^a-z0-9']+/).filter(Boolean);
      let k = 0;
      while (k < nToks.length && k < cToks.length && nToks[k] === cToks[k]) k++;
      return k > 0 && cToks.slice(k).every(t => FORMAT_WORDS.has(t));
    })()) {
      showCollection = '';
    } else if (/\b(series|collection|edition)\b/i.test(name)) {
      // Product name is self-identifying (e.g. "Bohol Series", "Carrara Collection")
      // Skip the broader collection/category prefix to avoid "Pool Tile Bohol Series"
      // Include the Color attribute so the title reflects which color variant is shown
      // e.g. "Hex Series — Black Matte", "Joya Series — Verde"
      showCollection = '';
      const colorAttr = (sku.attributes || []).find(a => a.slug === 'color');
      const _earlyResult = colorAttr && colorAttr.value ? name + ' — ' + colorAttr.value : name;
      return appendTypeSuffix(_earlyResult, sku.category_name);
    } else {
      // collection = "Brand - Name" where product name equals the suffix
      // → show brand only as prefix to avoid "Provenza - Affinity Affinity Mellow"
      const dashIdx = col.indexOf(' - ');
      if (dashIdx > 0) {
        const suffix = col.slice(dashIdx + 3).toLowerCase().trim();
        if (nameLower === suffix || nameLower.startsWith(suffix + ' ') || nameLower.startsWith(suffix + '-')) {
          // Product name starts with or equals the collection suffix — show brand only
          showCollection = col.slice(0, dashIdx);
        } else {
          showCollection = col;
        }
      } else {
        showCollection = col;
      }
    }
  }

  // Build variant display: skip if it duplicates or is already inside product_name
  // Normalize hyphens → spaces so slug-style variant names ("calacatta-gold")
  // match space-separated product names ("Calacatta Gold") during dedup.
  let variant = null;
  if (sku.variant_name) {
    const vLower = sku.variant_name.toLowerCase().trim();
    const vNorm = vLower.replace(/-/g, ' ');
    const pLower = rawName.toLowerCase();
    const nLower = name.toLowerCase();
    if (vNorm === pLower || vNorm === nLower || vNorm === pLower.replace(/-/g, ' ') || vNorm === nLower.replace(/-/g, ' ')) {
      // variant_name is identical to product_name (modulo hyphens/case). Hyphens are
      // normalized on BOTH sides so a name carrying a hyphenated measure ("3-7/8\"")
      // still matches an identical variant (ET "Victorian Base 3-7/8\" (16 LF)").
      variant = null;
    } else if (vNorm.startsWith(pLower + ' ') || vLower.startsWith(pLower + ',') || vLower.startsWith(pLower + '-')) {
      // variant_name starts with product_name + separator → strip prefix, keep the rest
      const suffix = sku.variant_name.replace(new RegExp('^' + rawName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s,\\-]+', 'i'), '').trim();
      variant = suffix ? formatVariantName(suffix) : null;
    } else if (nLower !== pLower && (vNorm.startsWith(nLower + ' ') || vLower.startsWith(nLower + ',') || vLower.startsWith(nLower + '-'))) {
      // variant_name starts with stripped name (sans type suffix) → strip that prefix
      const suffix = sku.variant_name.replace(new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s,\\-]+', 'i'), '').trim();
      variant = suffix ? formatVariantName(suffix) : null;
    } else if (pLower.startsWith(vNorm + ' ') || pLower === vNorm) {
      // product_name already contains variant info
      variant = null;
    } else if (vNorm.length > 2 && (nLower.includes(' ' + vNorm + ' ') || nLower.endsWith(' ' + vNorm) || nLower.startsWith(vNorm + ' '))) {
      // variant_name is a word/phrase already present in product name (e.g. color embedded)
      variant = null;
    } else if (vNorm.length > 2 && (() => {
      // Display-formatted echo: a stored line name that is ALREADY a composed
      // title carries the variant with display punctuation — "24″ × 48″, Corda,
      // Matte" vs variant "24x48 Corda, Matte", or "Color-Coated Aluminum" vs
      // the hyphen-normalized "color coated aluminum" — which defeats every raw
      // comparison above and prints the variant twice on documents. Compare
      // with inch marks/×/commas/hyphens normalized and digit dimensions
      // collapsed ("24 x 48" → "24x48"), space-padded so words only match on
      // boundaries ("Red" never matches inside "Redwood").
      const norm = (s) => (' ' + String(s).toLowerCase()
        .replace(/["″”'’]/g, '')
        .replace(/×/g, 'x')
        .replace(/[-,./]+/g, ' ')
        .replace(/(\d)\s*x\s*(\d)/g, '$1x$2')
        .replace(/\s+/g, ' ').trim() + ' ');
      const v = norm(vNorm);
      return norm(nLower).includes(v) || norm(pLower).includes(v);
    })()) {
      variant = null;
    } else if (vNorm.length > 2 && (() => {
      // Reordered token echo across name/variant, compared as punctuation-
      // insensitive content-token sets (words of 3+ letters, plus any token
      // carrying a digit — sizes/thicknesses are content, so "Matte · 2 cm"
      // never collapses to just "matte"): a variant whose every token already
      // lives in the name adds nothing (MSI "White Glossy 2x4" + "2x4 Glossy"
      // → dropped); a variant carrying every name token AND more sheds the
      // shared words and keeps only its additions (SA "Platinum Hex unglazed"
      // + "Platinum Hex 2in unglazed (12.7x11)" → "2in (12.7x11)").
      const tokSet = (s) => new Set(String(s).toLowerCase()
        .replace(/["″”'’]/g, '').replace(/×/g, 'x').replace(/[-,./()]+/g, ' ')
        .replace(/(\d)\s*x\s*(\d)/g, '$1x$2')
        .split(/\s+/).filter(t => /[a-z]{3,}/.test(t) || /\d/.test(t)));
      const vT = tokSet(vNorm), nT = tokSet(nLower);
      if (vT.size && [...vT].every(t => nT.has(t))) { variant = null; return true; }
      if (nT.size && vT.size > nT.size && [...nT].every(t => vT.has(t))) {
        const keep = sku.variant_name.split(/\s+/).filter(w => {
          const wn = w.toLowerCase().replace(/["″”'’]/g, '').replace(/[-,./()·]+/g, '');
          return !(/[a-z]{3,}/.test(wn) && nT.has(wn));
        });
        const rest = keep.join(' ').replace(/^[\s.,;:·—–-]+|[\s.,;:·—–-]+$/g, '');
        variant = rest ? formatVariantName(rest) : null;
        return true;
      }
      return false;
    })()) {
      // variant resolved inside the check above
    } else {
      variant = formatVariantName(sku.variant_name);
    }
    // The collection shows as the title prefix, so a variant repeating it prints the
    // value twice (EMS "Winter Frost" + "Winter Frost 12x12"; ELS "Stainless Steel
    // Sinks" + "Stainless Steel"; EMS "Black Silk" + "Black Silk"). Strip the shown
    // collection from the variant the same way the product name is stripped.
    if (variant && showCollection) {
      const cLow = showCollection.toLowerCase();
      const cNorm = cLow.replace(/-/g, ' ');
      const vl = variant.toLowerCase();
      const vlN = vl.replace(/-/g, ' ');
      // When the variant IS the full color and the collection is only a prefix of it
      // (collection "Calacata" / color "Calacata Oro"), stripping would truncate the
      // color to a fragment and defeat the size-supplement path — leave it be.
      const _colorVal = (sku.attributes || []).find(a => a.slug === 'color');
      const variantEqColor = _colorVal && _colorVal.value && vl === _colorVal.value.toLowerCase();
      if (vl === cLow || vlN === cNorm) {
        variant = null;
      } else if (!variantEqColor && (vlN.startsWith(cNorm + ' ') || vl.startsWith(cLow + ',') || vl.startsWith(cLow + '-'))) {
        const suffix = variant.replace(new RegExp('^' + cLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s,\\-]+', 'i'), '').trim();
        variant = suffix ? formatVariantName(suffix) : null;
      } else if (cNorm.length > 3 && cNorm.startsWith(vlN + ' ')) {
        variant = null;
      }
    }
    // Strip duplicate color from compound variants when it's already in product name.
    // The color can lead ("Beige, 24x48, Cobblestone" → "24x48, Cobblestone") or — e.g.
    // MSI's "12x24 Matte, Praia Crema" — trail the size/finish. Drop the duplicate
    // segment from whichever end it sits so the color isn't printed twice
    // ("Praia Crema 12″ × 24″, Matte, Praia Crema Porcelain Tile").
    if (variant) {
      let cParts = variant.split(',').map(p => p.trim()).filter(Boolean);
      const origLen = cParts.length;
      const segDupesName = (seg) => {
        const s = seg.toLowerCase();
        return s.length > 1 && (nLower === s || nLower.endsWith(' ' + s) || nLower.startsWith(s + ' ') || nLower.includes(' ' + s + ' '));
      };
      if (cParts.length > 1 && segDupesName(cParts[0])) cParts = cParts.slice(1);
      if (cParts.length > 1 && segDupesName(cParts[cParts.length - 1])) cParts = cParts.slice(0, -1);
      // A color/pattern baked mid-variant is stripped when the segment is the ENTIRE
      // product name (MSI "24x48 Matte, Praia Crema, 8.1mm") OR the name's trailing
      // word(s) (Daltile "Bee Hive Medley Cube Negative" + "…, Cube Negative, Hexagon").
      // The name's tail is constant across its SKUs, so dropping it can't collapse two
      // variants — whereas a mid-of-name fragment match would (Daltile "Sand and Stone"
      // uses Sand/Stone as per-SKU segments, and its names end in Basin/Tundra/etc).
      if (cParts.length > 2) cParts = cParts.filter((seg, i) => {
        if (i === 0 || i === cParts.length - 1) return true;
        const sl = seg.toLowerCase();
        return sl !== nLower && !nLower.endsWith(' ' + sl);
      });
      // Only rebuild when a segment was dropped — otherwise leave the variant
      // untouched so commas inside a value ("Boxes of 2,000pcs") aren't re-spaced.
      if (cParts.length !== origLen) variant = cParts.join(', ') || null;
      if (variant) {
        const lastNameWord = nLower.split(/\s+/).pop();
        const firstVarWord = variant.split(/[\s,]+/)[0].toLowerCase();
        if (lastNameWord.length > 2 && firstVarWord === lastNameWord) {
          variant = variant.replace(/^\S+[\s,]*/, '').trim() || null;
        }
      }
    }
    // A comma segment that is a bare prefix of its richer neighbor prints the
    // value twice (BED "24x48, Matte, Matte - R11" → "24x48, Matte - R11").
    if (variant && variant.includes(',')) {
      const segs = variant.split(',').map(p => p.trim()).filter(Boolean);
      const kept = segs.filter((seg, i) => {
        const nx = segs[i + 1];
        return !(nx && (nx.toLowerCase() === seg.toLowerCase() || nx.toLowerCase().startsWith(seg.toLowerCase() + ' ')));
      });
      if (kept.length !== segs.length) variant = kept.join(', ') || null;
    }
    // Leading-run echo: leading variant words that already appear in the name
    // or shown collection add nothing ("Calacatta Gold Deep Beveled Subway
    // Mosaic" + "Deep Beveled · Honed" → "Honed"). Only whole words of 3+
    // letters are dropped — a dimension or a new word stops the run. A
    // SINGLE-word drop needs its own evidence of being a list echo (trailing
    // comma, or a bare separator following): a lone shared word may be half a
    // compound color ("Top Sail" under "(Glazed Top Edge)") and must survive.
    if (variant) {
      const present = new Set((nLower + ' ' + (showCollection || '').toLowerCase())
        .replace(/["″”'’]/g, '').split(/[^a-z0-9']+/).filter(Boolean));
      const vToks = variant.split(/\s+/);
      let drop = 0, dropped = 0, lastDropped = '';
      while (drop < vToks.length) {
        const t = vToks[drop].toLowerCase().replace(/^[.,;:·—–-]+|[.,;:·—–-]+$/g, '');
        if (!t) { drop++; continue; }
        if (/[a-z]{3,}/.test(t) && present.has(t)) { drop++; dropped++; lastDropped = t; continue; }
        break;
      }
      // A single-word drop needs evidence it's a standalone echo, not half a
      // compound value: a list comma ("Talc,"), a separator or size following
      // ("Beak - River Blue", "Cross 2x2 White"), or the word being the ENTIRE
      // collection/name repeated ("Kadence" under collection "Kadence").
      const nextTok = vToks[drop] || '';
      const singleOk = dropped === 1 && (
        /[,·]$/.test(vToks[0]) ||
        /^[\/·—–(-]/.test(nextTok) || /^\d/.test(nextTok) ||
        lastDropped === (showCollection || '').toLowerCase().trim() ||
        lastDropped === nLower.trim()
      );
      if (dropped >= 2 || singleOk) {
        if (drop >= vToks.length) variant = null;
        else variant = vToks.slice(drop).join(' ').replace(/^[\s.,;:·—–-]+/, '') || null;
      }
    }
    // Drop a size-only variant the product name already carries. Some vendors
    // bake the size into the title (WPT: "Nur Statuario 12\" X 24\""), so the
    // formatted size variant would render the dimension twice
    // ("... 12\" X 24\" 12″ × 24″ Porcelain Tile").
    if (variant) {
      const normD = (s) => String(s).toLowerCase().replace(/["″”'’\s]/g, '').replace(/×/g, 'x');
      const sizeOnly = /^\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*[xX×]\s*\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*["″]?$/.test(variant);
      if (sizeOnly && normD(name).includes(normD(variant))) variant = null;
    }
    // Format dimension variants with inch marks (e.g. "24X48" → "24″ × 48″", "24X48 (A)" → "24″ × 48″ (A)")
    // Also handles dimension + modifier text (e.g. "7X75 Glossy" → "7″ × 75″ Glossy", "9X86 Brushed" → "9″ × 86″ Brushed")
    if (variant) {
      const dimMatch = variant.match(/^(\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*[xX×]\s*\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?(?:\s*(?:PAVER|EZ|FT))?)(\s*\(.*\))?$/i);
      if (dimMatch) {
        let dimMod = dimMatch[2] || '';
        // A parenthetical that merely restates the dim adds nothing ("4x4
        // (4x4)" → "4″ × 4″"); a real modifier ("(A)") is kept.
        const normD2 = (s) => String(s).toLowerCase().replace(/["″”'’()\s]/g, '').replace(/×/g, 'x');
        if (dimMod && normD2(dimMod) === normD2(dimMatch[1])) dimMod = '';
        variant = formatSizeDim(dimMatch[1].trim()) + dimMod;
      } else {
        // Dimension followed by non-dimension text: "7X75 Glossy" → "7″ × 75″ Glossy"
        const dimPrefixMatch = variant.match(/^(\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*[xX×]\s*\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?)\s+(.+)$/);
        if (dimPrefixMatch) {
          variant = formatSizeDim(dimPrefixMatch[1].trim()) + ', ' + dimPrefixMatch[2].trim();
        }
      }
    }
  }
  // When variant_name only carries the color, supplement with size/thickness
  // so the title distinguishes between variants (e.g. "Alpine Ivory 2CM" or "Alpine Ivory 108×42")
  if (sku.attributes) {
    const colorAttr = (sku.attributes || []).find(a => a.slug === 'color');
    const variantIsColor = colorAttr && variant && variant.toLowerCase() === formatVariantName(colorAttr.value).toLowerCase();
    const variantIsEmpty = !variant && colorAttr && (rawName.toLowerCase().includes(colorAttr.value.toLowerCase()) || (showCollection && showCollection.toLowerCase().includes(colorAttr.value.toLowerCase())));
    if (variantIsColor || variantIsEmpty) {
      const rawSizeAttr = sku.sell_by !== 'roll' ? (sku.attributes || []).find(a => a.slug === 'size') : null;
      // Skip roll dimensions (e.g. "12x150FT"), plank dimensions with decimals (e.g. "4.96x48.04", "9.06 Wide"),
      // and simple width values (e.g. "5 in", "7 in") — the product name already carries the width
      const rawSizeVal = rawSizeAttr ? (rawSizeAttr.value || '').trim() : '';
      const isAdexVendor = (sku.vendor_code || '') === 'ADEX'; // ADEX USA
      const sizeAttr = rawSizeAttr && !isAdexVendor && (
        /^\d+\s*[xX×]\s*\d+\s*ft$/i.test(rawSizeVal) ||
        /^\d+\.\d+\s*[xX×]\s*\d+\.\d+$/.test(rawSizeVal) ||
        /^\d+\.\d+\s+Wide$/i.test(rawSizeVal) ||
        /^\d+\s+in$/i.test(rawSizeVal) ||
        /^\d+″$/.test(rawSizeVal)
      ) ? null : rawSizeAttr;
      const patternAttr = (sku.attributes || []).find(a => a.slug === 'pattern');
      const finishAttr = (sku.attributes || []).find(a => a.slug === 'finish');
      const nameLowerDedup = name.toLowerCase();
      // Dimension comparison is punctuation-insensitive so a size attr with inch
      // marks (10"x30") is recognized as already present in a name that carries
      // the bare dimension (10x30) — otherwise the size gets appended twice
      // ("Alaska Muretto Grey 10\"x30\" 10x30 Wall"). Only the size attr gets the
      // normalized check; patterns keep the plain substring test.
      const normDim = (s) => String(s).toLowerCase().replace(/["″”'’\s]/g, '').replace(/×/g, 'x');
      const nameDimNorm = normDim(name);
      // Bosphorus stores finish (Matte/Polished/Glossy) as its own attribute while the
      // variant carries only the color, so the title dropped it entirely — a product's
      // matte and polished SKUs then read IDENTICALLY ("Delight Calacatta Oro 24x48
      // Porcelain Tile" for both), which is unpickable in the rep add-item search.
      // Append finish alongside size for Bosphorus (deduped below if already in the
      // name, and skipped by the finishPos branch when finish is already positioned).
      const isBosphorusVendor = (sku.vendor_code || '').toUpperCase() === 'BOS';
      const extras = [patternAttr, sizeAttr, isBosphorusVendor ? finishAttr : null]
        .filter(Boolean)
        // placeholder attr values (Emser feeds pattern "N/A") must never reach a title
        .filter(a => a.value && !/^(n\/?\s?a|none|null|-|not applicable)$/i.test(String(a.value).trim()))
        .filter(a => {
          if (nameLowerDedup.includes(a.value.toLowerCase())) return false;
          if (a === sizeAttr) {
            // A size attr carrying a modifier ("108x26x3/4 (2\" miter)") is still a dup
            // when the name already has the bare dimension — e.g. a stored order-line name
            // that bakes in the cut ("…108x26x3/4 Prefab"). Strip the trailing "(…)" before
            // comparing so the dimension isn't printed twice on documents. [[doc-slab-size-2x]]
            const nd = normDim(a.value);
            const core = nd.replace(/\(.*$/, '');
            if (nameDimNorm.includes(nd) || (core.length >= 4 && nameDimNorm.includes(core))) return false;
          }
          return true;
        })
        .map(a => a.value);
      if (extras.length > 0) {
        const sizePart = extras.join(' ');
        const colorVal = variantIsColor ? variant : null;
        const finishVal = finishAttr && finishAttr.value ? finishAttr.value : null;
        const finishPos = finishVal ? nameLowerDedup.indexOf(finishVal.toLowerCase()) : -1;
        if (finishPos > 0) {
          // Insert [color] [size] before finish: "Alluro Manor Cream 9x9 Polished Mosaic"
          const before = name.slice(0, finishPos).trim();
          const after = name.slice(finishPos).trim();
          name = before + (colorVal ? ' ' + colorVal : '') + ' ' + sizePart + ' ' + after;
          if (colorVal) variant = null;
        } else {
          const colLc = (col || '').toLowerCase();
          if (colorVal && colLc && name.toLowerCase().startsWith(colLc + ' ')) {
            // Insert "Color Size" after the collection prefix: "Pietra Cream 12x24 ..."
            name = name.slice(0, col.length) + ' ' + colorVal + ' ' + sizePart + name.slice(col.length);
            variant = null;
          } else if (!colorVal) {
            // Color already lives inside the name — append size after it
            // ("Pietra Bone" → "Pietra Bone 12x24"), never mid-name
            name = name + ' ' + sizePart;
          } else {
            variant = colorVal + ' ' + sizePart;
          }
        }
      }
    }
  }
  // Include overall_length in title for hardware products
  if (sku.attributes) {
    const olAttr = (sku.attributes || []).find(a => a.slug === 'overall_length');
    if (olAttr && olAttr.value) {
      const olVal = olAttr.value.trim();
      if (!name.toLowerCase().includes(olVal.toLowerCase()) && !/\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*["″]/.test(name)) {
        name = name + ' ' + olVal;
      }
    }
  }
  // Inject product_line after collection (e.g. "Quick-Step NatureTEK Plus Palisades Park")
  // Skip if product_line duplicates collection or product name
  let productLine = '';
  const plAttr = (sku.attributes || []).find(a => a.slug === 'product_line');
  if (plAttr && plAttr.value) {
    const plLower = plAttr.value.toLowerCase();
    const colLower = (showCollection || '').toLowerCase();
    const nameLower = name.toLowerCase();
    if (plLower !== colLower && plLower !== nameLower && !nameLower.includes(plLower) && !colLower.includes(plLower)) {
      productLine = plAttr.value;
    }
  }
  // Include brand at beginning (e.g., "Dream Weaver Astounding Amberwood I Carpet")
  // Skip if brand duplicates collection, product name, or vendor name — or if it's a
  // redundant manufacturer label whose only distinctive word already appears in the
  // title. Many feeds store a maker name in the brand attr ("Bravada Hardwood",
  // "Provenza Floors Inc.", "Metroflor Luxury Vinyl Tile", "Quickstep Laminate
  // Flooring") whose leading token repeats the name/collection and whose trailing word
  // repeats the category suffix; prefixing it doubles the title ("Bravada Hardwood
  // Bravada D'Vine ... Engineered Hardwood"). Compare on distinctive tokens only
  // (generic maker/category words removed), punctuation-insensitively so "quickstep"
  // matches collection "Quick-Step". Purely subtractive — a genuinely additive brand
  // ("Dream Weaver" on "Astounding Amberwood") shares no token and is still shown.
  let brand = '';
  const brandAttr = (sku.attributes || []).find(a => a.slug === 'brand');
  if (brandAttr && brandAttr.value) {
    const bLower = brandAttr.value.toLowerCase();
    const colLower2 = (showCollection || '').toLowerCase();
    const nameLower2 = name.toLowerCase();
    const vendorLower = (sku.vendor_name || '').toLowerCase();
    const GENERIC_BRAND_WORDS = new Set(['hardwood','flooring','floors','floor','vinyl','tile','tiles','laminate','luxury','spc','wpc','lvt','lvp','inc','llc','ltd','co','company','products','group','international','usa','brand','brands','collection','and','the']);
    const _btoks = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    const _titleToks = new Set([..._btoks(nameLower2), ..._btoks(colLower2)]);
    const _titleConcat = [..._btoks(nameLower2), ..._btoks(colLower2)].join('');
    const _brandDistinct = _btoks(brandAttr.value).filter(t => !GENERIC_BRAND_WORDS.has(t));
    const brandRedundant = _brandDistinct.length === 0
      || _brandDistinct.every(t => _titleToks.has(t) || (t.length >= 4 && _titleConcat.includes(t)));
    if (bLower !== colLower2 && bLower !== nameLower2 && bLower !== vendorLower
        && !nameLower2.includes(bLower) && !colLower2.includes(bLower) && !brandRedundant) {
      brand = brandAttr.value;
    }
  }
  // Append sub_line Roman numeral after color (e.g., "Astounding Amberwood III Carpet")
  const subLineAttr = (sku.attributes || []).find(a => a.slug === 'sub_line');
  const subLineNumeral = subLineAttr && /^I{1,3}$/.test(subLineAttr.value) ? subLineAttr.value : null;
  // Emser stores the finish in the product name and "Color Size" in the
  // variant, so the default join reads finish-before-color. Insert the color
  // right before the finish (wherever it sits in the name) and move the size
  // to the end: "Access II Matte/Satin" + "Path 24x47" → "Access II Path
  // Matte/Satin 24x47"; "Perenne Matte 9mm" + "Gray 24x47" → "Perenne Gray
  // Matte 9mm 24x47". Scoped to Emser — other vendors put the color in the
  // name and finish in the variant, so this must not touch them.
  if (variant && (sku.vendor_code || '').toUpperCase() === 'EMS') {
    // First finish token anywhere in the name (matte/satin combos too).
    const FIN = /(?:^|\s)((?:matte|satin|polished|glossy|gloss|honed|semi-?gloss|flamed|tumbled|brushed|lappato|rectified|leathered|unpolished)(?:\/(?:matte|satin|polished|glossy|gloss))?)(?=\s|$)/i;
    const fm = name.match(FIN);
    // Split the variant into color + trailing size dimension.
    const vm = variant.match(/^(.+?)\s+(\d+(?:\.\d+)?\s*[xX×″].*)$/);
    const colorPart = (vm ? vm[1] : variant).trim();
    let sizePart = vm ? vm[2].trim() : '';
    if (fm && colorPart && /[A-Za-z]/.test(colorPart) && !/^\d/.test(colorPart)) {
      const finishStart = fm.index + fm[0].length - fm[1].length; // start of the finish word
      const series = name.slice(0, finishStart).trim();
      const rest = name.slice(finishStart).trim();               // finish + any modifiers
      if (series) {
        // Drop the variant size if the same dimension already appears in the
        // name (e.g. name "…Mosaic/13x13", variant "Brahmms 13x13").
        if (sizePart) {
          const nd = s => { const m = String(s).replace(/["″]/g, '').replace(/×/g, 'x').match(/\d+(?:\.\d+)?x\d+(?:\.\d+)?/i); return m ? m[0].replace(/\s/g, '') : ''; };
          if (nd(sizePart) && nd(sizePart) === nd(rest)) sizePart = '';
        }
        name = series + ' ' + colorPart + ' ' + rest;
        variant = sizePart || null;
      }
    }
  }
  // When product name contains a size dimension (e.g., "12x24, Matte" or "Arenite 12x24, Matte"),
  // insert the color/variant before the size so it reads "Arenite Ostuni 12x24, Matte"
  // instead of "Arenite 12x24, Matte Ostuni".
  let orderedName = name;
  let orderedVariant = variant;
  if (variant) {
    const sizeMatch = name.match(/^(.*?\s)?(\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*[xX×]\s*\d.*)$/);
    if (sizeMatch && sizeMatch[2]) {
      const prefix = (sizeMatch[1] || '').trimEnd();
      let tail = sizeMatch[2];
      // The variant already carries the size (e.g. "2″ × 2″, Matte"). If the name's
      // trailing part ALSO leads with that same dimension ("2x2 Mosaic"/"2x2 Hexagon"),
      // drop the bare dimension so the size isn't printed twice
      // ("... 2″ × 2″, Matte 2x2 Mosaic" → "... 2″ × 2″, Matte Mosaic").
      const nd = s => { const t = String(s).replace(/["″”'’]/g, '').replace(/×/g, 'x'); const m = t.match(/\d+(?:\.\d+)?\s*x\s*\d+(?:\.\d+)?/i); return m ? m[0].replace(/\s/g, '').toLowerCase() : ''; };
      const vDim = nd(variant);
      const tHead = tail.match(/^(\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?\s*[xX×]\s*\d+(?:[-\s]\d+\/\d+|\.\d+|\/\d+)?)/);
      if (vDim && tHead && nd(tHead[1]) === vDim) {
        tail = tail.slice(tHead[1].length).replace(/^[\s,.\-–—]+/, '').trim();
      }
      orderedName = (prefix ? prefix + ' ' : '') + variant + (tail ? ' ' + tail : '');
      orderedVariant = null;
    }
  }
  // Finish baked at the head of the name — right after the collection, with
  // nothing else following it (Emser splits finishes into separate products:
  // "Sterlina II Matte") — reads awkwardly once a color/size variant is
  // appended: "Sterlina II Matte White 24x47". Move the finish to AFTER the
  // variant so it trails the size, matching the color→size→finish convention the
  // attribute path already produces ("Alluro Manor Cream 9x9 Polished"). Only
  // fires when the finish attribute value is the actual trailing token of the
  // name and isn't already carried by the variant.
  {
    const finishA = (sku.attributes || []).find(a => a.slug === 'finish');
    const finishV = finishA && finishA.value ? String(finishA.value).trim() : '';
    if (finishV && orderedVariant) {
      const fLow = finishV.toLowerCase();
      if (orderedName.toLowerCase().endsWith(' ' + fLow)
          && !orderedVariant.toLowerCase().includes(fLow)) {
        orderedName = orderedName.slice(0, orderedName.length - finishV.length).replace(/[\s\-–—]+$/, '');
        orderedVariant = orderedVariant + ' ' + finishV;
      }
    }
  }
  // The brand is rendered separately (card chip / PDP eyebrow / doc meta line), so a
  // collection that LEADS with the brand name prints it twice — Genuine Materials'
  // "Genuine Quartz — Clearance" under a "Genuine Quartz" chip, or "Thinmaxx Backing"
  // under "Thinmaxx". Drop the leading brand from the shown collection. brand_name is
  // the chip's source (present on storefront sku payloads); fall back to the brand
  // attribute (line items via skuShapeFromLine carry it there). [[gm-brand-in-collection-dup]]
  let shownCollection = showCollection;
  if (shownCollection) {
    const brandForStrip = (sku.brand_name || ((sku.attributes || []).find(a => a.slug === 'brand') || {}).value || '').trim();
    const bl = brandForStrip.toLowerCase();
    const sc = shownCollection.toLowerCase();
    if (bl && sc !== bl) {
      // Leading brand: "Genuine Quartz — Clearance" → "Clearance".
      if (sc.startsWith(bl) && /[\s—–-]/.test(shownCollection.charAt(brandForStrip.length) || '')) {
        shownCollection = shownCollection.slice(brandForStrip.length).replace(/^[\s—–-]+/, '').trim();
      }
      // "(Brand)" disambiguator parenthetical: "Porcelain Top (AtlasPlan)" / "(Florim)"
      // under an "AtlasPlan"/"Florim" chip → "Porcelain Top". The collection landing
      // page keeps the parenthetical (shown raw, not via this builder); only titles,
      // where the chip already carries the brand, are de-duplicated.
      const esc = brandForStrip.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      shownCollection = shownCollection.replace(new RegExp('\\s*\\(\\s*' + esc + '\\s*\\)', 'ig'), '').replace(/\s{2,}/g, ' ').trim();
    }
  }
  // Join segments with seam de-duplication: a segment that re-leads with the
  // previous segment's trailing words (collection "TOP BATH (R) Aqua Bath" +
  // name "Aqua Bath Ring"; "Tarkett VCT Premium Solid" + "Solid White") sheds
  // the duplicated run at the boundary.
  const joined = [];
  for (const segRaw of [brand, shownCollection, productLine, orderedName, orderedVariant, subLineNumeral]) {
    if (!segRaw) continue;
    const seg = joined.length ? trimSeamOverlap(joined[joined.length - 1], segRaw) : String(segRaw).trim();
    if (seg) joined.push(seg);
  }
  const result = joined.join(' ');
  return appendTypeSuffix(result, sku.category_name);
}

// Reshape a document/line-item row (which may carry attributes flat or as an
// array) into the SKU shape fullProductName expects. Any endpoint that selects
// the sku_attributes JSON (slug/value) gets full parity; older callers that only
// select color/size still get a PDP-structured name from those two.
const _ATTR_SLUGS = ['color', 'size', 'finish', 'pattern', 'product_line', 'brand', 'sub_line', 'overall_length'];
export function skuShapeFromLine(it = {}) {
  let attributes;
  if (Array.isArray(it.attributes)) {
    attributes = it.attributes;
  } else {
    attributes = [];
    for (const slug of _ATTR_SLUGS) {
      const v = it[slug];
      if (v != null && String(v).trim() !== '') attributes.push({ slug, value: String(v).trim() });
    }
  }
  // Margin protection: a public-hidden brand must never surface in a line-item
  // title (the brand attribute would otherwise embed the real brand name in a
  // customer invoice/quote). Drop it here — the vendor/brand meta line is already
  // gated by brand_hidden in composeItemName. See [[hide-public-brand]].
  if (it.brand_hidden === true && attributes.some(a => a.slug === 'brand')) {
    attributes = attributes.filter(a => a.slug !== 'brand');
  }
  return {
    product_name: it.product_name || it.current_product_name || '',
    collection: it.collection || it.current_collection || '',
    variant_name: it.variant_name || null,
    variant_type: it.variant_type || null,
    accessory_label: it.accessory_label || null,
    category_name: it.category_name || null,
    format_label: it.format_label || null,
    vendor_code: it.vendor_code || null,
    vendor_public_code: it.vendor_public_code || null,
    vendor_name: it.vendor_name || null,
    sell_by: it.sell_by || null,
    attributes,
  };
}
