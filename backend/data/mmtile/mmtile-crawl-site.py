# Crawl mmtilestone.com product pages (urls from sitemap/products/*.xml) and
# save slug -> {item_code, title, gallery (class="product-image" imgs only —
# sibling pills and related-product imgs excluded)} to mmtile-site-images.json.
# Cloudflare 403s python-urllib, so pages are fetched via curl subprocess.
#
#   python3 mmtile-crawl-site.py
import json, os, re, subprocess, time

HERE = os.path.dirname(os.path.abspath(__file__))
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
OUT = os.path.join(HERE, 'mmtile-site-images.json')

urls = []
for i in range(1, 7):
    t = open(os.path.join(HERE, f'sitemap-products-{i}.xml')).read()
    urls += re.findall(r'<loc>(https://mmtilestone\.com/products/[^<]+)</loc>', t)
urls = sorted(set(urls))
print('product urls:', len(urls))

done = {}
if os.path.exists(OUT):
    done = json.load(open(OUT))
    print('resuming, already have', len(done))

def fetch(u, tries=3):
    for i in range(tries):
        r = subprocess.run(['curl', '-s', '-m', '25', '-A', UA, u],
                           capture_output=True, text=True)
        if r.stdout and len(r.stdout) > 15000:
            return r.stdout
        time.sleep(2 + 3 * i)
    return r.stdout or ''

n = 0
for u in urls:
    slug = u.rsplit('/', 1)[1]
    if slug in done:
        continue
    t = fetch(u)
    if len(t) < 15000:
        done[slug] = {'error': f'short response {len(t)}'}
    else:
        gallery = []
        for m in re.finditer(r'<img([^>]*class="product-image"[^>]*)>', t):
            s = re.search(r'src="([^"]+)"', m.group(1))
            if s:
                img = s.group(1).split('?')[0]
                if 'no_image' not in img and img not in gallery:
                    gallery.append(img)
        codes = re.findall(r'Item Code</td><td[^>]*>([A-Z0-9/._ -]+?)</td>', t)
        h5 = re.findall(r'Item Code</h5><div[^>]*>([A-Z0-9/._ -]+?)</div>', t)
        title = re.search(r'<title>([^<]*)</title>', t)
        done[slug] = {
            'item_code': (h5 or codes or [None])[0],
            'codes': sorted(set(codes + h5)),
            'title': title.group(1).strip() if title else None,
            'gallery': gallery,
        }
    n += 1
    if n % 25 == 0:
        json.dump(done, open(OUT, 'w'), indent=0)
        print(f'{n} fetched ({len(done)}/{len(urls)})', flush=True)
    time.sleep(0.35)

json.dump(done, open(OUT, 'w'), indent=0)
ok = sum(1 for v in done.values() if v.get('gallery'))
print(f'done: {len(done)} pages, {ok} with gallery images')
