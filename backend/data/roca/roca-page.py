import sys, pdfplumber
PDF="ROCA_USA_2027_PRICE_BOOK_PLII_JAN.pdf"
pages=[int(x) for x in sys.argv[1:]]
with pdfplumber.open(PDF) as pdf:
    for pno in pages:
        print(f"\n========== PAGE {pno} ==========")
        print(pdf.pages[pno-1].extract_text(layout=True, x_density=6))
