# Parse the MM Tile & Stone Q2-2026 wholesale price book -> mmtile-raw.json
#
# Layout: one collection per page (title under "Click for Index"), one or more
# borderless tables per page, each preceded by a section banner (FIELD TILES /
# MOSAICS / MOLDINGS / ...) and a header row:
#   Item Code | Collection | Material | Type | Size | Thickness | Finish |
#   Description | Price | Sold By
# Cells are center-aligned under the headers and wrap vertically (e.g. the
# Checkers two-color descriptions, "Box 5 PC each (22.5 Sq.ft.)" sold-by).
# Strategy: positional words -> lines -> columns via midpoints of the header
# token centers; a line whose col0 looks like an item code anchors a row;
# orphan lines within a small vertical gap merge into the nearest anchor.
#
#   python3 parse-mmtile-pricelist.py
import json, os, re
import pdfplumber

HERE = os.path.dirname(os.path.abspath(__file__))
PDF = os.path.join(HERE, 'MM-TILE-Q2-2026.pdf')

COLS = ['item_code', 'collection', 'material', 'type', 'size',
        'thickness', 'finish', 'description', 'price', 'sold_by']
# header token -> column index (first token of each header label)
# 'Colection' = vendor typo on the porcelain pages; Thickness is optional
# (Zellige page omits it)
HDR_TOKENS = {'Item': 0, 'Collection': 1, 'Colection': 1, 'Material': 2,
              'Type': 3, 'Size': 4, 'Thickness': 5, 'Finish': 6,
              'Description': 7, 'Price': 8, 'Sold': 9}
CODE_RE = re.compile(r'^[A-Z0-9][A-Z0-9/._\-]{3,}$')
FOOTER_RE = re.compile(r'ALL PRICES ARE SUBJECT', re.I)
# section banners like "FIELD TILES Thassos White (Greek)" / "MOSAICS Cappuccino"
BANNER_RE = re.compile(
    r'\b(FIELD TILES?|MOSAICS?|MOLDINGS?|BORDERS?|PAVERS?|COPINGS?|LEDGERS?|'
    r'SPECIAL|WATERJET|PATTERNS?|SETS|LARGE SIZE|TILES)\b')
LINE_TOL = 2.5      # words within this vertical distance share a line
ATTACH_TOL = 11.0   # orphan line attaches to an anchor row within this gap

rows_out, orphans_out = [], []

def group_lines(words):
    lines = []
    for w in sorted(words, key=lambda w: (w['top'], w['x0'])):
        if lines and abs(w['top'] - lines[-1]['top']) <= LINE_TOL:
            lines[-1]['words'].append(w)
        else:
            lines.append({'top': w['top'], 'words': [w]})
    for ln in lines:
        ln['text'] = ' '.join(x['text'] for x in sorted(ln['words'], key=lambda w: w['x0']))
    return lines

