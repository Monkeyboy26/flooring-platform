#!/usr/bin/env python3
"""Parse the Cal Tile Center (CTC) dealer-net price list PDF into raw rows.

Structure: catalog is a sequence of product blocks. Every block has a
"SIZE COLOR PRICE" column header; the block title is the line(s) above it
(usually "MFG. <manufacturer> <series>", sometimes a bare series name).
Data rows are the lines carrying a "$ <price> <unit>" between that header and
the next block. Non-row lines (Description / Packaging Information / color
labels / page numbers) are captured verbatim as block_text for the JS onboard
step to mine sqft-per-box / pieces from.

Output: ctc-raw.json  { rows:[...], blocks:[...] }
Core tile pages only (3..38, 0-indexed 2..37). Slabs (39-42) and KIESEL
setting materials (44) are parsed into separate sections for optional onboard.

  python3 parse-ctc-pricelist.py
"""
import pdfplumber, json, re, sys, os

HERE = os.path.dirname(os.path.abspath(__file__))
PDF = os.path.join(HERE, "ctc-pricelist-2026-06.pdf")

# A data row: anything ending in "$ <price> <unit>".
PRICE_RE = re.compile(r'^(?P<name>.*?)\$\s*(?P<price>[\d][\d.,]*)\s*(?P<unit>[A-Za-z0-9/.\s&]*?)\s*$')
ANCHOR_RE = re.compile(r'size\s+color\s+price', re.I)
MFG_RE = re.compile(r'^MFG\.?\s+(.+)$', re.I)
PAGENUM_RE = re.compile(r'^\d{1,3}$')
SECTION_LETTER_RE = re.compile(r'^[A-Z]$')  # alphabetical dividers A, B, C ...

# Leading size token: 12X12 / 12.6X40 / 2,5" X 8" / 20"w x 12"h / 10x10" /
# ½X12 / 7X8 / 23.5X23.5 / 17"x17" / 9x 11" / 47X106 / 12"x12"
# w/h must attach directly to the number/quote (e.g. 20"w x 12"h) — never
# across a space, or it would eat the first letter of a color like WHITE.
SIZE_RE = re.compile(
    r'^\s*((?:\d+[.,]?\d*|[½¼¾])["”\']?[wWhH]?\s*[xX]\s*'
    r'(?:\d+[.,]?\d*|[½¼¾])["”\']?[wWhH]?)'
)

# "$price unit" where unit may trail the catalog wording; recognised units
UNIT_WORDS = re.compile(r'(s\s*/\s*f|sf|sheet|ea|/?\s*pc|piece|slab|ln\.?\s*ft|in\.?\s*ft)', re.I)


def norm(s):
    return re.sub(r'\s+', ' ', s or '').strip()


def is_row(line):
    """Line carries a price AND ends with a recognised unit."""
    m = PRICE_RE.match(line)
    if not m:
        return None
    unit = m.group('unit')
    # require the trailing text look like a unit (guards against stray $ in prose)
    if not unit or not UNIT_WORDS.search(unit):
        # allow bare "$ 500.00 X SLAB" style already covered; also allow
        # the slab list rows which have no unit handled elsewhere
        return None
    return m


def split_size(name_part):
    m = SIZE_RE.match(name_part)
    if not m:
        return None, norm(name_part)
    size = norm(m.group(1))
    rest = norm(name_part[m.end():])
    return size, rest


