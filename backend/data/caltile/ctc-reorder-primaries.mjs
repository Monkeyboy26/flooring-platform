// Reorder CTC product-level media per the vision picks (ctc-primary-picks.json):
// promote the best flat tile-face to PRIMARY, mark room scenes as LIFESTYLE, the
// rest ALTERNATE. Idempotent. Picks: [{id, bestIndex, sceneIndices, noSwatch}].
//
//   node ctc-reorder-primaries.mjs [--apply]
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'flooring_pim', user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
});
const APPLY = process.argv.includes('--apply');
const picks = JSON.parse(fs.readFileSync(path.join(__dirname, 'ctc-primary-picks.json'), 'utf8'));

async function main() {
  let changed = 0, same = 0;
  for (const p of picks) {
    const { rows } = await pool.query(
      `SELECT id, url, asset_type, sort_order FROM media_assets
       WHERE product_id=$1 AND source='caltilecenter.com' ORDER BY sort_order`, [p.id]);
    if (!rows.length) continue;
    const bi = Math.min(Math.max(0, p.bestIndex | 0), rows.length - 1);
    const scenes = new Set((p.sceneIndices || []).filter(i => i !== bi));
    for (let i = 0; i < rows.length; i++) {
      const want_type = i === bi ? 'primary' : (scenes.has(i) ? 'lifestyle' : 'alternate');
      // primary floats to the front; everything else keeps relative order after it
      const want_sort = i === bi ? -1 : i;
      if (rows[i].asset_type === want_type && rows[i].sort_order === want_sort) { same++; continue; }
      if (APPLY) await pool.query(`UPDATE media_assets SET asset_type=$1, sort_order=$2 WHERE id=$3`,
        [want_type, want_sort, rows[i].id]);
      changed++;
    }
  }
  console.log(`${APPLY ? 'Applied' : 'DRY'} reorder: ${changed} assets changed, ${same} already correct, over ${picks.length} products`);
  // sanity: exactly one primary per product
  const { rows: multi } = await pool.query(
    `SELECT p.collection, count(*) FILTER (WHERE m.asset_type='primary') np
     FROM media_assets m JOIN products p ON p.id=m.product_id JOIN vendors v ON v.id=p.vendor_id
     WHERE v.code='CTC' AND m.source='caltilecenter.com' GROUP BY p.id,p.collection HAVING count(*) FILTER (WHERE m.asset_type='primary')<>1`);
  if (multi.length) console.log('WARN products without exactly 1 primary:', multi.map(r => `${r.collection}:${r.np}`).join(', '));
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
