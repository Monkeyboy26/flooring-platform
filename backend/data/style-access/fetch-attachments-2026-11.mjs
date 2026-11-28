// Fetch Style Access "Upcoming pricing - Effective 11/16/26" attachments via IMAP (sales@)
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import fs from 'fs';
import path from 'path';

const envText = fs.readFileSync('/Users/kianassarpour/Desktop/flooring-platform/.env', 'utf8');
const env = Object.fromEntries(envText.split('\n').filter(l => l.includes('=') && !l.startsWith('#')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

const OUT_DIR = '/Users/kianassarpour/Desktop/flooring-platform/backend/data/style-access';
fs.mkdirSync(OUT_DIR, { recursive: true });

const client = new ImapFlow({
  host: 'imap.gmail.com',
  port: 993,
  secure: true,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  logger: false,
});

await client.connect();
const mailboxes = ['INBOX', '[Gmail]/All Mail'];
let found = false;
for (const box of mailboxes) {
  const lock = await client.getMailboxLock(box).catch(() => null);
  if (!lock) continue;
  try {
    const uids = await client.search({ subject: "Upcoming pricing", since: new Date("2026-11-27") }, { uid: true });
    console.log(`${box}: ${uids ? uids.length : 0} matches for fwd subject`);
    if (!uids || !uids.length) continue;
    for (const uid of uids) {
      const msg = await client.fetchOne(uid, { envelope: true, source: true }, { uid: true });
      const subj = msg.envelope.subject || '';
      console.log(`  uid=${uid} date=${msg.envelope.date?.toISOString?.()} subj="${subj}"`);
      if (!/upcoming pricing|tier 4|price/i.test(subj)) continue;
      const parsed = await simpleParser(msg.source);
      for (const att of parsed.attachments || []) {
        if (!/xlsx|docx/i.test(att.filename || '')) continue;
        const dest = path.join(OUT_DIR, att.filename.replace(/[^\w. -]/g, '_'));
        fs.writeFileSync(dest, att.content);
        console.log(`  saved ${dest} (${att.content.length} bytes)`);
        found = true;
      }
    }
    if (found) break;
  } finally {
    lock.release();
  }
}
await client.logout();
console.log(found ? 'DONE' : 'NOT FOUND in sales@ — needs forward from gmail account');
