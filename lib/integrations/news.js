const axios = require('axios');
const { safeHttpUrl, clip } = require('../util');

const GN = 'hl=en-IN&gl=IN&ceid=IN:en';
const search = q => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&${GN}`;

const CATEGORIES = {
  india:        { label: 'India',               url: `https://news.google.com/rss?${GN}` },
  chhattisgarh: { label: 'Chhattisgarh & Bastar', url: search('Chhattisgarh OR Bastar OR Dantewada when:2d') },
  governance:   { label: 'Governance & Policy', url: search('"district collector" OR "state government" OR "central government" policy India when:2d') },
  development:  { label: 'Schemes & Development', url: search('MGNREGA OR "PM Awas" OR "Jal Jeevan" OR Anganwadi OR "tribal welfare" OR "Swachh Bharat" when:3d') },
};

function decode(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '').trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : '';
}

function parseRss(xml, limit = 12) {
  const seen = new Set();
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = m[1];
    let title = tag(block, 'title');
    const trailing = title.match(/ - ([^-]+)$/);
    let source = tag(block, 'source') || (trailing ? trailing[1].trim() : '');
    const suffix = ` - ${source}`;
    if (source && title.endsWith(suffix)) title = title.slice(0, -suffix.length);
    const link = safeHttpUrl(tag(block, 'link'));
    const key = title.toLowerCase().slice(0, 60);
    if (!title || !link || seen.has(key)) continue;
    seen.add(key);
    const pub = new Date(tag(block, 'pubDate'));
    out.push({ title: clip(title, 180), source: clip(source, 40), link, publishedAt: isNaN(pub) ? null : pub.toISOString() });
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchCategory(cat) {
  const def = CATEGORIES[cat];
  if (!def) { const e = new Error(`unknown news category "${cat}"`); e.code = 'BAD_CATEGORY'; throw e; }
  const { data } = await axios.get(def.url, { timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (JARVIS dashboard)' }, responseType: 'text' });
  const items = parseRss(String(data));
  if (!items.length) throw new Error('feed returned no articles');
  return { category: cat, label: def.label, items };
}

module.exports = { CATEGORIES, fetchCategory, parseRss };
