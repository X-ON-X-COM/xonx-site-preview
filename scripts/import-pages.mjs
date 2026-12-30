// Importer for the designer's site pages (home, About, Contacts, the three
// industries). Run it by hand whenever a new prototype arrives:
//
//   node scripts/import-pages.mjs ~/Downloads/prototype-combined_vN.html
//
// The prototype is one HTML file that keeps every page as a string (var P) and
// every picture as a data URI (var IMG); inside it, pages move between each other
// with window.parent.postMessage({type:'navigate', page, hash}). On the site each
// page is a real file, and the designer's scripts stay as they are:
//   - a small script at the top of every page turns those "navigate" messages
//     into real page loads (PAGES below), and links get real hrefs too;
//   - pictures go to public/img/p/*.webp, the Unsplash ones are downloaded
//     (the CSP allows no outside images);
//   - case popups are taken out (the cases come from the CMS: scripts/home-cases.mjs
//     puts them into Recent Matters after every build); About keeps its people popups;
//   - CTA buttons become links (a button would hit the "coming soon" modal):
//     the nav CTA opens /contacts/, "Contact Oleg" etc. write to that person,
//     every other CTA opens Telegram, as on the service pages;
//   - the head: CSP, icons, canonical, Open Graph. The home page keeps the head
//     the live site already has;
//   - Insights, Privacy Policy and Terms have no page yet: they open the
//     "Content coming soon" modal.
// Everything else is the designer's markup, CSS and scripts, byte for byte.
// Pages that are not in the prototype (the services) are left alone, except that
// their menu links to the new pages are made real.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import sharp from 'sharp';

const SITE = 'https://www.x-on-x.com';
const TG = 'https://t.me/yourxsolution';

const SERVICES = [
  ['service-entering-new-market-standalone.html', 'entering-new-market', 'Entering a New Market'],
  ['service-fundraising-standalone.html', 'fundraising', 'Fundraising'],
  ['service-buyingselling-standalone.html', 'buying-selling-assets', 'Buying or Selling Assets'],
  ['service-partnerships-standalone.html', 'forming-partnerships', 'Forming Partnerships'],
  ['service-business-ownership-standalone.html', 'business-ownership', 'Business Ownership'],
  ['service-relocation-standalone.html', 'relocation', 'Relocation'],
  ['service-investment-portfolio-standalone.html', 'investment-portfolio', 'Investment Portfolio'],
  ['service-succession-standalone.html', 'succession', 'Succession'],
];
// [prototype key, path on the site, page title, file in public/]
const PAGES = [
  ['home-standalone-real-headlines-insights-images-cookies.html', '/', null, 'index.html'],
  ['about-v4_EN.html', '/about/', 'About', 'about/index.html'],
  ['contacts-standalone-v3.html', '/contacts/', 'Contacts', 'contacts/index.html'],
  ['industry-fashion-v2.html', '/industries/fashion/', 'Fashion & Luxury', 'industries/fashion/index.html'],
  ['industry-investments.html', '/industries/investments/', 'Investments', 'industries/investments/index.html'],
  ['industry-miltech-v2.html', '/industries/miltech/', 'Defence & Miltech', 'industries/miltech/index.html'],
];
export const PAGE_FILES = PAGES.map((p) => p[3]);

// Where every prototype page lives on the site (for the "navigate" messages).
const URLS = Object.fromEntries([
  ...PAGES.map(([key, path]) => [key, path]),
  ...SERVICES.map(([key, slug]) => [key, `/services/${slug}/`]),
]);
// Links by their text. The footer still says Business Interests / Private
// Portfolio; those services were renamed, so the text is renamed too.
const RENAMED = { 'Business Interests': 'Business Ownership', 'Private Portfolio': 'Investment Portfolio' };
const LINKS = {
  'What We Do': '/#what-we-do',
  Fashion: '/industries/fashion/',
  Investments: '/industries/investments/',
  Miltech: '/industries/miltech/',
  About: '/about/',
  Career: '/about/#careers',
  Contacts: '/contacts/',
  ...Object.fromEntries(SERVICES.map(([, slug, title]) => [title, `/services/${slug}/`])),
};
const PEOPLE = { Oleg: 'ok@x-on-x.com', Viktoriia: 'vk@x-on-x.com', Mykhailo: 'mykhailo.plachkov@x-on-x.com' };

