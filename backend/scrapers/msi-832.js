/**
 * MSI Surfaces — EDI 832 Importer (FTP)
 *
 * Connects to cftp.msisurfaces.com, downloads the latest 832 (Price/Sales Catalog)
 * file, parses EDI segments, and upserts products/SKUs/pricing/packaging
 * into the database.
 *
 * MSI provides a full price catalog via 832 EDI over plain FTP.
 * ISA Qualifier: 12, ISA Identifier: 7149990009
 *
 * Config (vendor_sources.config):
 *   ftp_host, ftp_port, ftp_user, ftp_pass
 *   isa_qualifier, isa_identifier
 *   processed_files — array of filenames already imported (auto-maintained)
 */

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { Client: FtpClient } = require('basic-ftp');

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  appendLog, addJobError,
  upsertProduct, upsertSku,
  upsertSkuAttribute, upsertPackaging, upsertPricing,
} from './base.js';

// Authoritative carton packaging per vendor SKU (same ref msi-unified uses).
// The 832's MEA SU + PO4 fallback can leave a per-PIECE area in sqft_per_box —
// the carton-coverage-per-piece class (376 SKUs on prod, swept 2026-12-10).
const __832dirname = path.dirname(fileURLToPath(import.meta.url));
let PACKAGING_REF = {};
try {
  PACKAGING_REF = JSON.parse(fs.readFileSync(path.join(__832dirname, '../data/msi/carton-packaging.json'), 'utf-8')).items || {};
} catch { /* ref file optional — corrections simply don't apply */ }

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const VENDOR_CODE = 'MSI';

const DEFAULT_CONN = {
  host: 'cftp.msisurfaces.com',
  port: 21,
  user: 'ROMAFLO',
};

// Directories to scan on the remote server
// MSI FTP has /in and /out directories
const REMOTE_DIRS = [
  '/out',
  '/in',
  '/',
];

// Map EDI category text → category slugs in our DB
// These must match actual slugs in the `categories` table (use sub-category slugs, not parent slugs)
const CATEGORY_MAP = {
  // ── Tile ──
  'porcelain':              'porcelain-tile',
  'porcelain tile':         'porcelain-tile',
  'ceramic':                'ceramic-tile',
  'ceramic tile':           'ceramic-tile',
  'tile':                   'tile',
  'floor tile':             'porcelain-tile',
  'wall tile':              'porcelain-tile',
  'wood look tile':         'wood-look-tile',
  'large format':           'large-format-tile',
  'large format tile':      'large-format-tile',
  'backsplash':             'backsplash-wall',
  'backsplash tile':        'backsplash-wall',
  'fluted tile':            'fluted-tile',
  'commercial tile':        'commercial-tile',
  // ── Natural Stone ──
  'natural stone':          'natural-stone',
  'stone':                  'natural-stone',
  'marble':                 'natural-stone',
  'travertine':             'natural-stone',
  'slate':                  'natural-stone',
  'granite':                'natural-stone',
  'limestone':              'natural-stone',
  'quartzite':              'natural-stone',
  'onyx':                   'natural-stone',
  'sandstone':              'natural-stone',
  // ── Mosaic ──
  'mosaic':                 'mosaic-tile',
  'glass':                  'mosaic-tile',
  'glass tile':             'mosaic-tile',
  'glass mosaic':           'mosaic-tile',
  'stone mosaic':           'mosaic-tile',
  'metal mosaic':           'mosaic-tile',
  'decorative':             'mosaic-tile',
  // ── Stacked Stone ──
  'stacked stone':          'stacked-stone',
  'ledger panel':           'stacked-stone',
  'ledger':                 'stacked-stone',
  'stacked stone panel':    'stacked-stone',
  // ── Luxury Vinyl ──
  'luxury vinyl':           'lvp-plank',
  'luxury vinyl plank':     'lvp-plank',
  'luxury vinyl tile':      'lvt-tile',
  'lvp':                    'lvp-plank',
  'lvt':                    'lvt-tile',
  'spc':                    'lvp-plank',
  'wpc':                    'lvp-plank',
  'vinyl plank':            'lvp-plank',
  'vinyl tile':             'lvt-tile',
  'rigid core':             'lvp-plank',
  // ── Hardwood ──
  'hardwood':               'engineered-hardwood',
  'engineered hardwood':    'engineered-hardwood',
  'engineered wood':        'engineered-hardwood',
  'wood flooring':          'engineered-hardwood',
  'waterproof wood':        'waterproof-wood',
  // ── Countertops / Slabs ──
  'quartz':                 'quartz-countertops',
  'quartz countertop':      'quartz-countertops',
  'quartz countertops':     'quartz-countertops',
  'quartz slab':            'quartz-countertops',
  'granite countertop':     'granite-countertops',
  'granite countertops':    'granite-countertops',
  'granite slab':           'granite-countertops',
  'marble countertop':      'marble-countertops',
  'marble countertops':     'marble-countertops',
  'marble slab':            'marble-countertops',
  'quartzite countertop':   'quartzite-countertops',
  'quartzite countertops':  'quartzite-countertops',
  'quartzite slab':         'quartzite-countertops',
  'porcelain slab':         'porcelain-slabs',
  'porcelain slabs':        'porcelain-slabs',
  'countertop':             'countertops',
  'countertops':            'countertops',
  'slab':                   'countertops',
  'slabs':                  'countertops',
  'prefab':                 'prefab-countertops',
  'prefab countertop':      'prefab-countertops',
  'prefab countertops':     'prefab-countertops',
  'vanity top':             'vanity-tops',
  'vanity tops':            'vanity-tops',
  // ── Outdoor ──
  'outdoor':                'hardscaping',
  'paver':                  'pavers',
  'pavers':                 'pavers',
  'pool tile':              'pool-tile',
  'pool coping':            'pool-tile',
  'turf':                   'artificial-turf',
  'artificial turf':        'artificial-turf',
  'hardscaping':            'hardscaping',
  // ── Installation & Sundries ──
  'grout':                  'adhesives-sealants',
  'setting material':       'adhesives-sealants',
  'setting materials':      'adhesives-sealants',
  'caulk':                  'adhesives-sealants',
  'sealant':                'adhesives-sealants',
  'adhesive':               'adhesives-sealants',
  'mortar':                 'adhesives-sealants',
  'backer board':           'surface-prep-levelers',
  'membrane':               'surface-prep-levelers',
  'accessory':              'installation-sundries',
  'accessories':            'installation-sundries',
  'trim':                   'transitions-moldings',
  'molding':                'transitions-moldings',
  'bullnose':               'transitions-moldings',
  'quarter round':          'transitions-moldings',
  'underlayment':           'underlayment',
  'threshold':              'transitions-moldings',
  'transition':             'transitions-moldings',
  'stair nose':             'stair-treads-nosing',
  'stair tread':            'stair-treads-nosing',
  'wall base':              'wall-base',
};