with pdfplumber.open(PDF) as pdf:
    for pi, page in enumerate(pdf.pages):
        if pi < 5:   # cover, index x2, terms x2
            continue
        words = page.dedupe_chars(tolerance=1).extract_words()
        lines = group_lines(words)

        # page title: first line after "Click for Index"
        title = None
        for i, ln in enumerate(lines):
            if 'Click for Index' in ln['text']:
                if i + 1 < len(lines):
                    title = lines[i + 1]['text']
                break

        # locate header lines and their column centers
        headers = []  # (top, centers[10])
        for ln in lines:
            toks = {w['text']: w for w in ln['words']}
            if 'Item' in toks and 'Sold' in toks and 'Price' in toks:
                centers = [None] * 10
                for t, ci in HDR_TOKENS.items():
                    if t in toks:
                        w = toks[t]
                        centers[ci] = (w['x0'] + w['x1']) / 2
                if sum(c is not None for c in centers) >= 8:
                    headers.append((ln['top'], centers))
        if not headers:
            continue

        # section banner: nearest non-header line above each header
        banners = []
        for htop, _ in headers:
            banner = None
            for ln in lines:
                if ln['top'] < htop - 3 and not FOOTER_RE.search(ln['text']) \
                   and 'Click for Index' not in ln['text'] and ln['text'] != title \
                   and not re.match(r'^2026', ln['text']):
                    banner = ln['text']
            banners.append(banner)

        def table_for(top):
            """index of the header governing a line at this y."""
            idx = None
            for i, (htop, _) in enumerate(headers):
                if top > htop + 2:
                    idx = i
            return idx

        # bucket data lines per table, assign words to columns
        anchors = []   # row dicts
        orphan_lines = []
        for ln in lines:
            ti = table_for(ln['top'])
            if ti is None or FOOTER_RE.search(ln['text']):
                continue
            if BANNER_RE.search(ln['text']):   # next table's banner/subtitle
                continue
            _, centers = headers[ti]
            # boundaries over present columns only (Thickness may be absent)
            present = [i for i in range(10) if centers[i] is not None]
            bounds = [(centers[present[j]] + centers[present[j + 1]]) / 2
                      for j in range(len(present) - 1)]
            cells = [[] for _ in range(10)]
            for w in sorted(ln['words'], key=lambda w: w['x0']):
                cx = (w['x0'] + w['x1']) / 2
                j = 0
                while j < len(bounds) and cx > bounds[j]:
                    j += 1
                cells[present[j]].append(w['text'])
            cells = [' '.join(c).strip() for c in cells]
            rec = {'top': ln['top'], 'table': ti, 'cells': cells, 'text': ln['text']}
            # anchor: first token of col0 is an item code (trailing junk like
            # "QNBGTIL1205 - H" collapses into the code)
            tok0 = (cells[0].split() or [''])[0]
            if CODE_RE.match(tok0):
                rec['cells'][0] = cells[0].replace(' ', '')
                anchors.append(rec)
            else:
                orphan_lines.append(rec)

        # attach orphans to nearest anchor in same table within tolerance
        for o in orphan_lines:
            cands = [a for a in anchors if a['table'] == o['table']
                     and abs(a['top'] - o['top']) <= ATTACH_TOL]
            if not cands:
                if o['text'].strip():
                    orphans_out.append({'page': pi + 1, 'text': o['text']})
                continue
            a = min(cands, key=lambda a: abs(a['top'] - o['top']))
            before = o['top'] < a['top']
            for ci in range(10):
                if o['cells'][ci]:
                    if a['cells'][ci]:
                        a['cells'][ci] = (o['cells'][ci] + ' ' + a['cells'][ci]) if before \
                                         else (a['cells'][ci] + ' ' + o['cells'][ci])
                    else:
                        a['cells'][ci] = o['cells'][ci]

        for a in anchors:
            row = dict(zip(COLS, a['cells']))
            # long descriptions spill into the price zone: keep only money
            # tokens in price, push the residue back onto description
            toks = [t for t in row['price'].split() if t != '/SF']
            money = [t for t in toks if re.match(r'^\$[\d,]+(\.\d+)?$', t)]
            resid = [t for t in toks if not re.match(r'^\$[\d,]+(\.\d+)?$', t)]
            row['price'] = money[0] if money else ''
            if len(set(money)) > 1:
                row['price_extra'] = money[1:]
            if resid:
                row['description'] = (row['description'] + ' ' + ' '.join(resid)).strip()
            row['page'] = pi + 1
            row['page_title'] = title
            row['section'] = banners[a['table']]
            rows_out.append(row)

with open(os.path.join(HERE, 'mmtile-raw.json'), 'w') as f:
    json.dump({'rows': rows_out, 'orphans': orphans_out}, f, indent=1)

print('rows:', len(rows_out))
print('orphans:', len(orphans_out))
from collections import Counter
print('\nsold_by values:')
for k, n in Counter(re.sub(r'\d+(\.\d+)?', '#', r['sold_by']) for r in rows_out).most_common():
    print(f'  {n:5d}  {k}')
noprice = [r for r in rows_out if not re.search(r'\d', r['price'] or '')]
print('\nrows missing price:', len(noprice))
for r in noprice[:25]:
    print('   p%-3d %s | %s | %s | %s' % (r['page'], r['item_code'], r['type'], r['description'], r['sold_by']))
print('rows missing collection:', sum(1 for r in rows_out if not r['collection']))
print('\nmaterials:', Counter(r['material'] for r in rows_out).most_common(15))
print('\ntypes:', Counter(r['type'] for r in rows_out).most_common(20))
