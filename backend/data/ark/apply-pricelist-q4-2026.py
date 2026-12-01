#!/usr/bin/env python3
"""Apply the ARK Floors Q4-2026 Preferred price list (11/5/2026 PDF) to catalog.json.

Edits catalog.json in place (costs, packaging, discontinued/closeout flags,
drops -> draft, new S12A01 solid Santos, molding piece costs) and adds an
images.json entry for S12A01 (borrows engineered EB12A01 photos - same wood/
color). Re-run import-ark.js afterwards to push into the DB.
"""
import json, sys, os

HERE = os.path.dirname(os.path.abspath(__file__))
CAT = os.path.join(HERE, 'catalog.json')
IMG = os.path.join(HERE, 'images.json')

# internal sku (sans ARK-) -> (cost, sqft_box, lbs_box, box_per_pallet)  None = keep
COSTS = {
    'EB07A01': (2.99, 33.70, 60, 40), 'EB07A02': (2.99, 33.70, 60, 40),
    'EB07A03': (2.99, 33.70, 60, 40), 'EB07A04': (2.99, 33.70, 60, 40),
    'EB44A02': (4.19, 33.70, 55, 40), 'EB44A08': (4.19, 33.70, 55, 40),
    'EB08A01-3M': (4.49, 33.70, 62, 40), 'EB08A01-N': (3.99, 33.70, 62, 40),
    'EB08A01-N-3M': (4.49, 33.70, 62, 40), 'EB08A02': (3.99, 33.70, 62, 40),
    'EB11A01': (4.39, 33.70, 60, 40), 'EB12A01': (4.99, 33.70, 60, 40),
    'EB10A01': (4.49, 32.87, 62, 40), 'EB10A02': (4.49, 32.87, 62, 40),
    'EB10A03': (4.49, 32.87, 62, 40), 'EB35J01': (4.79, 32.88, 60, 48),
    'S07B03': (3.39, 25.20, 62, 52), 'S07B04': (3.39, 25.20, 62, 52),
    'S08B01': (5.99, 25.50, 92, 44), 'S08B01-N': (5.99, 25.58, 92, 44),
    'S08B02': (5.99, 25.50, 92, 44),
    'S10B01': (7.29, 25.83, 95, 44), 'S10B02': (7.29, 25.83, 95, 44),
    'S08A01': (6.99, 22.56, 85, 48), 'S08A01-N': (6.99, 22.56, 85, 48),
    'S08A02': (6.99, 22.56, 85, 48),
    'D02EB02A01': (3.19, 33.70, 60, 48),
    'D02EC36K01': (3.39, 31.97, 44, 54), 'D02EC36K20': (3.39, 31.97, 44, 54),
    'D02EC36K21': (3.39, 31.97, 44, 54), 'D02EC36K25': (3.39, 31.97, 44, 54),
    'D02EC02K27': (3.39, 31.97, 44, 54),
    'D03EB02A05': (3.19, 33.70, 60, 48), 'D03EB02A06': (3.19, 33.70, 60, 48),
    'D03EB02A13': (3.19, 33.70, 60, 48),
    'EE01L10': (4.99, 23.32, 60, 40), 'EE01L12': (4.99, 23.32, 60, 40),
    'EE01L13': (4.99, 23.32, 60, 40), 'EE01L15': (4.99, 23.32, 60, 40),
    'EA07L08': (1.99, 23.19, 60, 50),
    'EH01A05': (1.99, 33.70, 62, 40), 'EH01A03': (2.29, 33.70, 62, 40),
    'EH01A07': (2.29, 33.70, 62, 40), 'EH01A21': (2.29, 33.70, 62, 40),
    'EH01L05': (2.99, 31.09, 60, 45),
    'EE01L11': (3.49, 23.32, 60, 40), 'EE01L14': (3.49, 23.32, 60, 40),
    # discontinued-collection final-sale items (stay draft)
    'EB16A01': (1.99, 32.9, None, None), 'EK02A04': (1.99, 39.4, None, None),
    'D03EB02A09': (1.99, 33.7, None, None), 'EH01I03-L': (1.99, 25.58, None, None),
    'EH01I12-L': (1.99, 25.58, None, None), 'EK19E05': (1.50, 40, None, None),
}