// Name patterns that indicate a mosaic product regardless of EDI material classification
const MOSAIC_NAME_PATTERN = /mosaic|hexagon|herringbone|basketweave|chevron|arabesque|pinwheel|octagon|penny\s*round|picket|pencil|dotty|lynx|fretwork|interlocking|peel.*stick/i;

// MSI material class codes → category slugs (must match actual DB category slugs)
// Codes observed in actual EDI files: VINTIL, VIN, INS, BLE, STO, STOMIS, STOMOS,
// CER, CERFLO, WOO, RUG, INSSEA (short 3-6 char codes)
// Plus hypothetical long-form codes kept for future-proofing
const MAC_CATEGORY_MAP = {
  // ── Actual codes seen in MSI EDI 832 files ──
  VINTIL:  'lvp-plank',           // Vinyl Tile — LVP planks
  VIN:     'lvp-plank',           // Vinyl — longer format LVP
  INS:     'adhesives-sealants',  // Installation — grout, caulk, sealant, mortar
  INSSEA:  'adhesives-sealants',  // Installation Sealant
  BLE:     'installation-sundries', // Blended/Tools — tape, screws, levels, misc tools
  STO:     'stacked-stone',       // Stone — stacked stone panels
  STOMIS:  'natural-stone',       // Stone Miscellaneous — flagstone, ledger panels
  STOMOS:  'mosaic-tile',         // Stone Mosaic
  CER:     'porcelain-tile',      // Ceramic — ledger/wall tile
  CERFLO:  'transitions-moldings', // Ceramic Floor — bullnose, trim pieces
  WOO:     'engineered-hardwood', // Wood — engineered hardwood
  RUG:     'installation-sundries', // Rug/doormat
  // ── Long-form codes (kept for alternate EDI formats) ──
  // Tile
  PORTILR: 'porcelain-tile',
  PORTILC: 'porcelain-tile',
  CERTILR: 'ceramic-tile',
  CERTILC: 'ceramic-tile',
  // Natural Stone
  STNTILR: 'natural-stone',
  STNTILC: 'natural-stone',
  // Mosaic
  MOSTILR: 'mosaic-tile',
  MOSTILC: 'mosaic-tile',
  GLSTILR: 'mosaic-tile',
  GLSTILC: 'mosaic-tile',
  // Luxury Vinyl
  VINTILR: 'lvp-plank',
  VINTILC: 'lvp-plank',
  VINFLR:  'lvp-plank',
  SPCFLR:  'lvp-plank',
  WPCFLR:  'lvp-plank',
  // Hardwood
  HRDWDR:  'engineered-hardwood',
  HRDWDC:  'engineered-hardwood',
  ENGWDR:  'engineered-hardwood',
  ENGWDC:  'engineered-hardwood',
  // Countertops / Slabs
  QRTZSL:  'quartz-countertops',
  GRNSL:   'granite-countertops',
  MRBSL:   'marble-countertops',
  SLBQTZ:  'quartz-countertops',
  SLBGRN:  'granite-countertops',
  SLBMRB:  'marble-countertops',
  SLBQRZ:  'quartzite-countertops',
  QRZSL:   'quartzite-countertops',
  PRCSL:   'porcelain-slabs',
  PREFAB:  'prefab-countertops',
  // Stacked Stone
  STKSTL:  'stacked-stone',
  STKSTC:  'stacked-stone',
  LDGPNL:  'stacked-stone',
  // Outdoor
  PAVTIL:  'pavers',
  OUTDOR:  'hardscaping',
  ARTTURF: 'artificial-turf',
  // Installation & Sundries
  SETMTL:  'adhesives-sealants',
  GRTCAU:  'adhesives-sealants',
  TRMACC:  'transitions-moldings',
  VINMISR: 'installation-sundries',
};

// PID characteristic codes → human-readable
const PID_CODES = {
  '08': 'description',
  GEN: 'category',
  '09': 'sub_product',
  '73': 'color',
  '74': 'pattern',
  '75': 'finish',
  '35': 'dye_code',
  '37': 'material',
  '38': 'style',
  DIM: 'dimensions',
  MAC: 'material_class',
  TRN: 'trade_name',
  '12': 'quality',
  '77': 'collection',
};

// LIN qualifier codes → field names
const LIN_QUALIFIERS = {
  UP: 'upc', VN: 'vendor_item_number', SK: 'sku',
  MG: 'manufacturer_group', BP: 'buyer_part_number',
  IN: 'buyer_item_number', MN: 'model_number',
  GN: 'generic_name', UA: 'upc_case_code',
  CB: 'catalog_number', FS: 'standard_number',
  EC: 'ean', EN: 'ean', UK: 'upc_shipping',
  PI: 'purchaser_item', PN: 'part_number', VA: 'vendor_alpha',
  GS: 'style_number', ST: 'style_code',
};

// CTP class and type codes
const CTP_CLASS = { WS: 'wholesale', RS: 'retail', CT: 'contractor', DE: 'dealer', DI: 'distributor' };
const CTP_TYPE = { RES: 'resale', NET: 'net', MSR: 'msrp', UCP: 'unit_cost', PRP: 'promotional', CON: 'contract', MAP: 'map', CAT: 'catalog', LPR: 'list_price' };

// MEA qualifier codes
const MEA_CODES = { TH: 'thickness', WD: 'width', LN: 'length', WT: 'weight', WL: 'wear_layer', HT: 'height', SQ: 'area', SU: 'surface_area', SW: 'shipping_weight' };


// ---------------------------------------------------------------------------
// EDI 832 Parser
// ---------------------------------------------------------------------------

function tokenizeSegments(raw) {
  let text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const tildeCount = (text.match(/~/g) || []).length;
  const lineCount = (text.match(/\n/g) || []).length;
  if (tildeCount > 10 && tildeCount >= lineCount * 0.5) {
    return text.split('~').map(s => s.trim()).filter(Boolean);
  }
  return text.split('\n').map(s => s.replace(/~\s*$/, '').trim()).filter(Boolean);
}

function parseSegment(segStr) {
  const elements = segStr.split('*');
  return { id: elements[0], el: elements };
}