const root = new URL('..', import.meta.url).pathname;
const src = process.argv[2];
if (!src) { console.error('usage: node scripts/import-pages.mjs <prototype.html>'); process.exit(1); }

// ---------- read the prototype without running it ----------
const proto = await readFile(src, 'utf8');
function jsonAfter(marker, open, close) {
  const at = proto.indexOf(marker);
  if (at < 0) throw new Error(`no ${marker} in the prototype`);
  let i = at + marker.length, depth = 0, inStr = false, esc = false;
  const start = i;
  for (; i < proto.length; i++) {
    const c = proto[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) break;
  }
  return JSON.parse(proto.slice(start, i + 1));
}
const IMG = jsonAfter('var IMG=', '[', ']');
const P = jsonAfter('var P=', '{', '}');

// ---------- pieces shared with the live home page ----------
const liveHome = await readFile(`${root}public/index.html`, 'utf8');
const wipCss = liveHome.match(/\/\* ═+\s*\n\s*WIP POPUP[\s\S]*?\.xx-wip-modal__tag \{[^}]*\}/)?.[0];
const wipJs = liveHome.match(/\/\/ ── WIP Popup \(self-contained\) ──[\s\S]*?\}, true\);\n\}\);/)?.[0];
if (!wipCss || !wipJs) throw new Error('could not find the "coming soon" modal in public/index.html');
// The live home page's head (everything we added above the designer's fonts),
// without the switch to m.html: the new home page is one responsive file.
let homeHead = liveHome.match(/<meta charset="UTF-8">[\s\S]*?(?=<link rel="preconnect")/)?.[0];
if (!homeHead) throw new Error('could not find the head of public/index.html');
homeHead = homeHead.replace(/<script>\s*\/\* Viewport switch[\s\S]*?<\/script>\s*/, '')
  .replace(/<link rel="alternate" media="[^"]*" href="[^"]*m\.html">\s*/, '');
const liveLd = liveHome.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/)?.[0] ?? '';