def main():
    with pdfplumber.open(PDF) as pdf:
        pages = [(i, (pg.extract_text() or '')) for i, pg in enumerate(pdf.pages)]

    # flatten to (page, line)
    lines = []
    for pageno, txt in pages:
        for raw in txt.split('\n'):
            l = raw.rstrip()
            if l.strip():
                lines.append((pageno, l.strip()))

    # anchor indices (SIZE COLOR PRICE)
    anchors = [i for i, (_, l) in enumerate(lines) if ANCHOR_RE.search(l)]

    blocks = []
    for ai, start in enumerate(anchors):
        end = anchors[ai + 1] if ai + 1 < len(anchors) else len(lines)
        pageno = lines[start][0]

        # header: the line directly above the anchor is the title (skipping
        # page-number / section-letter noise). A few blocks carry a two-line
        # title (e.g. "VALMORI SERIES" / "LE CRETE", or a bare series above a
        # bare "MFG. <maker>"); pull the line above too when it looks like part
        # of the title. Never walk into packaging/color-label prose.
        def above(idx):
            while idx >= 0:
                p, l = lines[idx]
                if PAGENUM_RE.match(l) or SECTION_LETTER_RE.match(l):
                    idx -= 1
                    continue
                return idx, l
            return -1, ''

        j1, l1 = above(start - 1)
        hdr = []
        if l1 and not is_row(l1) and not ANCHOR_RE.search(l1):
            hdr.append(l1)
            j2, l2 = above(j1 - 1)
            TITLE_TAIL = re.compile(r'(SERIES|VALMORI)$', re.I)
            mfg_no_series = MFG_RE.match(l1) and len(norm(MFG_RE.match(l1).group(1)).split()) == 1
            if l2 and not is_row(l2) and not ANCHOR_RE.search(l2):
                # pull second line when: current is a bare series above "MFG. X",
                # or the line above ends in SERIES (two-line series title)
                if MFG_RE.match(l2) or TITLE_TAIL.search(l2) or mfg_no_series:
                    hdr.insert(0, l2)
        header_text = norm(' '.join(hdr))

        manufacturer = ''
        series = header_text
        mm = MFG_RE.match(header_text)
        if mm:
            series = norm(mm.group(1))

        # rows + block_text between anchor and next anchor
        STOP_RE = re.compile(r'(WHOLESALE PRICE LIST|WE ARE DISTRIBUTOR|HYDROFINISHING|HYDRO FINISH|COVERLAM|^VANITY$|FABRICATION GENERAL TERMS)', re.I)
        rows, block_text = [], []
        cur_subsection = ''
        for k in range(start + 1, end):
            p, l = lines[k]
            if MFG_RE.match(l):
                break  # a bare-series block with its own rows but MFG starts next
            if STOP_RE.search(l):
                break  # end of the tile catalog — slab list / labor / vanity follow
            m = is_row(l)
            if m:
                name_part = norm(m.group('name'))
                size, rest = split_size(name_part)
                rows.append({
                    'page': p,
                    'series': series,
                    'manufacturer_raw': manufacturer,  # filled by header parse below
                    'header_text': header_text,
                    'size': size or '',
                    'name': rest,
                    'price_raw': m.group('price'),
                    'unit_raw': norm(m.group('unit')),
                    'subsection': cur_subsection,
                })
            else:
                if l.strip().upper() in ('TRIM', 'MOSAIC', 'TRIM:', 'BORDER', 'DECO'):
                    cur_subsection = l.strip().upper()
                if not (PAGENUM_RE.match(l) or SECTION_LETTER_RE.match(l)):
                    block_text.append(l)

        blocks.append({
            'page': pageno,
            'anchor_header': header_text,
            'series': series,
            'block_text': norm(' '.join(block_text)),
            'n_rows': len(rows),
            'rows': rows,
        })

    all_rows = [r for b in blocks for r in b['rows']]

    # ── Porcelain slab list (128x65 panels) + Coverlam tops ──────────────────
    full = '\n'.join(l for _, l in lines)
    slab_rows = []
    # the 128x65 wholesale list: lines "NAME $ PRICE" between the list header
    # and the "FOR DELIVERY" footer
    m = re.search(r'128X65.*?WHOLESALE PRICE LIST(.*?)\*\* FOR DELIVERY', full, re.S | re.I)
    if m:
        for l in m.group(1).split('\n'):
            mm = re.match(r'^(.*?)\$\s*([\d.,]+)\s*$', l.strip())
            if mm and mm.group(1).strip():
                slab_rows.append({'kind': 'panel', 'size': '128" x 65"',
                                  'name': norm(mm.group(1)), 'price_raw': mm.group(2),
                                  'unit_raw': 'slab'})
    # Coverlam tops: "<NAME> - COVERLAM TOP" then "$ 995/Slab"
    for mm in re.finditer(r'([A-Z][A-Z\s]+?)\s*-\s*COVERLAM TOP\s*\$\s*([\d.,]+)\s*/\s*Slab', full, re.I):
        slab_rows.append({'kind': 'coverlam', 'size': 'Coverlam Top',
                          'name': norm(mm.group(1)) + ' Coverlam Top',
                          'price_raw': mm.group(2), 'unit_raw': 'slab'})

    # ── KIESEL setting materials (page 44) ───────────────────────────────────
    # two-column grout/caulk table flattened by pdfplumber; pull every
    # "<NAME> <price>" pair (prices are comma-decimal: 24,90 -> 24.90)
    kiesel_rows = []
    kblock = re.search(r'PRODUCTS PRICE PRODUCTS PRICE(.*?)(SPECIAL DISCOUNT WILL APPLY|HYDROFINISHING)', full, re.S | re.I)
    if kblock:
        ktext = re.sub(r'\n', ' ', kblock.group(1))
        # split into name/price tokens; each price terminates the preceding name
        for mm in re.finditer(r'(.+?)\s(\d{1,3},\d{2})(?=\s|$)', ktext):
            name = norm(mm.group(1))
            name = re.sub(r'^(IS\s+)?', '', name).strip()  # drop right-column "IS " lead
            name = re.sub(r'\bLBS\.?\s*$', '', name).strip()  # stray wrapped unit
            if len(name) < 4:
                continue
            kiesel_rows.append({'name': name, 'price_raw': mm.group(2), 'unit_raw': 'ea'})

    out = {'blocks': blocks, 'rows': all_rows, 'slab_rows': slab_rows, 'kiesel_rows': kiesel_rows}
    with open(os.path.join(HERE, 'ctc-raw.json'), 'w') as f:
        json.dump(out, f, indent=1, ensure_ascii=False)

    # summary
    print(f"blocks: {len(blocks)}  rows: {len(all_rows)}")
    units = {}
    for r in all_rows:
        u = r['unit_raw'].upper()
        units[u] = units.get(u, 0) + 1
    print("units:", dict(sorted(units.items(), key=lambda x: -x[1])))
    nosize = [r for r in all_rows if not r['size']]
    print(f"rows with no size parsed: {len(nosize)}")
    for r in nosize[:25]:
        print(f"   p{r['page']} [{r['series'][:30]}] name={r['name'][:50]!r} price={r['price_raw']} {r['unit_raw']}")
    print(f"slab_rows: {len(out['slab_rows'])}  kiesel_rows: {len(out['kiesel_rows'])}")
    print("\n--- SLAB rows ---")
    for r in out['slab_rows']:
        print(f"   [{r['kind']}] {r['name']:<40} ${r['price_raw']} {r['size']}")
    print("\n--- KIESEL rows ---")
    for r in out['kiesel_rows']:
        print(f"   {r['name']:<55} ${r['price_raw']}")
    print("\n--- blocks (page / #rows / series) ---")
    for b in blocks:
        print(f"  p{b['page']:>2} n={b['n_rows']:>2}  {b['series'][:60]}")


if __name__ == '__main__':
    main()
