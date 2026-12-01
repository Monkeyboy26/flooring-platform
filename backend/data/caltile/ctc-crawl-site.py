#!/usr/bin/env python3
"""Crawl caltilecenter.com Wix store product pages for galleries.

URLs come from store-products-sitemap.xml. The product gallery is the set of
media-account-scoped images (static.wixstatic.com/media/402758_*~mv2*.{jpg,png})
— bare-hash assets are site chrome (logo/banners) and are excluded. Wix 200s
plain curl with a browser UA. Resumable -> ctc-site-images.json.

  python3 ctc-crawl-site.py
"""
import json, os, re, subprocess, time

HERE = os.path.dirname(os.path.abspath(__file__))
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
OUT = os.path.join(HERE, 'ctc-site-images.json')
SITEMAP = os.path.join(HERE, 'ctc-store-sitemap.xml')

urls = sorted(set(re.findall(r'<loc>(https://www\.caltilecenter\.com/product-page/[^<]+)</loc>',
                             open(SITEMAP).read())))
print('product urls:', len(urls))

done = json.load(open(OUT)) if os.path.exists(OUT) else {}
print('resuming, already have', len(done))

GALLERY_RE = re.compile(r'https://static\.wixstatic\.com/media/402758_[A-Za-z0-9_~.%-]+\.(?:jpg|jpeg|png|webp)', re.I)
TITLE_RE = re.compile(r'<meta property="og:title" content="([^"]*)"', re.I)


def fetch(u, tries=3):
    for i in range(tries):
        r = subprocess.run(['curl', '-s', '-m', '30', '-A', UA, u], capture_output=True, text=True)
        if r.stdout and len(r.stdout) > 20000:
            return r.stdout
        time.sleep(2)
    return None


for n, u in enumerate(urls):
    slug = u.rsplit('/', 1)[-1]
    if slug in done:
        continue
    html = fetch(u)
    if not html:
        print('  FAIL', slug); continue
    # strip querystrings/dedupe, keep original (highest-res) asset id
    gallery = []
    seen = set()
    for m in GALLERY_RE.findall(html):
        base = m.split('/v1/')[0]
        if base not in seen:
            seen.add(base); gallery.append(base)
    title = TITLE_RE.search(html)
    done[slug] = {'url': u, 'title': title.group(1) if title else '', 'gallery': gallery}
    if (n + 1) % 20 == 0:
        json.dump(done, open(OUT, 'w'), indent=1)
        print(f'  {n+1}/{len(urls)} ... {slug} ({len(gallery)} imgs)')
    time.sleep(0.4)

json.dump(done, open(OUT, 'w'), indent=1)
tot = sum(len(v['gallery']) for v in done.values())
print(f'done: {len(done)} pages, {tot} gallery images')
