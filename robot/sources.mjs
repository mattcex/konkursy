// Dodatkowe źródła konkursów (poza e-konkursy.info). Każde źródło zwraca konkursy w tym samym kształcie co e-konkursy:
// { id, site, title, org, url, src, start, end, task, prizes, cats, location }.
//
//   ak – aktualnekonkursy.pl  (Joomla: lista posortowana po dacie końca, termin w opisie)
//   fk – fajnekonkursy.pl     (WordPress API: data końca w liczniku „data-timer”)
//   zg – zgarniajto.pl        (WordPress API: daty, organizator i link „Weź udział” na stronie konkursu)
//
// Parsowanie bez zależności: wyrażenia regularne na HTML (jak robot/parse.mjs). Funkcje pobierające dostają
// funkcję `get(url) → tekst | null`, więc testy działają na przykładowych stronach, bez sieci.

import { decodeEntities, htmlToText } from './parse.mjs';
import { isISODate, todayISO, diffDays } from '../site/logic.js';

export const AK = 'https://aktualnekonkursy.pl';
export const FK = 'https://fajnekonkursy.pl';
export const ZG = 'https://zgarniajto.pl';

const oneLine = (s) => htmlToText(s).replace(/\s+/g, ' ').trim();
const clip = (s, n = 4000) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const pad = (n) => String(n).padStart(2, '0');

// ---------- daty w tekście ----------

const MONTHS = {
  stycznia: 1, lutego: 2, marca: 3, kwietnia: 4, maja: 5, czerwca: 6,
  lipca: 7, sierpnia: 8, września: 9, października: 10, listopada: 11, grudnia: 12,
};
const MONTH_RX = Object.keys(MONTHS).join('|');
// „31 grudnia 2026”, „2 grudnia” albo „18.12.2026”, „18.12”
const DATE_RX = new RegExp(`(\\d{1,2})\\s+(${MONTH_RX})(?:\\s+(\\d{4}))?|(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{4}))?(?![\\d])`, 'gi');

