// Ten sam konkurs bywa opisany na kilku stronach (e-konkursy, zgarniajto, fajnekonkursy, aktualnekonkursy).
// Na liście zostaje jeden wpis – ten zauważony najwcześniej (przy remisie: bogatsze źródło) – z listą „też na…”
// w polu `also`; pozostałe dostają `dup: <id wpisu głównego>` i aplikacja ich nie pokazuje.

import { diffDays, isISODate } from '../site/logic.js';

const PRIORITY = { ek: 0, zg: 1, fk: 2, ak: 3, web: 4 };
const SOCIAL = /^(facebook\.com|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|linktr\.ee|google\.com|fb\.me)$/;
const AGGREGATORS = /(^|\.)(e-konkursy\.info|zgarniajto\.pl|fajnekonkursy\.pl|aktualnekonkursy\.pl)$/;

const STOP = new Set(
  (
    'konkurs konkursu konkursie konkursy loteria loterii loterie loterią promocja promocji promocyjny promocyjna promocyjne ' +
    'akcja akcji sklepach sklepie sklepu sieci w we z ze na i oraz do dla od o po za u sie the a an of ' +
    'swiateczny swiateczna swiateczne swiatecznie zimowy zimowa zimowe jesienna jesienny edycja wygraj wygrywaj nagrody nagroda'
  ).split(' '),
);

/** Słowa tytułu bez polskich znaków, interpunkcji, lat i słów, które są w każdym tytule („konkurs”, „w sklepach”…). */
export function titleTokens(title) {
  return [
    ...new Set(
      String(title || '')
        .toLowerCase()
        .replace(/ł/g, 'l')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/&[a-z#0-9]+;/g, ' ')
        .replace(/[’'`&]/g, '') // „P&G” → „pg”, „Ben&Jerry’s” → „benjerrys”
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 2 && !STOP.has(w) && !/^(19|20)\d\d$/.test(w) && w !== '18')
        .map((w) => w.slice(0, 6)), // rdzeń: „biedronka” = „biedronce”, „rossmann” = „rossmannie”
    ),
  ];
}

function urlKey(u) {
  try {
    const x = new URL(u);
    const host = x.hostname.replace(/^www\.|^m\./, '');
    if (AGGREGATORS.test(host)) return null;
    // Parametry wskazujące post zostają (facebook.com/photo?fbid=…), śledzące – nie.
    const params = [...x.searchParams]
      .filter(([k]) => !/^(utm_|fbclid$|set$|ref$|igsh|igshid$|mibextid$|rdid$|share_url$|__cft__|__tn__|s$|t$|v$|lang$)/i.test(k))
      .map(([k, v]) => `${k}=${v}`)
      .sort();
    return host + x.pathname.replace(/\/+$/, '').toLowerCase() + (params.length ? `?${params.join('&')}` : '');
  } catch {
    return null;
  }
}

export const siteOfId = (id) => String(id || '').split(':')[0];

/**
 * Czy dwa wpisy opisują ten sam konkurs: ta sama strona organizatora albo bardzo podobny tytuł i ten sam termin.
 * `weight(słowo)` – waga słowa (rzadkie słowa jak nazwa marki ważą więcej niż „kalendarz” czy „adwentowy”).
 */
export function sameContest(a, b, weight = () => 1) {
  if (!isISODate(a.end) || !isISODate(b.end)) return false;
  const gap = Math.abs(diffDays(a.end, b.end));
  if (gap > 3) return false;
  const ua = urlKey(a.url);
  // Ta sama strona organizatora; sama domena (np. konkursbj.pl) tylko przy tym samym terminie i nie dla portali społecznościowych.
  if (ua && ua === urlKey(b.url) && (ua.includes('/') || (gap <= 1 && !SOCIAL.test(ua)))) return true;
  const ta = a._tokens || titleTokens(a.title);
  const tb = b._tokens || titleTokens(b.title);
  if (!ta.length || !tb.length) return false;
  const common = ta.filter((w) => tb.includes(w));
  if (common.length < 2) return false;
  const sum = (ws) => ws.reduce((n, w) => n + weight(w), 0);
  const ratio = sum(common) / Math.min(sum(ta), sum(tb));
  if (ratio >= 0.7 && gap <= 1) return true;
  return ratio >= 0.85; // do 3 dni różnicy (np. koniec sprzedaży vs koniec rejestracji)
}

/** Zaznacza duplikaty w miejscu (pola `dup` i `also`). Zwraca liczbę duplikatów. */
export function dedupe(contests) {
  const pool = contests.filter((c) => c && !c.manual && c.origin !== 'ig' && isISODate(c.end));
  for (const c of contests) {
    delete c.dup;
    delete c.also;
  }
  const rank = (c) => PRIORITY[c.site || siteOfId(c.id)] ?? 9;
  pool.sort((a, b) => (a.firstSeen || '9999').localeCompare(b.firstSeen || '9999') || rank(a) - rank(b) || a.id.localeCompare(b.id));
  // Waga słowa: im w mniejszej liczbie tytułów, tym większa (IDF).
  const df = new Map();
  for (const c of pool) {
    c._tokens = titleTokens(c.title);
    for (const w of c._tokens) df.set(w, (df.get(w) || 0) + 1);
  }
  const n = pool.length + 1;
  const weight = (w) => Math.log(n / (df.get(w) || 1));
  const primaries = [];
  let dups = 0;
  for (const c of pool) {
    const p = primaries.find((x) => (x.site || siteOfId(x.id)) !== (c.site || siteOfId(c.id)) && sameContest(x, c, weight));
    if (p) {
      c.dup = p.id;
      p.also = p.also || [];
      const site = c.site || siteOfId(c.id);
      if (!p.also.some((a) => a.site === site)) p.also.push({ site, src: c.src || c.url });
      dups++;
    } else primaries.push(c);
  }
  for (const c of pool) delete c._tokens;
  for (const p of primaries) if (p.also) p.also.sort((a, b) => (PRIORITY[a.site] ?? 9) - (PRIORITY[b.site] ?? 9));
  return dups;
}