function parseLIN(seg) {
  const result = { line_number: seg.el[1] || null, identifiers: {} };
  for (let i = 2; i < seg.el.length - 1; i += 2) {
    const qual = seg.el[i], val = seg.el[i + 1];
    if (qual && val) result.identifiers[LIN_QUALIFIERS[qual] || qual.toLowerCase()] = val;
  }
  return result;
}

function parsePO4(seg) {
  return {
    pack: seg.el[1] || null,
    size_per_pack: seg.el[2] ? parseFloat(seg.el[2]) : null,
    unit_of_measure: seg.el[3] || null,
    packaging_code: seg.el[4] || null,
    weight_qualifier: seg.el[5] || null,
    gross_weight: seg.el[6] ? parseFloat(seg.el[6]) : null,
    weight_uom: seg.el[7] || null,
    pieces_per_pack: seg.el[14] ? parseInt(seg.el[14], 10) : null,
    packs_per_pallet: seg.el[17] ? parseInt(seg.el[17], 10) : null,
  };
}

function parseCTP(seg) {
  return {
    class_of_trade: seg.el[1] || null,
    price_type: seg.el[2] || null,
    unit_price: seg.el[3] ? parseFloat(seg.el[3]) : null,
    quantity: seg.el[4] ? parseFloat(seg.el[4]) : null,
    unit_of_measure: seg.el[5] || null,
    basis_code: seg.el[9] || null,
  };
}

function parsePID(seg) {
  return {
    description_type: seg.el[1] || null,
    characteristic_code: seg.el[2] || null,
    characteristic_label: PID_CODES[seg.el[2]] || seg.el[2] || null,
    description: seg.el[5] || null,
  };
}

function parseMEA(seg) {
  return {
    qualifier: seg.el[2] || null,
    qualifier_label: MEA_CODES[seg.el[2]] || seg.el[2] || null,
    value: seg.el[3] ? parseFloat(seg.el[3]) : null,
    unit_of_measure: seg.el[4] || null,
  };
}

function parseSLN(seg) {
  const result = { sub_line_number: seg.el[1] || null, relationship_code: seg.el[3] || null, identifiers: {} };
  for (let i = 9; i < seg.el.length - 1; i += 2) {
    const qual = seg.el[i], val = seg.el[i + 1];
    if (qual && val) result.identifiers[LIN_QUALIFIERS[qual] || qual.toLowerCase()] = val;
  }
  return result;
}

function mergeProductContext(item, productCtx) {
  if (!productCtx) return;
  for (const [k, v] of Object.entries(productCtx.identifiers)) {
    if (!item.identifiers[k]) item.identifiers[k] = v;
  }
  item.descriptions = [...productCtx.descriptions, ...item.descriptions];
  if (!item.packaging && productCtx.packaging) item.packaging = productCtx.packaging;
  if (item.pricing.length === 0) item.pricing = [...productCtx.pricing];
  const slnQuals = new Set(item.measurements.map(m => m.qualifier));
  for (const pm of productCtx.measurements) {
    if (!slnQuals.has(pm.qualifier)) item.measurements.push(pm);
  }
}

function makeNewItem(lineNumber) {
  return {
    line_number: lineNumber, identifiers: {},
    descriptions: [], packaging: null, pricing: [], measurements: [],
    vendor_sku: null, upc: null, product_name: null, color: null,
    collection: null, category: null, cost: null, retail_price: null,
    unit_of_measure: null, sqft_per_box: null, pieces_per_box: null,
    weight_per_box_lbs: null, sell_by: null,
    cut_price: null, roll_price: null, cut_cost: null, roll_cost: null, roll_min_sqft: null,
    roll_width_ft: null, map_price: null,
  };
}

function parse832(raw) {
  const segments = tokenizeSegments(raw).map(parseSegment);
  const catalog = { items: [], summary: { total_items: 0, segment_count: segments.length } };
  let currentItem = null;
  let productContext = null;
  let hadSLN = false;

  function flushCurrentItem() {
    if (!currentItem) return;
    if (productContext) mergeProductContext(currentItem, productContext);
    finalizeItem(currentItem);
    catalog.items.push(currentItem);
    currentItem = null;
  }

  function flushProduct() {
    if (hadSLN && currentItem) {
      flushCurrentItem();
    } else if (currentItem && !hadSLN) {
      finalizeItem(currentItem);
      catalog.items.push(currentItem);
      currentItem = null;
    }
    productContext = null;
    hadSLN = false;
  }

  for (const seg of segments) {
    switch (seg.id) {
      case 'LIN': {
        flushProduct();
        const lin = parseLIN(seg);
        currentItem = makeNewItem(lin.line_number);
        currentItem.identifiers = lin.identifiers;
        break;
      }
      case 'SLN': {
        if (!hadSLN && currentItem) {
          productContext = {
            line_number: currentItem.line_number,
            identifiers: { ...currentItem.identifiers },
            descriptions: [...currentItem.descriptions],
            packaging: currentItem.packaging,
            pricing: [...currentItem.pricing],
            measurements: [...currentItem.measurements],
          };
          hadSLN = true;
          currentItem = null;
        } else if (currentItem) {
          flushCurrentItem();
        }
        const sln = parseSLN(seg);
        currentItem = makeNewItem(productContext ? productContext.line_number : null);
        currentItem.identifiers = sln.identifiers;
        currentItem.vendor_sku = sln.identifiers.sku || null;
        break;
      }
      case 'PO4': {
        const target = productContext || currentItem;
        if (target) target.packaging = parsePO4(seg);
        break;
      }
      case 'CTP': {
        const target = productContext || currentItem;
        if (target) target.pricing.push(parseCTP(seg));
        break;
      }
      case 'PID': {
        if (currentItem) currentItem.descriptions.push(parsePID(seg));
        else if (productContext) productContext.descriptions.push(parsePID(seg));
        break;
      }
      case 'MEA': {
        if (currentItem) currentItem.measurements.push(parseMEA(seg));
        else if (productContext) productContext.measurements.push(parseMEA(seg));
        break;
      }
      case 'MTX': {
        const mtxText = seg.el[2] || null;
        if (mtxText && currentItem) {
          if (!currentItem.images) currentItem.images = [];
          currentItem.images.push({ type: seg.el[1] || null, url: mtxText });
        }
        break;
      }
      case 'G39': {
        const target = productContext || currentItem;
        if (target) {
          for (let i = 2; i < Math.min(seg.el.length, 6); i += 2) {
            const qual = seg.el[i], val = seg.el[i + 1];
            if (qual && val) {
              const key = LIN_QUALIFIERS[qual] || qual.toLowerCase();
              if (!target.identifiers[key]) target.identifiers[key] = val;
            }
          }
          if (seg.el[17]) {
            target.descriptions.push({ description_type: 'F', characteristic_code: '08', characteristic_label: 'description', description: seg.el[17] });
          }
          if (seg.el[9] && seg.el[10] && !target.packaging) {
            target.packaging = { size_per_pack: parseFloat(seg.el[9]), unit_of_measure: seg.el[10], pieces_per_pack: seg.el[11] ? parseInt(seg.el[11], 10) : null };
          }
        }
        break;
      }
      case 'CTT': case 'SE': {
        flushProduct();
        if (seg.id === 'CTT') catalog.summary.total_items = seg.el[1] ? parseInt(seg.el[1], 10) : catalog.items.length;
        break;
      }
      default: break;
    }
  }

  flushProduct();
  if (!catalog.summary.total_items) catalog.summary.total_items = catalog.items.length;
  return catalog;
}