function toISO(d, mo, y, refISO) {
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  if (!y) {
    y = +refISO.slice(0, 4);
    if (mo < +refISO.slice(5, 7) - 6) y += 1; // „do 5 stycznia” napisane w grudniu
  }
  if (y < 2000 || y > 2100) return null;
  const iso = `${y}-${pad(mo)}-${pad(d)}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** Wszystkie daty w tekście, w kolejności wystąpienia. */
export function findDates(text, refISO = todayISO()) {
  const out = [];
  for (const m of String(text || '').matchAll(DATE_RX)) {
    const iso = m[2] ? toISO(+m[1], MONTHS[m[2].toLowerCase()], m[3] ? +m[3] : null, refISO) : toISO(+m[4], +m[5], m[6] ? +m[6] : null, refISO);
    if (iso) out.push({ iso, index: m.index });
  }
  return out;
}

// Zdania z terminem zgłoszeń („Konkurs trwa do…”, „Termin nadsyłania prac upływa…”, „Zgłoszenia będą przyjmowane do…”)
const DEADLINE_RX = /trwa|termin|do dnia|przyjmowan|nadsyła|przesyła|zgłasza|zgłoszeni|nabór|upływa|mija|dostarczyć|sprzedaż promocyjn|w terminie|\bdo \d/i;
// … a nie z datą wyników, gali czy wystawy
const NOT_DEADLINE_RX = /wynik|ogłosz|rozstrzygn|laureat|zwycięzc|gal[aię]\b|finał|wystaw|warsztat|odbędzie|opublikowan/i;

/** Data końca konkursu z opisu: najpóźniejsza data w zdaniach o terminie (albo w całym opisie, gdy takich nie ma). */
export function endFromText(text, refISO = todayISO()) {
  const sentences = String(text || '')
    .split(/\n|(?<=[.!?])\s+(?=[A-ZĄĆĘŁŃÓŚŹŻ•–-])/)
    .map((s) => s.trim())
    .filter(Boolean);
  let best = null;
  let fallback = null;
  for (const s of sentences) {
    const dates = findDates(s, refISO);
    if (!dates.length || NOT_DEADLINE_RX.test(s)) continue;
    const last = dates.map((d) => d.iso).sort().at(-1);
    if (DEADLINE_RX.test(s)) best = !best || last > best ? last : best;
    else fallback = !fallback || last > fallback ? last : fallback;
  }
  return best || fallback;
}

/** Pierwszy link do strony organizatora (nie do agregatora, udostępniania ani reklam). */
export function externalLink(html, ownHost, prefer = /strona konkursu|weź udział|przejdź|zgłoś się|formularz/i) {
  const links = [];
  for (const m of String(html || '').matchAll(/<a\b[^>]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = decodeEntities(m[1]).trim();
    if (!/^https?:\/\//i.test(url)) continue;
    let host;
    try {
      host = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      continue;
    }
    if (host === ownHost || host.endsWith('.' + ownHost)) continue;
    if (/sharer|intent\/tweet|whatsapp|mailto|googlesyndication|doubleclick|google\.com\/maps|\/wp-content\//i.test(url)) continue;
    links.push({ url, text: oneLine(m[2]) });
  }
  const best = links.find((l) => prefer.test(l.text)) || links.find((l) => !/regulamin|\.pdf(\?|$)/i.test(l.text + ' ' + l.url)) || links[0];
  return best ? best.url : null;
}

/** Podział opisu na zadanie i nagrody według nagłówka „Nagrody…”. */
function splitPrizes(text, { prizesStart = /^(?:nagrody|nagroda|wygraj nagrody|do wygrania)\b.*$/im, prizesEnd = /^(?:zasady|termin|regulamin|strona konkursu|jak wziąć udział)\b/im } = {}) {
  const t = String(text || '');
  const m = t.match(prizesStart);
  if (!m) return { task: t.trim(), prizes: '' };
  const before = t.slice(0, m.index);
  const afterHead = t.slice(m.index + m[0].length);
  const inline = m[0].replace(/^[^:]*:?\s*/, '').trim(); // „Nagrody: 4 200 x 1 000 zł”
  const end = afterHead.search(prizesEnd);
  const body = (end >= 0 ? afterHead.slice(0, end) : afterHead).trim();
  const rest = end >= 0 ? afterHead.slice(end) : '';
  return { task: `${before}\n${rest}`.replace(/\n{3,}/g, '\n\n').trim(), prizes: [inline, body].filter(Boolean).join('\n').trim() };
}

// ---------- aktualnekonkursy.pl ----------

// Kategorie serwisu → znaczniki używane przez classify() w site/logic.js
const AK_CATS = {
  'konkursy-konsumenckie': ['konkursy-promocyjne'],
  'konkursy-literackie': ['literackie'],
  'konkursy-plastyczne': ['plastyczne'],
  'konkursy-fotograficzne': ['fotograficzne'],
  'konkursy-filmowe': ['filmowe'],
  'konkursy-dla-dzieci': ['dla-uczniow'],
};

/** Lista „wszystkie, wg daty zakończenia”: tytuł, adres i skrócony opis (z terminem) każdego konkursu. */
export function parseAkListing(html) {
  const out = [];
  const seen = new Set();
  for (const chunk of String(html || '').split(/<div class="item_row\b/).slice(1)) {
    const m = chunk.match(/<h3><a class="title" href="(\/ad\/([a-z0-9-]+),\d+\/[^"]*?,(\d+))">([\s\S]*?)<\/a>/);
    if (!m || seen.has(m[3])) continue;
    seen.add(m[3]);
    const desc = (chunk.match(/<div class="item_desc">([\s\S]*?)<\/div>/) || [])[1] || '';
    out.push({ path: decodeEntities(m[1]), cat: m[2], num: m[3], title: oneLine(m[4]), desc: htmlToText(desc) });
  }
  return out;
}

export function akHasNext(html, start) {
  return new RegExp(`start=${start + 10}(?:&|"|$)`).test(String(html || '').replace(/&amp;/g, '&'));
}

/** Strona konkursu: pełny opis i link do organizatora. */
export function parseAkDetail(html) {
  const h = String(html || '');
  const title = oneLine((h.match(/<h2 itemprop="name">([\s\S]*?)<\/h2>/) || [])[1] || '');
  const descHtml = (h.match(/<div class="desc_content"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/) || [])[1] || '';
  // Pierwszy akapit to data publikacji („30.11.2026”) – nie jest częścią opisu.
  const text = htmlToText(descHtml).replace(/^\d{1,2}\.\d{1,2}\.\d{4}\s*\n/, '');
  return { title, text, url: externalLink(descHtml, 'aktualnekonkursy.pl') };
}

export function akContest(item, detail, today) {
  const text = (detail && detail.text) || item.desc;
  const end = endFromText(item.desc, today) || endFromText(text, today);
  if (!end) return null;
  const { task, prizes } = splitPrizes(text);
  return {
    id: `ak:${item.num}`,
    site: 'ak',
    title: (detail && detail.title) || item.title,
    org: '',
    url: (detail && detail.url) || `${AK}${item.path}`,
    src: `${AK}${item.path}`,
    start: null,
    end,
    task: clip(task),
    prizes: clip(prizes, 2000),
    cats: [item.cat, ...(AK_CATS[item.cat] || [])],
    location: null,
  };
}

/**
 * Wszystkie trwające konkursy z aktualnekonkursy.pl. Opis ze strony konkursu pobiera tylko dla nowych
 * (albo dawno odświeżanych – `needsDetail(id)`), resztę bierze z listy.
 */
export async function fetchAk({ get, sleep, today, needsDetail = () => true, maxPages = 30, maxDetails = 120 }) {
  const items = [];
  for (let start = 0, page = 0; page < maxPages; start += 10, page++) {
    const html = await get(`${AK}/all?order=date_e&ord_t=asc${start ? `&start=${start}` : ''}`);
    if (!html) break;
    const found = parseAkListing(html);
    items.push(...found);
    await sleep();
    if (!found.length || !akHasNext(html, start)) break;
  }
  const out = [];
  let details = 0;
  for (const item of items) {
    let detail = null;
    if (needsDetail(`ak:${item.num}`) && details < maxDetails) {
      details++;
      const html = await get(`${AK}${item.path}`);
      await sleep();
      if (html) detail = parseAkDetail(html);
    }
    const c = akContest(item, detail, today);
    if (c) out.push({ ...c, detailed: Boolean(detail) });
  }
  return { listed: items.length, details, contests: out };
}

// ---------- fajnekonkursy.pl ----------

const FK_ARCHIVE = 'archiwum';
const FK_CATS = {
  'z-zakupem': ['konkursy-promocyjne'],
  loterie: ['konkursy-promocyjne'],
  promocje: ['konkursy-promocyjne'],
  sms: ['konkursy-promocyjne'],
  fotograficzne: ['fotograficzne'],
  plastyczne: ['plastyczne'],
  literackie: ['literackie'],
  'dla-dzieci': ['dla-uczniow'],
};

/** Wpis z API WordPressa → konkurs (albo null, gdy to nie konkurs – np. artykuł bez licznika). */
export function fkContest(post, catSlugs = {}) {
  const html = String((post && post.content && post.content.rendered) || '');
  const timer = html.match(/data-timer="(\d{4})-(\d{2})-(\d{2})/);
  if (!timer) return null;
  const end = `${timer[1]}-${timer[2]}-${timer[3]}`;
  const clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<ins\b[\s\S]*?<\/ins>/gi, '')
    .replace(/<div class="fusion-countdown-counter-wrapper[\s\S]*?<div class="fusion-dash-title">Sek<\/div>/i, '');
  const text = htmlToText(clean)
    .split('\n')
    .filter((l) => !/kończy się za|^(dni|godz|min|sek|\d+)$/i.test(l.trim()))
    .join('\n')
    .trim();
  const zasady = text.search(/^Zasady\b/im);
  const head = zasady >= 0 ? text.slice(0, zasady) : '';
  const task = zasady >= 0 ? text.slice(zasady).replace(/^Zasady[^\n]*\n/i, '') : text;
  const prizes = head.replace(/^.*(?:wygraj|do wygrania|nagrod)[^\n]*\n/i, '').trim();
  const slugs = (post.categories || []).map((id) => catSlugs[id]).filter(Boolean);
  if (slugs.includes('podcasty')) return null;
  const cats = [...new Set(slugs.flatMap((s) => [s, ...(FK_CATS[s] || [])]))];
  const link = String(post.link || '');
  return {
    id: `fk:${post.id}`,
    site: 'fk',
    title: oneLine((post.title && post.title.rendered) || ''),
    org: '',
    url: externalLink(clean, 'fajnekonkursy.pl') || link,
    src: link,
    start: isISODate(String(post.date || '').slice(0, 10)) ? post.date.slice(0, 10) : null,
    end,
    task: clip(task.trim()),
    prizes: clip(prizes, 2000),
    cats,
    location: null,
    archived: slugs.includes(FK_ARCHIVE),
  };
}

export async function fetchFk({ get, sleep, maxPages = 5 }) {
  const catSlugs = {};
  let archiveId = null;
  const cats = await get(`${FK}/wp-json/wp/v2/categories?per_page=100&_fields=id,slug`);
  for (const c of safeJSON(cats, [])) {
    catSlugs[c.id] = c.slug;
    if (c.slug === FK_ARCHIVE) archiveId = c.id;
  }
  await sleep();
  const posts = [];
  for (let page = 1; page <= maxPages; page++) {
    const exclude = archiveId ? `&categories_exclude=${archiveId}` : '';
    const list = safeJSON(await get(`${FK}/wp-json/wp/v2/posts?per_page=100&page=${page}${exclude}&_fields=id,date,link,title,categories,content`), null);
    await sleep();
    if (!Array.isArray(list) || !list.length) break;
    posts.push(...list);
    if (list.length < 100) break;
  }
  const contests = posts.map((p) => fkContest(p, catSlugs)).filter((c) => c && c.title && !c.archived);
  return { listed: posts.length, contests };
}

// ---------- zgarniajto.pl ----------

const ZG_PROMO = new Set(['promocyjne', 'loterie', 'sms-owe', 'gry-zrecznosciowe']);

/** Treść wpisu: „Do wygrania …”, „Zasady konkursu”, „Nagrody w konkursie”. */
export function zgSplit(html) {
  const text = htmlToText(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ''));
  const zasady = text.search(/^Zasady\b/im);
  const nagrody = text.search(/^Nagrody\b/im);
  const summary = (zasady > 0 ? text.slice(0, zasady) : '').trim();
  let task = text;
  let prizes = '';
  if (nagrody >= 0) {
    prizes = text.slice(nagrody).replace(/^Nagrody[^\n]*\n/i, '').trim();
    task = text.slice(zasady >= 0 && zasady < nagrody ? zasady : 0, nagrody);
  } else if (zasady >= 0) task = text.slice(zasady);
  task = task.replace(/^Zasady[^\n]*\n/i, '').trim();
  return { summary, task, prizes: prizes || summary.replace(/^do wygrania\s*/i, '') };
}

const dmy = (s) => {
  const m = String(s || '').match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  return m ? `${m[3]}-${pad(+m[2])}-${pad(+m[1])}` : null;
};

/** Strona konkursu: daty („Początek/Koniec konkursu”), organizator, link „Weź udział” i regulamin. */
export function parseZgPage(html) {
  const h = String(html || '');
  const card = (icon) => (h.match(new RegExp(`<i class="fa ${icon}"><\\/i>[^<]*<\\/span>\\s*<strong>([^<]+)<\\/strong>`)) || [])[1];
  const attr = (cls) => {
    const m = h.match(new RegExp(`<a class="${cls}" href="([^"]+)"`));
    return m ? decodeEntities(m[1]) : null;
  };
  return {
    start: dmy(card('fa-calendar')),
    end: dmy(card('fa-calendar-check-o')),
    org: oneLine((h.match(/Organizator:\s*<strong>([\s\S]*?)<\/strong>/) || [])[1] || ''),
    url: attr('zgt-cta-main'),
    rules: attr('zgt-cta-rules'),
  };
}

export function zgContest(post, page, catInfo = {}, today = todayISO()) {
  const slugs = (post.categories || []).map((id) => catInfo[id] && catInfo[id].slug).filter(Boolean);
  const { summary, task, prizes } = zgSplit(post.content && post.content.rendered);
  const end = (page && page.end) || endFromText(task, String(post.date || today).slice(0, 10));
  if (!end) return null;
  const link = String(post.link || '');
  const cats = [...new Set(slugs.flatMap((s) => [s, ...(ZG_PROMO.has(s) ? ['konkursy-promocyjne'] : []), ...(s === 'fotograficzne' ? ['fotograficzne'] : [])]))];
  return {
    id: `zg:${post.slug || post.id}`,
    site: 'zg',
    title: oneLine((post.title && post.title.rendered) || ''),
    org: (page && page.org) || '',
    url: (page && page.url) || link,
    src: link,
    start: (page && page.start) || (isISODate(String(post.date || '').slice(0, 10)) ? post.date.slice(0, 10) : null),
    end,
    task: clip([summary, task].filter(Boolean).join('\n\n')),
    prizes: clip(prizes, 2000),
    cats,
    location: null,
    local: slugs.includes('lokalne'),
  };
}

/**
 * Konkursy z zgarniajto.pl: lista wpisów z API (bez kategorii „zakończone”), daty z ich stron.
 * `known(id)` → zapisany wcześniej konkurs (nie trzeba pobierać strony), `skip(id)` → wiadomo, że zakończony.
 */
export async function fetchZg({ get, sleep, today, known = () => null, skip = () => false, maxPages = 4, maxPagesFetched = 160, maxAgeDays = 400 }) {
  const catInfo = {};
  for (const c of safeJSON(await get(`${ZG}/wp-json/wp/v2/categories?per_page=100&_fields=id,slug,parent`), [])) catInfo[c.id] = c;
  await sleep();
  const root = Object.values(catInfo).find((c) => c.slug === 'konkursy');
  const ended = Object.values(catInfo).find((c) => c.slug === 'zakonczone');
  // Konkursy i loterie (podkategorie „konkursy”); same promocje cashbackowe i gratisy to nie konkursy.
  const isContest = (p) => (p.categories || []).some((id) => catInfo[id] && (catInfo[id].parent === (root && root.id) || id === (root && root.id)));
  const posts = [];
  for (let page = 1; page <= maxPages; page++) {
    const exclude = ended ? `&categories_exclude=${ended.id}` : '';
    const list = safeJSON(await get(`${ZG}/wp-json/wp/v2/posts?per_page=100&page=${page}${exclude}&_fields=id,slug,date,link,title,categories,content`), null);
    await sleep();
    if (!Array.isArray(list) || !list.length) break;
    posts.push(...list);
    if (list.length < 100) break;
  }
  const out = [];
  const endedIds = [];
  let pagesFetched = 0;
  for (const post of posts) {
    if (!isContest(post)) continue;
    const day = String(post.date || '').slice(0, 10);
    if (isISODate(day) && diffDays(day, today) > maxAgeDays) continue; // stare wpisy, których serwis nie przeniósł do „zakończonych”
    const id = `zg:${post.slug || post.id}`;
    if (skip(id)) continue;
    const old = known(id);
    let page = null;
    if (old && old.fresh) page = { start: old.start, end: old.end, org: old.org, url: old.url };
    else if (pagesFetched < maxPagesFetched) {
      pagesFetched++;
      const html = await get(post.link);
      await sleep();
      if (html) page = parseZgPage(html);
    } else if (old) page = { start: old.start, end: old.end, org: old.org, url: old.url };
    const c = zgContest(post, page, catInfo, today);
    if (!c) continue;
    if (!old && diffDays(today, c.end) < 0) {
      endedIds.push([id, c.end]);
      continue;
    }
    out.push({ ...c, detailed: Boolean(page && !(old && old.fresh)) });
  }
  return { listed: posts.length, pagesFetched, contests: out, ended: endedIds };
}

function safeJSON(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
