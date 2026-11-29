import sys, re, pdfplumber
PDF="ROCA_USA_2027_PRICE_BOOK_PLII_JAN.pdf"
targets=sys.argv[1:]
PRICE=re.compile(r"^\$\d{1,3}(?:,\d{3})*\.\d{2}$")
with pdfplumber.open(PDF) as pdf:
    for t in targets:
        found=False
        for pno,page in enumerate(pdf.pages, start=1):
            words=page.extract_words(y_tolerance=1)
            hit=[w for w in words if t in w["text"].rstrip("*").rstrip(",")]
            if not hit: continue
            found=True
            w=hit[0]; yc=(w["top"]+w["bottom"])/2
            # words within +/-7pt vertical band, sorted by x
            band=sorted([x for x in words if abs((x["top"]+x["bottom"])/2 - yc) <= 7], key=lambda z:z["x0"])
            line=" ".join(z["text"] for z in band)
            prices=[z["text"] for z in band if PRICE.match(z["text"])]
            print(f"[p{pno}] {t}: ROW= {line}")
            if prices: print(f"        prices on row: {prices}")
            break
        if not found: print(f"{t}: NOT FOUND in PDF")