// ---------------------------------------------------------------------------
// Item finalization — resolve names, pricing, packaging, sell_by
// ---------------------------------------------------------------------------

// Clean up EDI product names: strip packaging info, dims, encoding artifacts.
// (Merged from a duplicate declaration that made this ESM module unloadable.)
function cleanProductName(raw) {
  if (!raw) return null;
  let name = raw
    .replace(/�/g, '')                             // remove replacement chars (�)
    .replace(/\(\s*[\d.]+\s*Sf\s*Per\s*Box\s*\)/gi, '') // strip "( 23.77 Sf Per Box )"
    .replace(/\s*\([^)]*sq(?:ft|yd)[^)]*\)/gi, '')
    .replace(/\s+\d+\.?\d*[xX]\d+\.?\d*/g, '')
    .replace(/\s*-\s*$/, '')                             // strip trailing " -"
    .replace(/\s{2,}/g, ' ')
    .trim();
  name = name.replace(/\b\w+/g, w =>
    w.length <= 3 && /^(i{1,3}|ii|iv|v|vi|vii|viii|ix|x|spc|lvp|lvt|wpc)$/i.test(w)
      ? w.toUpperCase()
      : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
  );
  return name || null;
}

function finalizeItem(item) {
  // Vendor SKU
  if (!item.vendor_sku) {
    item.vendor_sku = item.identifiers.vendor_item_number || item.identifiers.model_number || item.identifiers.sku || item.identifiers.part_number || null;
  }
  item.upc = item.identifiers.upc || null;

  // Product name — prefer TRN (trade name), then description
  const trnPid = item.descriptions.find(d => d.characteristic_code === 'TRN');
  if (trnPid) {
    item.product_name = cleanProductName(trnPid.description);
  } else {
    const descPid = item.descriptions.find(d =>
      d.characteristic_code === '08' && d.description && !/^\d+-[A-Z0-9]+-\d+-/.test(d.description)
    ) || item.descriptions.find(d => d.description_type === 'F' && d.characteristic_code !== '08');
    item.product_name = descPid ? cleanProductName(descPid.description) : null;
  }

  // Color
  const colorPid = item.descriptions.find(d => d.characteristic_label === 'color');
  item.color = colorPid ? colorPid.description : null;

  // Collection — use PID*77 only; skip manufacturer name fallback (identifiers.mf)
  // since that yields the vendor name (e.g., "M S International Inc."), not a collection
  const collPid = item.descriptions.find(d => d.characteristic_label === 'collection');
  item.collection = collPid ? collPid.description : null;

  // Category — from GEN code, then MAC material class fallback
  const catPid = item.descriptions.find(d => d.characteristic_label === 'category' || d.characteristic_code === 'GEN');
  if (catPid) {
    item.category = catPid.description;
  } else {
    const macPid = item.descriptions.find(d => d.characteristic_code === 'MAC');
    if (macPid && macPid.description) {
      item.category = MAC_CATEGORY_MAP[macPid.description.toUpperCase()] || macPid.description;
    }
  }

  // MEA SU → per-piece surface area (NOT per-box; mirrors msi-unified) —
  // storing SU directly as sqft_per_box is the carton-coverage-per-piece leak
  let sqftPerPiece = null;
  const surfMea = item.measurements.find(m => m.qualifier === 'SU');
  if (surfMea && surfMea.value) {
    const suUom = (surfMea.unit_of_measure || '').toUpperCase();
    if (suUom === 'SF' || suUom === 'FT2') {
      sqftPerPiece = surfMea.value;
      if (!item.sell_by) item.sell_by = 'box';
    } else if (suUom === 'SY') {
      sqftPerPiece = surfMea.value * 9;
      if (!item.sell_by) item.sell_by = 'box';
    } else if (suUom === 'EA') {
      if (!item.sell_by) item.sell_by = 'unit';
    }
  }

  // Packaging (PO4) — size_per_pack is the authoritative per-box sqft
  if (item.packaging) {
    const uom = (item.packaging.unit_of_measure || '').toUpperCase();
    if (uom === 'SF' || uom === 'FT2') { item.sqft_per_box = item.packaging.size_per_pack; if (!item.sell_by) item.sell_by = 'box'; }
    else if (uom === 'SY') { item.sqft_per_box = item.packaging.size_per_pack * 9; if (!item.sell_by) item.sell_by = 'box'; }
    else if (uom === 'EA' || uom === 'PC') { if (!item.sell_by) item.sell_by = 'unit'; }
    else if (uom === 'LF') { if (!item.sell_by) item.sell_by = 'unit'; }
    else if (item.packaging.size_per_pack) { item.sqft_per_box = item.packaging.size_per_pack; if (!item.sell_by) item.sell_by = 'box'; }
    item.pieces_per_box = item.packaging.pieces_per_pack || null;
    item.weight_per_box_lbs = item.packaging.gross_weight || null;
  }

  // Compute sqft_per_box from per-piece area × pieces when PO4 didn't provide it
  if (!item.sqft_per_box && sqftPerPiece) {
    if (item.pieces_per_box && item.pieces_per_box > 1) {
      item.sqft_per_box = Math.round(sqftPerPiece * item.pieces_per_box * 10000) / 10000;
    } else {
      item.sqft_per_box = sqftPerPiece;
    }
  }
  item.sqft_per_piece = sqftPerPiece;

  // Pricing — LPR (list price) or NET/MSR fallback
  const lprPrices = item.pricing.filter(p => p.price_type === 'LPR');
  if (lprPrices.length > 0) {
    const ctPrice = lprPrices.find(p => p.basis_code === 'CT');
    const stPrice = lprPrices.find(p => p.basis_code === 'ST');
    const plPrice = lprPrices.find(p => p.basis_code === 'PL');

    const costEntry = ctPrice || plPrice || lprPrices[0];
    if (costEntry) { item.cost = costEntry.unit_price; item.unit_of_measure = costEntry.unit_of_measure || item.unit_of_measure; }

    const retailEntry = stPrice || ctPrice || lprPrices[0];
    if (retailEntry) item.retail_price = retailEntry.unit_price;

    const mapPrice = item.pricing.find(p => p.price_type === 'MAP');
    if (mapPrice) item.map_price = mapPrice.unit_price;
  } else {
    const netPrice = item.pricing.find(p => p.price_type === 'NET') || item.pricing.find(p => p.class_of_trade === 'WS') || item.pricing.find(p => p.class_of_trade === 'DE') || item.pricing[0];
    if (netPrice) { item.cost = netPrice.unit_price; item.unit_of_measure = netPrice.unit_of_measure || item.unit_of_measure; }

    const retailPrice = item.pricing.find(p => p.price_type === 'MSR') || item.pricing.find(p => p.class_of_trade === 'RS') || item.pricing.find(p => p.price_type === 'CAT');
    if (retailPrice) item.retail_price = retailPrice.unit_price;

    const mapPrice = item.pricing.find(p => p.price_type === 'MAP');
    if (mapPrice) item.map_price = mapPrice.unit_price;
  }

  // Convert SY prices to SF (1 SY = 9 SF)
  // Note: MSI EDI may send CT (cost) in SY but ST (retail) in per-piece.
  // Only the cost entry's UOM is captured, so retail may be on a different basis.
  // We convert both using the cost UOM, then enforce minimum markup below.
  if (item.unit_of_measure && item.unit_of_measure.toUpperCase() === 'SY') {
    if (item.cost) item.cost = parseFloat((item.cost / 9).toFixed(4));
    if (item.retail_price) item.retail_price = parseFloat((item.retail_price / 9).toFixed(4));
    item.unit_of_measure = 'SF';
  }

  // Manufactured stone veneer (LVEN*): EDI prices are per-crate, convert to per-sqft
  // Flats = 100 sqft/crate, Corners (-COR) = 50 sqft/crate
  // (mirrors msi-unified.js — without this the daily 832 stores the ~$887 crate
  // price as the per-piece cost, the 2026-12 negative-margin class)
  if (item.vendor_sku && /^LVEN/i.test(item.vendor_sku) && item.cost > 100) {
    const isCorner = /-COR$/i.test(item.vendor_sku);
    const crateQty = isCorner ? 50 : 100;
    if (item.cost) item.cost = parseFloat((item.cost / crateQty).toFixed(4));
    if (item.retail_price) item.retail_price = parseFloat((item.retail_price / crateQty).toFixed(4));
    if (item.map_price) item.map_price = parseFloat((item.map_price / crateQty).toFixed(4));
    item.sqft_per_box = crateQty;
    item.sell_by = 'box';
    item.unit_of_measure = 'SF';
  }

  // Safety: if retail ended up below cost (UOM mismatch between CT and ST entries),
  // or equal to cost (no ST price, fell back to CT), apply 2× markup
  if (item.cost > 0 && (!item.retail_price || item.retail_price < item.cost * 1.5)) {
    item.retail_price = parseFloat((item.cost * 2).toFixed(4));
  }

  if (!item.sell_by && item.unit_of_measure) {
    const puom = item.unit_of_measure.toUpperCase();
    if (puom === 'SF' || puom === 'SY') item.sell_by = 'box';
    else if (puom === 'EA' || puom === 'PC') item.sell_by = 'unit';
  }

  // Countertops and slabs are sold per unit
  const nameAndCat = `${item.product_name || ''} ${item.category || ''}`.toLowerCase();
  if (/countertop|slab|prefab/i.test(nameAndCat)) {
    item.sell_by = 'unit';
  }

  // Accessories/trim sold per unit
  if (/trim|bullnose|quarter\s*round|grout|caulk|setting\s*material|mortar|adhesive|sealant|membrane|pencil\s*liner|chair\s*rail|v-cap|mud\s*cap|jolly|schluter|threshold|transition|molding|stair\s*nose|reducer|t-mold/i.test(nameAndCat)) {
    if (!item.sell_by) item.sell_by = 'unit';
  }
}