# products newly flagged *discontinued* on the preferred sheet (still priced/sellable)
DISC_ACTIVE_PRODUCTS = {
    'Genuine Mahogany Natural', 'Genuine Mahogany Cocoa', 'Genuine Mahogany Sable',
    'Genuine Mahogany Silver', 'Kuku Cigar Walnut Natural',
    'Genuine Mahogany Sable (Solid)', 'Genuine Mahogany Silver (Solid)',
}
# gone from the Q4 list entirely -> draft
DROP_PRODUCTS = {'Oak Saddle', 'Oak Pearl'}
DROP_SKUS = {'S07A03'}  # 4-3/4" solid Mahogany Sable width gone; 3-5/8" remains

MOLDING_COSTS = {  # set -> code -> cost (Q4 page 3, effective 11/1/2026)
    'A': {'QR': 40, 'RD': 69, 'TM': 69, 'EC': 69, 'SN': 93},
    'B': {'QR': 40, 'RD': 77, 'TM': 77, 'EC': 77, 'SN': 125},
}

cat = json.load(open(CAT))
changes = []

# vendor code: DB vendors were renumbered (ARK -> 353); keep catalog in sync so
# the import updates the existing vendor instead of inserting a duplicate.
if cat['vendor']['code'] != '353':
    changes.append(f"vendor.code {cat['vendor']['code']} -> 353")
    cat['vendor']['code'] = '353'

seen = set()
for p in cat['products']:
    if p['name'] in DISC_ACTIVE_PRODUCTS:
        if not p.get('discontinued'):
            p['discontinued'] = True
            changes.append(f"product disc: {p['name']}")
    if p['name'] in DROP_PRODUCTS:
        p['status'] = 'draft'
        p['discontinued'] = True
        for s in p['skus']:
            s['status'] = 'draft'
        changes.append(f"product DROP->draft: {p['name']}")
    for s in p['skus']:
        key = s['internal_sku'].replace('ARK-', '')
        if key in DROP_SKUS:
            s['status'] = 'draft'
            changes.append(f"sku DROP->draft: {key}")
        if key in COSTS:
            seen.add(key)
            cost, sqft, lbs, bpp = COSTS[key]
            if abs(s['cost'] - cost) > 1e-9:
                changes.append(f"cost {key}: {s['cost']} -> {cost}")
                s['cost'] = cost
            if sqft is not None: s['sqft_box'] = sqft
            if lbs is not None: s['lbs_box'] = lbs
            if bpp is not None: s['box_per_pallet'] = bpp

missing = set(COSTS) - seen
if missing:
    sys.exit(f"ABORT: price-list skus not found in catalog: {sorted(missing)}")

# new Q4 item: Santos Mahogany solid 4-3/4"
if not any(s['internal_sku'] == 'ARK-S12A01' for p in cat['products'] for s in p['skus']):
    cat['products'].append({
        'collection': 'Elegant Exotic', 'construction': 'Solid',
        'category': 'solid-hardwood', 'name': 'Santos Mahogany Natural (Solid)',
        'species': 'Santos Mahogany', 'color': 'Natural',
        'material': 'Solid Hardwood', 'surface_texture': None,
        'status': 'active', 'closeout': False, 'discontinued': False,
        'molding_set': 'B',
        'skus': [{
            'vendor_sku': 'ARK-S12A01', 'internal_sku': 'ARK-S12A01',
            'variant_name': None, 'size': '3/4" x 4-3/4"',
            'cost': 7.49, 'sqft_box': 22.77, 'lbs_box': 85, 'box_per_pallet': 48,
            'thickness': '3/4"', 'wear_layer': None, 'width': '4-3/4"',
            'length': "1'-6' RL Avg 2.3'", 'lwt_mm': 'RL(2121)*123*18',
            'status': 'active', 'closeout': False,
        }],
    })
    changes.append('NEW product: Santos Mahogany Natural (Solid) S12A01 @7.49')

for setkey, pieces in MOLDING_COSTS.items():
    for piece in cat['molding_sets'][setkey]['pieces']:
        new = pieces[piece['code']]
        if piece['cost'] != new:
            changes.append(f"molding {setkey}/{piece['code']}: {piece['cost']} -> {new}")
            piece['cost'] = new

json.dump(cat, open(CAT, 'w'), indent=2, ensure_ascii=False)

img = json.load(open(IMG))
if 'S12A01' not in img and 'EB12A01' in img:
    e = dict(img['EB12A01'])
    e['description'] = None  # engineered description doesn't apply to the solid
    img['S12A01'] = e
    json.dump(img, open(IMG, 'w'), indent=2, ensure_ascii=False)
    changes.append('images: S12A01 <- EB12A01 photos (same wood/color)')

print(f'{len(changes)} changes:')
for c in changes:
    print(' ', c)