// ---------- pictures ----------
const imgDir = `${root}public/img/p`;
await mkdir(imgDir, { recursive: true });
const done = new Map();
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
async function save(buf, file, width) {
  if (done.has(file)) return `/img/p/${file}`;
  await sharp(buf).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toFile(`${imgDir}/${file}`);
  done.set(file, true);
  return `/img/p/${file}`;
}
// One name per prototype picture: the first alt text it is used with, else its number.
const names = new Map();
for (const [key] of PAGES) {
  for (const m of P[key].matchAll(/__XIMG_(\d+)__"[^>]*?\balt="([^"]+)"/g)) if (!names.has(+m[1])) names.set(+m[1], slugify(m[2]));
}
async function protoPicture(i, wide) {
  const name = `${i}${names.get(i) ? '-' + names.get(i) : ''}${wide ? '' : '-s'}.webp`;
  const b64 = IMG[i].slice(IMG[i].indexOf(',') + 1);
  return save(Buffer.from(b64, 'base64'), name, wide ? 2000 : 1200);
}
async function unsplash(url) {
  const id = url.match(/photo-[0-9a-f-]+/)?.[0];
  if (!id) throw new Error(`odd Unsplash link: ${url}`);
  const file = `u-${id.slice(6)}.webp`;
  if (done.has(file)) return `/img/p/${file}`;
  const big = url.replace(/([?&])w=(\d+)/, (m, a, w) => `${a}w=${w * 2}`).replace(/([?&])h=(\d+)/, (m, a, h) => `${a}h=${h * 2}`);
  const res = await fetch(big.replace(/&amp;/g, '&'));
  if (!res.ok) throw new Error(`${res.status} for ${big}`);
  return save(Buffer.from(await res.arrayBuffer()), file, 1200);
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&rsquo;|&#8217;/g, '’')
  .replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
function must(html, re, what, page) {
  if (!re.test(html)) throw new Error(`${page}: ${what} not found, the designer's markup changed`);
}

// The designer's pages talk to the prototype's frame; on the site they talk to themselves.
const navShim = `<script>
/* Added on import (scripts/import-pages.mjs): the designer's pages ask the
   prototype's frame to open another page; on the site that is a page load. */
(function () {
  var U = ${JSON.stringify(URLS)};
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== window || !d || d.type !== 'navigate') return;
    var u = U[d.page];
    if (u) location.href = u + (d.hash ? '#' + d.hash : '');
  });
})();
</script>`;

// Links by text, CTAs and the brand. Used on the new pages and the service pages.
function realLinks(h) {
  h = h.replace(/<a\b([^>]*?)\shref="#"([^>]*)>(\s*)([^<]+?)(\s*)<\/a>/g, (all, a, b, s1, t, s2) => {
    const name = RENAMED[t] ?? t;
    const url = LINKS[name];
    return url ? `<a${a} href="${url}"${b}>${s1}${name}${s2}</a>` : all;
  });
  return h;
}

for (const [key, path, title, file] of PAGES) {
  let h = P[key];
  if (!h) throw new Error(`the prototype has no ${key}`);
  const home = path === '/';

  // ---------- case popups: out (About keeps its people) ----------
  if (/id="popup-(bazhane|bettter|vc)"/.test(h)) {
    const at = h.indexOf('<div class="popup-backdrop"');
    const end = h.indexOf('<script', at);
    const block = h.slice(at, end);
    if (at < 0 || (block.match(/class="popup[ "]/g) || []).length !== (h.match(/class="popup[ "]/g) || []).length) {
      throw new Error(`${key}: the case popups are not where they used to be`);
    }
    // The empty backdrop stays: the designer's closePopup() expects it.
    h = h.slice(0, at) + '<div class="popup-backdrop" id="backdrop"></div>\n' + h.slice(end);
  }

  // ---------- pictures ----------
  for (const m of [...new Set(h.match(/__XIMG_\d+__/g) || [])]) {
    const i = +m.match(/\d+/)[0];
    const wide = new RegExp(`url\\(["']?${m}`).test(h);
    h = h.split(m).join(await protoPicture(i, wide));
  }
  for (const u of [...new Set(h.match(/https:\/\/images\.unsplash\.com\/[^"')\s]+/g) || [])]) {
    h = h.split(u).join(await unsplash(u));
  }

  // ---------- links ----------
  must(h, /<div class="xx-nav__brand">/, 'nav brand', key);
  h = h.replace(/<div class="xx-nav__brand">([\s\S]*?)<\/div>/, '<a class="xx-nav__brand" href="/" aria-label="X-ON-X home" style="color:inherit;text-decoration:none">$1</a>');
  if (!home) h = h.replace(/(<a class="xx-nav__link[^"]*") href="#what-we-do"/g, '$1 href="/#what-we-do"');
  h = realLinks(h);
  // Service cards ("What brings you here?", "What else brings you here?").
  h = h.replace(/<a class="xx-trigger-btn" href="#">([\s\S]*?<h3 class="xx-trigger-btn__title">([^<]+)<\/h3>)/g, (all, body, t) => {
    const url = LINKS[t.trim()];
    if (!url) throw new Error(`${key}: service card "${t}" has no page`);
    return `<a class="xx-trigger-btn" href="${url}">${body}`;
  });
  h = h.replace(/<a href="#"( style="[^"]*")?>(ok|vk)@x-on-x\.com<\/a>/g, '<a href="mailto:$2@x-on-x.com"$1>$2@x-on-x.com</a>');
  // CTAs: buttons become links.
  h = h.replace(/<button class="(xx-btn [^"]*)"((?: type="button")?)((?: onclick="[^"]*")?)>([^<]*)<\/button>/g, (all, cls, type, onclick, label) => {
    const who = label.match(/^Contact (\w+)/)?.[1];
    if (who && PEOPLE[who]) return `<a class="${cls}" href="mailto:${PEOPLE[who]}"${onclick}>${label}</a>`;
    if (/xx-btn--sm|xx-nav__mobile-cta/.test(cls)) return `<a class="${cls}" href="/contacts/"${onclick}>${label}</a>`;
    return `<a class="${cls}" href="${TG}" target="_blank" rel="noopener noreferrer"${onclick}>${label}</a>`;
  });

  // Language switch: only the home page has a Ukrainian copy (scripts/ua.mjs);
  // elsewhere UA leads to the Ukrainian home page. Visible on phones too.
  must(h, /<span class="xx-lang"><strong>EN<\/strong> &middot; UA<\/span>/, 'language switch', key);
  if (!home) {
    h = h.replace(/<span class="xx-lang"><strong>EN<\/strong> &middot; UA<\/span>/,
      '<span class="xx-lang"><strong>EN</strong> &middot; <a href="/ua/" hreflang="uk" lang="uk" style="color:inherit;text-decoration:none">UA</a></span>');
  }

  // ---------- head ----------
  must(h, /<meta charset="UTF-8">\s*<meta name="viewport"[^>]*>\s*<title>[^<]*<\/title>/, 'head', key);
  let head;
  if (home) {
    head = homeHead.trimEnd();
  } else {
    const lede = text(h.match(/<p\b[^>]*>((?:(?!<\/p>)[\s\S]){80,}?)<\/p>/)?.[1] ?? '');
    const description = lede.length > 160 ? lede.slice(0, lede.lastIndexOf(' ', 157)) + '…' : lede;
    const url = `${SITE}${path}`;
    const pageTitle = `X-ON-X | ${title}`;
    head = `<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<link rel="icon" href="/favicon.ico?v=20260916d" sizes="32x32">
<link rel="icon" href="/favicon.svg?v=20260916d" type="image/svg+xml">
<link rel="apple-touch-icon" href="/img/apple-touch-icon.png?v=20260916d">
<meta name="theme-color" content="#FAFAF5">
<meta property="og:type" content="website">
<meta property="og:site_name" content="X-ON-X">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(pageTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${SITE}/img/og.jpg?v=20260916h">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:type" content="image/jpeg">
<meta name="twitter:card" content="summary_large_image">`;
  }
  h = h.replace(/<meta charset="UTF-8">\s*<meta name="viewport"[^>]*>\s*<title>[^<]*<\/title>/, () => `${head}\n${navShim}`);
  if (home && liveLd && !h.includes('application/ld+json')) h = h.replace('</head>', () => `${liveLd}\n</head>`);

  // The "coming soon" modal where the designer's page has none.
  if (!h.includes("className = 'xx-wip-overlay'")) {
    h = h.replace('</head>', () => `<style>\n/* ── Added on import (scripts/import-pages.mjs) ── */\n${wipCss}\n</style>\n</head>`);
    const end = h.lastIndexOf('</body>');
    h = h.slice(0, end) + `<script>\n${wipJs}\n</script>\n` + h.slice(end);
  }
  // Vacancies are published without pay: no salary tag, no salary or bonus tile.
  h = h.replace(/<span>\$[\d,]+&ndash;[\d,]+ net<\/span>/g, '')
    .replace(/<span><b>\$[\d,]+&ndash;[\d,]+<\/b>net a month[^<]*<\/span>/g, '')
    .replace(/<span><b>[^<]*%<\/b>annual bonus<\/span>/g, '');
  // The language switch stays on phones, next to the burger.
  h = h.replace('</head>', () => `<style>@media (max-width: 920px) { .xx-nav__right .xx-lang { display: inline-block !important; margin-right: 14px; } }</style>\n</head>`);

  if (/__XIMG_|unsplash\.com/.test(h)) throw new Error(`${key}: a picture is left unplaced`);
  if (/<button class="xx-btn /.test(h)) throw new Error(`${key}: a CTA button is left`);

  const out = `${root}public/${file}`;
  await mkdir(out.slice(0, out.lastIndexOf('/')), { recursive: true });
  await writeFile(out, h);
  console.log(`${path}: ${Math.round(h.length / 1024)} KB`);
}

// The old phone build of the home page: the home page is responsive now.
await writeFile(`${root}public/m.html`, `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta name="robots" content="noindex">
<link rel="canonical" href="${SITE}/">
<meta http-equiv="refresh" content="0; url=/">
<script>location.replace('/' + location.hash);</script>
<title>X-ON-X</title></head><body><a href="/">X-ON-X</a></body></html>
`);

// Service pages: their menus and footers link to the new pages.
for (const d of await readdir(`${root}public/services`, { withFileTypes: true })) {
  if (!d.isDirectory() || d.name === 'img') continue;
  const f = `${root}public/services/${d.name}/index.html`;
  const before = await readFile(f, 'utf8');
  const after = realLinks(before);
  if (after !== before) await writeFile(f, after);
}
console.log(`${done.size} pictures in public/img/p/`);