// ---------------------------------------------------------------------------
// FTP connection
// ---------------------------------------------------------------------------

function getConnConfig(source) {
  const cfg = source.config || {};
  return {
    host: cfg.ftp_host || process.env.MSI_FTP_HOST || DEFAULT_CONN.host,
    port: parseInt(cfg.ftp_port || process.env.MSI_FTP_PORT || DEFAULT_CONN.port, 10),
    user: cfg.ftp_user || process.env.MSI_FTP_USER || DEFAULT_CONN.user,
    password: cfg.ftp_pass || process.env.MSI_FTP_PASS || '',
    secure: cfg.ftp_secure || false,
  };
}

async function createTransport(connConfig) {
  const client = new FtpClient();
  client.ftp.verbose = false;
  await client.access({
    host: connConfig.host,
    port: connConfig.port,
    user: connConfig.user,
    password: connConfig.password,
    secure: connConfig.secure,
  });
  return {
    list: async (dir) => {
      const listing = await client.list(dir);
      return listing.filter(f => f.type === 1).map(f => ({
        name: f.name,
        size: f.size,
        modifiedAt: f.modifiedAt,
        remotePath: `${dir}/${f.name}`.replace('//', '/'),
      }));
    },
    download: async (remotePath, localPath) => {
      await client.downloadTo(localPath, remotePath);
    },
    close: () => client.close(),
  };
}

async function findRemote832Files(transport) {
  const allFiles = [];

  for (const dir of REMOTE_DIRS) {
    try {
      const files = await transport.list(dir);
      const matching = files.filter(f => {
        const name = f.name.toLowerCase();
        return name.includes('832') || name.includes('catalog') || name.includes('pricelist')
          || name.includes('price_catalog') || name.endsWith('.edi') || name.endsWith('.x12')
          || name.endsWith('.832') || name.endsWith('.txt') || name.endsWith('.dat');
      });
      allFiles.push(...matching);
    } catch {
      // Directory doesn't exist or no access — skip
    }
  }

  allFiles.sort((a, b) => (b.modifiedAt?.getTime() || 0) - (a.modifiedAt?.getTime() || 0));
  return allFiles;
}


// ---------------------------------------------------------------------------
// Product grouping
// ---------------------------------------------------------------------------

// Trim codes for accessory merging — ordered longest-first for regex alternation
const TRIM_CODES_FOR_MERGE = [
  'fsnl', 'ecl', 't-sr', '4-in-1',
  'fsn', 'osn', 'srl', 'ec', 'qr', 'sr', 'st', 'rt', 't',
];
const _trimCodeAlt = TRIM_CODES_FOR_MERGE.map(c => c.replace(/-/g, '\\-')).join('|');
const TRIM_MERGE_REGEX = new RegExp(
  `^(.+?)\\s+(${_trimCodeAlt})(-ee|-sr|-w)?\\s+[\\d.]+"?\\s*$`,
  'i'
);

function groupIntoProducts(items) {
  const products = new Map();

  for (const item of items) {
    if (!item.vendor_sku && !item.product_name) continue;

    const collection = item.collection || '';
    const category = item.category || '';
    const isAccessory = /accessory|sundries|trim|molding|bullnose|quarter\s*round|grout|caulk|setting\s*material|mortar|adhesive|sealant|membrane|pencil\s*liner|chair\s*rail|v-cap|mud\s*cap|jolly|schluter|threshold|transition|stair\s*nose|reducer|t-mold/i.test(category)
      || /accessory|sundries|trim|molding|bullnose|quarter\s*round|grout|caulk|setting\s*material|mortar|adhesive|sealant|membrane|pencil\s*liner|chair\s*rail|v-cap|mud\s*cap|jolly|schluter|threshold|transition|stair\s*nose|reducer|t-mold/i.test(item.product_name || '');

    let baseName = item.product_name || item.vendor_sku || 'Unknown';
    baseName = cleanProductName(baseName);
    if (item.color && !isAccessory) {
      const colorWords = item.color.split(/\s+/);
      for (const word of colorWords) {
        if (word.length > 2) {
          baseName = baseName.replace(new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i'), '').trim();
        }
      }
      baseName = baseName.replace(/\s{2,}/g, ' ').trim();
    }

    const key = `${collection}|||${baseName}|||${isAccessory ? 'acc' : 'main'}`;
    if (!products.has(key)) {
      products.set(key, { baseName, collection, category, isAccessory, items: [] });
    }
    products.get(key).items.push(item);
  }

  // ── Merge pass: fold trim-code accessory groups into their parent main groups ──
  // e.g., group "Aaron Ec 78"" (acc) merges into group "Aaron" (main)
  // MSI trim items often have a generic collection ("M S International Inc.") while
  // the parent main product uses the real collection name, so we also build a
  // name-only index for cross-collection fallback.
  const nameOnlyIndex = new Map(); // lowercase baseName → first matching main group
  for (const [key, group] of products) {
    if (key.endsWith('|||acc')) continue;
    const nameKey = group.baseName.toLowerCase().trim();
    if (!nameOnlyIndex.has(nameKey)) nameOnlyIndex.set(nameKey, group);
  }

  const keysToDelete = [];
  for (const [key, group] of products) {
    if (!key.endsWith('|||acc')) continue;

    const match = TRIM_MERGE_REGEX.exec(group.baseName);
    if (!match) continue;

    const parentBaseName = match[1].trim();
    const trimDesc = group.baseName.slice(parentBaseName.length).trim(); // e.g., "Ec 78""

    // Try same-collection first, then fall back to any-collection by name
    const parentKey = `${group.collection}|||${parentBaseName}|||main`;
    const parentGroup = products.get(parentKey)
      || nameOnlyIndex.get(parentBaseName.toLowerCase().trim());
    if (!parentGroup) continue;

    // Tag each item so the SKU loop sets variant_type/variant_name correctly
    for (const item of group.items) {
      item._isAccessory = true;
      item._trimDescription = trimDesc;
    }
    parentGroup.items.push(...group.items);
    keysToDelete.push(key);
  }

  for (const key of keysToDelete) {
    products.delete(key);
  }

  return Array.from(products.values());
}

function makeInternalSku(vendorSku, productName) {
  if (vendorSku) {
    return vendorSku.toUpperCase().startsWith('MSI-') ? vendorSku : `MSI-${vendorSku}`;
  }
  const slug = (productName || 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
  return `MSI-${slug}`;
}


// ---------------------------------------------------------------------------
// Main run() — called by the scraper framework
// ---------------------------------------------------------------------------

export async function run(pool, job, source) {
  const connConfig = getConnConfig(source);
  const processedFiles = (source.config || {}).processed_files || [];

  await appendLog(pool, job.id, `Connecting to ${connConfig.host}:${connConfig.port} via FTP as ${connConfig.user}...`);

  let transport;
  let localPath = null;
  let downloadedFileName = null;

  try {
    // ── Step 1: Connect and find files (with retry) ──
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        transport = await createTransport(connConfig);
        break;
      } catch (err) {
        if (attempt === 3) throw err;
        const wait = 5000 * attempt;
        await appendLog(pool, job.id, `FTP attempt ${attempt} failed: ${err.message}. Retrying in ${wait / 1000}s...`);
        await new Promise(r => setTimeout(r, wait));
      }
    }
    await appendLog(pool, job.id, 'FTP connected. Scanning for 832 files...');

    const remoteFiles = await findRemote832Files(transport);
    await appendLog(pool, job.id, `Found ${remoteFiles.length} 832 candidate file(s)`);

    if (remoteFiles.length === 0) {
      await appendLog(pool, job.id, 'No 832 files found on remote server. Nothing to import.');
      return;
    }

    // Log all found files
    for (const f of remoteFiles) {
      const sizeKb = (f.size / 1024).toFixed(1);
      const mod = f.modifiedAt ? new Date(f.modifiedAt).toISOString().slice(0, 19) : 'unknown';
      const already = processedFiles.includes(f.name) ? ' [already processed]' : '';
      await appendLog(pool, job.id, `  ${f.remotePath} (${sizeKb}KB, ${mod})${already}`);
    }

    // Find newest unprocessed file
    const unprocessed = remoteFiles.filter(f => !processedFiles.includes(f.name));
    if (unprocessed.length === 0) {
      await appendLog(pool, job.id, 'All files have been processed already. Nothing new to import.');
      return;
    }

    const target = unprocessed[0];
    downloadedFileName = target.name;
    await appendLog(pool, job.id, `Downloading: ${target.remotePath} (${(target.size / 1024).toFixed(1)}KB)`);

    // ── Step 2: Download ──
    localPath = `/tmp/msi_832_${Date.now()}.edi`;
    await transport.download(target.remotePath, localPath);
    await appendLog(pool, job.id, `Downloaded to ${localPath}`);

  } catch (err) {
    await addJobError(pool, job.id, `FTP error: ${err.message}`);
    await appendLog(pool, job.id, `Connection failed: ${err.message}`);
    throw err;
  } finally {
    if (transport) {
      try { transport.close(); } catch (_) {}
    }
  }

  // ── Step 3: Parse EDI ──
  await appendLog(pool, job.id, 'Parsing EDI 832...');
  const raw = fs.readFileSync(localPath, 'utf-8');
  const catalog = parse832(raw);
  await appendLog(pool, job.id, `Parsed ${catalog.items.length} items from ${catalog.summary.segment_count} segments`);

  if (catalog.items.length === 0) {
    await appendLog(pool, job.id, 'No items found in 832 file. Skipping import.');
    try { fs.unlinkSync(localPath); } catch { }
    return;
  }

  // ── Step 4: Resolve vendor and categories ──
  const vendorResult = await pool.query('SELECT id FROM vendors WHERE code = $1', [VENDOR_CODE]);
  if (!vendorResult.rows.length) {
    throw new Error(`Vendor with code "${VENDOR_CODE}" not found. Create the vendor record first.`);
  }
  const vendorId = vendorResult.rows[0].id;

  const catCache = {};
  const catResult = await pool.query('SELECT id, slug FROM categories');
  for (const row of catResult.rows) catCache[row.slug] = row.id;
  const resolveCatId = (categoryText) => {
    if (!categoryText) return null;
    if (catCache[categoryText]) return catCache[categoryText];
    const slug = CATEGORY_MAP[categoryText.toLowerCase().trim()];
    return slug ? (catCache[slug] || null) : null;
  };

  // ── Step 5: Group and import ──
  const productGroups = groupIntoProducts(catalog.items);
  await appendLog(pool, job.id, `Grouped into ${productGroups.length} products`, { products_found: catalog.items.length });

  let productsCreated = 0, productsUpdated = 0, skusCreated = 0, skusUpdated = 0;
  let pricingUpserted = 0, packagingUpserted = 0, attrsUpserted = 0;

  for (const group of productGroups) {
    let categoryId = resolveCatId(group.category);

    // Override: mosaic products miscategorized by material (EDI GEN/MAC says "Natural Stone" or "Porcelain")
    const _resolvedSlug = CATEGORY_MAP[(group.category || '').toLowerCase().trim()] || group.category;
    if (/^(natural-stone|porcelain-tile|ceramic-tile|tile)$/.test(_resolvedSlug) && MOSAIC_NAME_PATTERN.test(group.baseName)) {
      categoryId = catCache['mosaic-tile'] || categoryId;
    }

    const productRow = await upsertProduct(pool, {
      vendor_id: vendorId,
      name: group.baseName,
      collection: group.collection || '',
      category_id: categoryId,
      description_short: group.items[0].product_name || null,
    });
    const productId = productRow.id;
    if (productRow.is_new) productsCreated++; else productsUpdated++;

    for (const item of group.items) {
      const internalSku = makeInternalSku(item.vendor_sku, item.product_name);
      const vendorSku = item.vendor_sku || internalSku;
      const sellBy = item.sell_by || 'box';
      const isItemAccessory = item._isAccessory || group.isAccessory;
      const variantType = isItemAccessory ? 'accessory' : null;
      const variantName = item._isAccessory
        ? (item._trimDescription || item.color || item.product_name || null)
        : (item.color || item.product_name || null);

      const skuRow = await upsertSku(pool, {
        product_id: productId,
        vendor_sku: vendorSku,
        internal_sku: internalSku,
        variant_name: variantName,
        sell_by: sellBy,
        variant_type: variantType,
      });
      const skuId = skuRow.id;
      if (skuRow.is_new) skusCreated++; else skusUpdated++;

      // Pricing
      if (item.cost || item.retail_price) {
        const priceBasis = sellBy === 'box' ? 'per_sqft' : 'per_unit';
        await upsertPricing(pool, skuId, {
          cost: item.cost || 0,
          retail_price: item.retail_price || Math.round((item.cost || 0) * 2 * 100) / 100,
          price_basis: priceBasis,
          cut_price: item.cut_price || null,
          roll_price: item.roll_price || null,
          cut_cost: item.cut_cost || null,
          roll_cost: item.roll_cost || null,
          roll_min_sqft: item.roll_min_sqft || null,
          map_price: item.map_price || null,
        });
        pricingUpserted++;
      }

      // Correct plainly-wrong carton coverage on box-sold SKUs from the
      // packaging ref — the PO4/SU fallback can store per-PIECE area in
      // sqft_per_box when pieces-per-pack is missing (mirrors msi-unified)
      const _ref = PACKAGING_REF[vendorSku.toUpperCase()] || null;
      const _refCarton = !!(_ref && _ref.pieces_per_box > 0 && _ref.sqft_per_box > 0);
      if (sellBy === 'box' && _refCarton && item.sqft_per_box
          && Math.abs(item.sqft_per_box - _ref.sqft_per_box) > 0.05 * _ref.sqft_per_box) {
        item.sqft_per_box = _ref.sqft_per_box;
        if (!item.pieces_per_box) item.pieces_per_box = _ref.pieces_per_box;
      }

      // Packaging
      if (item.sqft_per_box || item.pieces_per_box || item.weight_per_box_lbs) {
        const bpp = item.packaging?.packs_per_pallet || null;
        const sqftPerPallet = (bpp && item.sqft_per_box) ? bpp * item.sqft_per_box : null;

        await upsertPackaging(pool, skuId, {
          sqft_per_box: item.sqft_per_box || null,
          pieces_per_box: item.pieces_per_box || null,
          weight_per_box_lbs: item.weight_per_box_lbs || null,
          boxes_per_pallet: bpp,
          sqft_per_pallet: sqftPerPallet,
        });
        packagingUpserted++;
      }

      // Attributes
      if (item.color) { await upsertSkuAttribute(pool, skuId, 'color', item.color); attrsUpserted++; }
      if (item.upc) { await upsertSkuAttribute(pool, skuId, 'upc', item.upc); attrsUpserted++; }

      const finishPid = item.descriptions.find(d => d.characteristic_label === 'finish');
      if (finishPid) { await upsertSkuAttribute(pool, skuId, 'finish', finishPid.description); attrsUpserted++; }

      const materialPid = item.descriptions.find(d => d.characteristic_label === 'material');
      if (materialPid) { await upsertSkuAttribute(pool, skuId, 'material', materialPid.description); attrsUpserted++; }

      const thickMea = item.measurements.find(m => m.qualifier === 'TH');
      if (thickMea) { await upsertSkuAttribute(pool, skuId, 'thickness', `${thickMea.value}${thickMea.unit_of_measure || ''}`); attrsUpserted++; }

      const widthMea = item.measurements.find(m => m.qualifier === 'WD');
      const lengthMea = item.measurements.find(m => m.qualifier === 'LN');
      if (widthMea && lengthMea) {
        await upsertSkuAttribute(pool, skuId, 'size', `${widthMea.value}x${lengthMea.value}${lengthMea.unit_of_measure || ''}`);
        attrsUpserted++;
      }

      const stylePid = item.descriptions.find(d => d.characteristic_label === 'style');
      if (stylePid) { await upsertSkuAttribute(pool, skuId, 'style', stylePid.description); attrsUpserted++; }

      const patternPid = item.descriptions.find(d => d.characteristic_label === 'pattern');
      if (patternPid) { await upsertSkuAttribute(pool, skuId, 'pattern', patternPid.description); attrsUpserted++; }

      const wearMea = item.measurements.find(m => m.qualifier === 'WL');
      if (wearMea) { await upsertSkuAttribute(pool, skuId, 'wear_layer', `${wearMea.value}${wearMea.unit_of_measure || 'mil'}`); attrsUpserted++; }

      const weightMea = item.measurements.find(m => m.qualifier === 'WT');
      if (weightMea) { await upsertSkuAttribute(pool, skuId, 'weight', `${weightMea.value}${weightMea.unit_of_measure || 'LB'}`); attrsUpserted++; }

      if (widthMea && !lengthMea) {
        await upsertSkuAttribute(pool, skuId, 'width', `${widthMea.value}${widthMea.unit_of_measure || ''}`);
        attrsUpserted++;
      }

      // Sheet size derivation for mosaic products
      if (categoryId === catCache['mosaic-tile'] && item.sqft_per_box && item.pieces_per_box > 0) {
        const sqftPerSheet = item.sqft_per_box / item.pieces_per_box;
        let sheetSize = null;
        if (sqftPerSheet >= 0.80 && sqftPerSheet <= 1.10) sheetSize = '12x12';
        else if (sqftPerSheet > 1.15 && sqftPerSheet <= 1.35) sheetSize = '12x15';
        else if (sqftPerSheet >= 1.90 && sqftPerSheet <= 2.10) sheetSize = '12x24';
        else if (sqftPerSheet >= 2.15 && sqftPerSheet <= 2.30) sheetSize = '18x18';
        if (sheetSize) {
          await upsertSkuAttribute(pool, skuId, 'sheet_size', sheetSize);
          attrsUpserted++;
        }
      }
    }
  }

  // ── Step 5b: Discontinuation detection (with safety ratio check) ──
  if (catalog.items.length >= 10) {
    const importedSkus = new Set();
    for (const group of productGroups) {
      for (const item of group.items) {
        importedSkus.add(makeInternalSku(item.vendor_sku, item.product_name));
      }
    }

    const activeResult = await pool.query(
      `SELECT s.id, s.internal_sku FROM skus s
       JOIN products p ON s.product_id = p.id
       WHERE p.vendor_id = $1 AND s.status = 'active'`,
      [vendorId]
    );

    // Safety: only deactivate if the imported catalog covers ≥50% of existing active SKUs
    // This prevents mass-deactivation when MSI sends a partial catalog (e.g., just tile, not vinyl)
    const matchCount = activeResult.rows.filter(r => importedSkus.has(r.internal_sku)).length;
    const ratio = activeResult.rows.length > 0 ? matchCount / activeResult.rows.length : 0;

    if (ratio >= 0.5) {
      let deactivated = 0;
      for (const row of activeResult.rows) {
        if (!importedSkus.has(row.internal_sku)) {
          await pool.query(
            `UPDATE skus SET status = 'inactive', updated_at = NOW() WHERE id = $1`,
            [row.id]
          );
          deactivated++;
        }
      }

      if (deactivated > 0) {
        await appendLog(pool, job.id, `Deactivated ${deactivated} SKUs not found in latest 832 (coverage: ${(ratio * 100).toFixed(0)}%)`);
      }
    } else {
      await appendLog(pool, job.id,
        `Skipping discontinuation: only ${matchCount}/${activeResult.rows.length} (${(ratio * 100).toFixed(0)}%) active SKUs found in 832. Likely a partial catalog.`
      );
    }
  }

  // ── Step 5c: Clean up ghost products (0 SKUs) left behind by SKU migration ──
  // When groupIntoProducts changes its grouping (due to name/collection changes in EDI),
  // upsertSku moves SKUs to new products via ON CONFLICT, orphaning old product records.
  const ghostIds = await pool.query(
    `SELECT id FROM products
     WHERE vendor_id = $1
       AND id NOT IN (SELECT DISTINCT product_id FROM skus)`,
    [vendorId]
  );
  if (ghostIds.rows.length > 0) {
    const ids = ghostIds.rows.map(r => r.id);
    // Remove child rows with NO ACTION FK constraints before deleting products
    await pool.query(`DELETE FROM media_assets WHERE product_id = ANY($1)`, [ids]);
    await pool.query(`DELETE FROM products WHERE id = ANY($1)`, [ids]);
    await appendLog(pool, job.id, `Cleaned up ${ids.length} ghost products (0 SKUs, orphaned by SKU migration)`);
  }

  await appendLog(pool, job.id, `Import complete: ${productsCreated} products created, ${productsUpdated} updated, ${skusCreated} SKUs created, ${skusUpdated} updated`, {
    products_created: productsCreated,
    products_updated: productsUpdated,
    skus_created: skusCreated,
  });
  await appendLog(pool, job.id, `  Pricing: ${pricingUpserted}, Packaging: ${packagingUpserted}, Attributes: ${attrsUpserted}`);

  // ── Step 6: Mark file as processed ──
  if (downloadedFileName) {
    const newProcessed = [...processedFiles, downloadedFileName];
    await pool.query(
      `UPDATE vendor_sources SET config = jsonb_set(COALESCE(config, '{}'), '{processed_files}', $1::jsonb), updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [JSON.stringify(newProcessed), source.id]
    );
    await appendLog(pool, job.id, `Marked "${downloadedFileName}" as processed (${newProcessed.length} total files tracked)`);
  }

  // Cleanup temp file
  try { fs.unlinkSync(localPath); } catch { }
}
