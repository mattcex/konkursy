// Robot: pobiera aktualne konkursy z e-konkursy.info, zgarniajto.pl, fajnekonkursy.pl i aktualnekonkursy.pl,
// dokłada konkursy znalezione w innych miejscach (data/curated.json, wpisy „web:…”) i rozdania z Instagrama
// (gdy jest sekret APIFY_TOKEN), łączy powtórzenia tego samego konkursu z różnych stron
// i zapisuje site/data/contests.json.
// Uruchamiany codziennie przez GitHub Actions (.github/workflows/robot.yml) albo ręcznie: npm run scrape

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { classify, parsePrizeCount, parseResultsDate, platformOf, todayISO, diffDays } from '../site/logic.js';
import { parseListing, parseDetail, hasNextPage, locationFromTitle } from './parse.mjs';
import { fetchHashtagPosts, mergeInstagram, reparse, DEFAULT_HASHTAGS, DEFAULT_LIMIT } from './instagram.mjs';
import { fetchAk, fetchFk, fetchZg } from './sources.mjs';
import { dedupe, siteOfId } from './dedupe.mjs';
import { getWithIssuer, MISSING_ISSUER } from './tls-issuer.mjs';

const BASE = 'https://www.e-konkursy.info';
// Listy kategorii (konkursy-promocyjne = loterie i konkursy marek, tam są auta i nagrody pieniężne).
const LISTS = [
  'konkursy/konkursy-aktualne',
  'konkursy/konkursy-na-facebooku',
  'konkursy/konkursy-instagram',
  'konkursy/konkursy-social-media',
  'konkursy/konkursy-na-blogach',
  'konkursy/konkursy-lokalne',
  'konkursy/konkursy-promocyjne',
];
// Tagi zainteresowań („Dla Ciebie”): przeszukiwane osobno, żeby nie umknęły poza pierwszymi stronami list.
const TAGS = ['narty', 'snowboard', 'gory', 'zakopane', 'samochod', 'auto', 'fujifilm', 'instax', 'aparat', 'gotowka', 'pieniadze', 'wyjazd'];
const MAX_PAGES = Number(process.env.MAX_PAGES || 8);
const MAX_TAG_PAGES = Number(process.env.MAX_TAG_PAGES || 3);
const MAX_DETAILS = Number(process.env.MAX_DETAILS || 250);
const DELAY_MS = Number(process.env.DELAY_MS || 700);
const REFRESH_DAYS = 5; // co ile dni odświeżać opis znanego konkursu
const KEEP_DAYS = 45; // ile dni po zakończeniu trzymać konkurs na liście
const KEEP_IG_DAYS = 7; // to samo dla rozdań z Instagrama
// Które strony pobierać (np. SOURCES=ek,zg – do testów); domyślnie wszystkie.
const SOURCES = new Set((process.env.SOURCES || 'ek,zg,fk,ak').split(/[\s,]+/).filter(Boolean));

const repoUrl = process.env.GITHUB_REPOSITORY ? `https://github.com/${process.env.GITHUB_REPOSITORY}` : 'https://github.com';
const UA = `LootsyBot/1.0 (+${repoUrl})`;

const OUT = new URL('../site/data/contests.json', import.meta.url);
const CURATED = new URL('../data/curated.json', import.meta.url);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readJSON(url, fallback) {
  try {
    return JSON.parse(await readFile(url, 'utf8'));
  } catch {
    return fallback;
  }
}

// Hosty bez certyfikatu pośredniego (patrz robot/tls-issuer.mjs) – od razu przez getWithIssuer.
const needsIssuer = new Set();

async function get(url) {
  const headers = { 'User-Agent': UA, 'Accept-Language': 'pl-PL,pl;q=0.9' };
  const host = new URL(url).hostname;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      if (needsIssuer.has(host)) {
        const r = await getWithIssuer(url, headers);
        if (r.status >= 200 && r.status < 300) return r.text;
        if (r.status === 404) return null;
        console.warn(`HTTP ${r.status} ${url}`);
      } else {
        const res = await fetch(url, { headers });
        if (res.ok) return await res.text();
        if (res.status === 404) return null;
        console.warn(`HTTP ${res.status} ${url}`);
      }
    } catch (e) {
      if (e.cause && MISSING_ISSUER.has(e.cause.code) && !needsIssuer.has(host)) {
        console.log(`${host}: serwer nie wysyła certyfikatu pośredniego – pobieram go z certyfikatu strony.`);
        needsIssuer.add(host);
        attempt--;
        continue;
      }
      const cause = e.cause ? ` (${[e.cause.code, e.cause.message].filter(Boolean).join(': ')})` : '';
      console.warn(`Błąd pobierania ${url}: ${e.message}${cause}`);
    }
    await sleep(1500 * attempt);
  }
  return null;
}

function stable(contests) {
  return JSON.stringify(contests);
}

/**
 * Ręczne uzupełnienia z data/curated.json:
 * - wpis o identyfikatorze konkursu z katalogu („ek:…”) poprawia jego pola (liczba komentarzy, gotowe odpowiedzi…),
 * - wpis „web:…” z tytułem i datą końca to konkurs znaleziony poza e-konkursy – trafia na listę w całości,
 * - „exclude: true” usuwa konkurs z listy (np. akcja tylko dla firm).
 */
export function applyCurated(byId, curated, today) {
  for (const [id, extra] of Object.entries(curated || {})) {
    if (!extra || typeof extra !== 'object' || id.startsWith('_')) continue;
    if (extra.exclude === true) {
      byId.delete(id);
      continue;
    }
    let c = byId.get(id);
    if (!c) {
      if (!id.startsWith('web:') || !extra.title || !extra.end || diffDays(extra.end, today) > KEEP_DAYS) continue;
      const url = extra.url || '';
      const platform = extra.platform || platformOf(url);
      const { flags, judging } = classify({ title: extra.title, task: extra.task || '', prizes: extra.prizes || '', platform, cats: [] });
      c = {
        cats: [],
        id,
        title: extra.title,
        org: extra.org || '',
        url,
        src: extra.src || url,
        platform,
        start: extra.start || null,
        end: extra.end,
        results: parseResultsDate(extra.task || '', extra.end) || null,
        task: extra.task || '',
        prizes: extra.prizes || '',
        prizeCount: parsePrizeCount(extra.prizes || '') ?? 1,
        judging,
        location: extra.location || null,
        local: Boolean(extra.location),
        flags,
        comments: null,
        commentsAt: null,
        origin: 'web',
        firstSeen: today,
        seenAt: today,
        fetchedAt: today,
      };
      byId.set(id, c);
    }
    const { flags, comments, commentsAt, ...rest } = extra;
    Object.assign(c, rest);
    if (comments !== undefined && !(c.commentsAt && commentsAt && c.commentsAt > commentsAt)) {
      c.comments = comments;
      c.commentsAt = commentsAt || null;
    }
    if (flags && typeof flags === 'object') c.flags = { ...c.flags, ...flags };
  }
  return byId;
}

/**
 * Konkurs z dodatkowej strony (zgarniajto, fajnekonkursy, aktualnekonkursy) → wpis w katalogu.
 * Zwraca true, gdy to nowy konkurs. Konkursy zakończone, zanim robot je zobaczył, trafiają tylko do `ended`.
 */
export function mergeSource(byId, c, today, { firstImport = false, ended = {} } = {}) {
  const old = byId.get(c.id);
  if (!old && (ended[c.id] || diffDays(today, c.end) < 0)) {
    if (!ended[c.id]) ended[c.id] = c.end;
    return false;
  }
  // Bez świeżego opisu (strona konkursu nie była pobierana) zostaje zapisany wcześniej opis.
  const keep = !c.detailed && old;
  const task = (keep && old.task) || c.task || '';
  const prizes = (keep && old.prizes) || c.prizes || '';
  const url = (keep && old.url && old.url !== old.src ? old.url : null) || c.url;
  const platform = platformOf(url);
  const cats = c.cats || [];
  const { flags, judging } = classify({ title: c.title, task, prizes, platform, cats });
  const rec = {
    cats,
    id: c.id,
    title: c.title,
    org: c.org || (old && old.org) || '',
    url,
    src: c.src,
    platform,
    start: c.start || (old && old.start) || null,
    end: c.end,
    results: parseResultsDate(task, c.end) || (old && old.results) || null,
    task,
    prizes,
    prizeCount: parsePrizeCount(prizes) ?? 1,
    judging,
    location: c.location || (old && old.location) || null,
    local: Boolean(c.local),
    flags,
    comments: old ? old.comments ?? null : null,
    commentsAt: old ? old.commentsAt ?? null : null,
    firstSeen: (old && old.firstSeen) || today,
    seenAt: today,
    fetchedAt: c.detailed || !old ? today : old.fetchedAt || today,
    site: c.site,
  };
  if ((old && old.seed) || (!old && firstImport)) rec.seed = true; // pierwszy import strony – bez etykiety „nowy” i powiadomień
  byId.set(c.id, rec);
  return !old;
}

export async function scrape() {
  const today = todayISO();
  const prev = await readJSON(OUT, { contests: [] });
  const prevStable = stable(prev.contests || []); // zapamiętane przed zmianami (obiekty niżej są modyfikowane)
  const curated = await readJSON(CURATED, {});
  const byId = new Map((prev.contests || []).map((c) => [c.id, c]));

  // 1. e-konkursy.info: listy kategorii i tagi zainteresowań
  const slugs = new Set();
  if (SOURCES.has('ek')) {
    const lists = [...LISTS.map((path) => [path, MAX_PAGES]), ...TAGS.map((tag) => [`tagi/${tag}`, MAX_TAG_PAGES])];
    for (const [path, maxPages] of lists) {
      for (let page = 1; page <= maxPages; page++) {
        const html = await get(`${BASE}/${path}${page > 1 ? `?strona=${page}` : ''}`);
        if (!html) break;
        const found = parseListing(html);
        found.forEach((s) => slugs.add(s));
        await sleep(DELAY_MS);
        if (!found.length || !hasNextPage(html, page)) break;
      }
    }
    console.log(`e-konkursy.info – na listach: ${slugs.size} konkursów.`);
  }

  // 2. Szczegóły nowych i dawno nieodświeżanych konkursów.
  //    Zakończone konkursy, które wciąż wiszą na listach i w tagach, robot pamięta i nie pobiera ich co dzień od nowa.
  const ended = { ...(prev.ended || {}) }; // slug → data końca
  let fetched = 0;
  let added = 0;
  for (const slug of slugs) {
    const id = `ek:${slug}`;
    const old = byId.get(id);
    if (old) old.seenAt = today;
    if (!old && (ended[slug] || (curated[id] && curated[id].exclude === true))) continue;
    const stale = !old || !old.fetchedAt || diffDays(old.fetchedAt, today) >= REFRESH_DAYS;
    if (!stale || fetched >= MAX_DETAILS) continue;

    const html = await get(`${BASE}/konkurs/${slug}`);
    fetched++;
    await sleep(DELAY_MS);
    if (!html) continue;
    const d = parseDetail(html);
    if (!d.title || !d.end) continue;
    if (!old && diffDays(today, d.end) < 0) {
      ended[slug] = d.end; // zakończony, zanim go zobaczyliśmy
      continue;
    }

    const url = d.url && /^https?:\/\//.test(d.url) ? d.url : `${BASE}/konkurs/${slug}`;
    const platform = platformOf(url);
    const { flags, judging } = classify({ title: d.title, task: d.task, prizes: d.prizes, platform, cats: d.cats });
    byId.set(id, {
      cats: d.cats,
      id,
      title: d.title,
      org: d.org || '',
      url,
      src: `${BASE}/konkurs/${slug}`,
      platform,
      start: d.start || null,
      end: d.end,
      results: parseResultsDate(d.task, d.end) || (old && old.results) || null,
      task: d.task,
      prizes: d.prizes,
      prizeCount: parsePrizeCount(d.prizes),
      judging,
      location: locationFromTitle(d.title) || (old && old.location) || null,
      local: d.cats.includes('konkursy-lokalne'),
      flags,
      comments: old ? old.comments ?? null : null,
      commentsAt: old ? old.commentsAt ?? null : null,
      firstSeen: (old && old.firstSeen) || today,
      seenAt: today,
      fetchedAt: today,
      site: 'ek',
    });
    if (!old) added++;
  }
  if (SOURCES.has('ek')) console.log(`e-konkursy.info – pobrano opisy: ${fetched}, nowe konkursy: ${added}.`);

  // 2a. Pozostałe strony z konkursami. Błąd jednej strony nie zatrzymuje robota.
  const fresh = (c) => Boolean(c && c.fetchedAt && diffDays(c.fetchedAt, today) < REFRESH_DAYS);
  const ctx = { get, sleep: () => sleep(DELAY_MS), today };
  const extra = [
    // zgarniajto.pl blokuje na jakiś czas zbyt szybkie pobieranie – wolniej i najwyżej 40 stron konkursów na przebieg.
    ['zg', 'zgarniajto.pl', () => fetchZg({ ...ctx, sleep: () => sleep(Math.max(DELAY_MS, 2000)), maxPagesFetched: 40, known: (id) => (byId.has(id) ? { ...byId.get(id), fresh: fresh(byId.get(id)) } : null), skip: (id) => Boolean(ended[id]) })],
    ['fk', 'fajnekonkursy.pl', () => fetchFk(ctx)],
    ['ak', 'aktualnekonkursy.pl', () => fetchAk({ ...ctx, needsDetail: (id) => !fresh(byId.get(id)) })],
  ];
  for (const [site, name, run] of extra) {
    if (!SOURCES.has(site)) continue;
    try {
      const r = await run();
      const firstImport = ![...byId.values()].some((c) => (c.site || siteOfId(c.id)) === site);
      for (const [id, end] of r.ended || []) ended[id] = end;
      let n = 0;
      for (const c of r.contests) if (mergeSource(byId, c, today, { firstImport, ended })) n++;
      console.log(`${name} – na liście: ${r.listed}, konkursy: ${r.contests.length}, nowe: ${n}${firstImport ? ' (pierwszy import – bez etykiety „nowy”)' : ''}.`);
    } catch (e) {
      console.warn(`${name}: nie udało się pobrać konkursów (${e.message}).`);
    }
  }

  // 2b. Instagram: najnowsze posty z #rozdanie i #konkurs (Apify), najwyżej raz dziennie – każde pobranie kosztuje
  let igFetchedAt = prev.igFetchedAt || null;
  const apifyToken = process.env.APIFY_TOKEN || '';
  if (!apifyToken) {
    console.log('Instagram: pominięty (brak sekretu APIFY_TOKEN).');
  } else if (igFetchedAt === today && process.env.IG_FORCE !== '1') {
    console.log('Instagram: już pobrany dzisiaj.');
  } else {
    const tags = (process.env.IG_HASHTAGS || '').split(/[\s,]+/).map((s) => s.replace(/^#/, '').trim()).filter(Boolean);
    const hashtags = tags.length ? tags.slice(0, 5) : DEFAULT_HASHTAGS;
    const limit = Math.min(Math.max(Number(process.env.IG_LIMIT) || DEFAULT_LIMIT, 1), 50);
    igFetchedAt = today; // także po błędzie: uruchomienie w Apify mogło już kosztować
    try {
      const posts = await fetchHashtagPosts({ token: apifyToken, hashtags, limit });
      const r = mergeInstagram(byId, posts, today);
      const skipped = Object.entries(r.skipped).map(([k, n]) => `${k} ${n}`).join(', ') || 'brak';
      console.log(`Instagram: ${r.posts} postów, rozdania: ${r.found}, nowe: ${r.added}, odświeżone liczby komentarzy: ${r.updated}; pominięte: ${skipped}.`);
    } catch (e) {
      console.warn(`Instagram: nie udało się pobrać postów (${e.message}).`);
    }
  }

  // 3. Usunięcie dawno zakończonych i ponowna klasyfikacja zapisanych opisów
  //    (poprawki w site/logic.js działają od razu także dla starszych konkursów)
  for (const [id, c] of byId) {
    // Rozdań z Instagrama jest dużo, więc po terminie znikają szybciej (zgłoszenia zostają w Twojej sesji).
    if (c.end && diffDays(c.end, today) > (c.origin === 'ig' ? KEEP_IG_DAYS : KEEP_DAYS)) {
      byId.delete(id);
      continue;
    }
    if (!c.title) continue;
    if (!c.site && !c.manual) c.site = c.origin === 'ig' ? 'ig' : c.origin === 'web' ? 'web' : siteOfId(id);
    const { flags, judging } = classify({ title: c.title, task: c.task || '', prizes: c.prizes || '', platform: c.platform, cats: c.cats || [] });
    c.flags = flags;
    c.judging = judging;
    c.prizeCount = parsePrizeCount(c.prizes) ?? c.prizeCount ?? 1;
    c.results = parseResultsDate(c.task, c.end) || null;
    if (c.origin === 'ig') reparse(c, today); // tytuł, nagrody i termin z opisu posta
  }

  // 4. Ręczne uzupełnienia (data/curated.json): liczby komentarzy, gotowe odpowiedzi, konkursy spoza e-konkursy
  applyCurated(byId, curated, today);

  // 4b. Ten sam konkurs z kilku stron: jeden wpis na liście, pozostałe oznaczone jako duplikaty („też na…”).
  const dups = dedupe([...byId.values()]);
  console.log(`Powtórzenia z różnych stron: ${dups}.`);

  // 5. Zapis (tylko gdy coś się zmieniło)
  const contests = [...byId.values()].sort((a, b) => (a.end || '9999').localeCompare(b.end || '9999') || a.id.localeCompare(b.id));
  // Pamięć zakończonych: bez wpisów starszych niż 90 dni po końcu (znikają już z list e-konkursy)
  const endedOut = Object.fromEntries(
    Object.entries(ended)
      .filter(([, end]) => diffDays(end, today) <= 90)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const sameMeta = (prev.igFetchedAt || null) === igFetchedAt && JSON.stringify(prev.ended || {}) === JSON.stringify(endedOut);
  if (stable(contests) === prevStable && prev.since && sameMeta) {
    console.log('Bez zmian.');
    return { changed: false, count: contests.length };
  }
  await mkdir(new URL('.', OUT), { recursive: true });
  // „since” = dzień pierwszego importu; konkursy z tego dnia nie są oznaczane w aplikacji jako „nowe”.
  const firstSeenDates = (prev.contests || []).map((c) => c.firstSeen).filter(Boolean).sort();
  const since = prev.since || firstSeenDates[0] || today;
  const source = `e-konkursy.info + zgarniajto.pl + fajnekonkursy.pl + aktualnekonkursy.pl + data/curated.json${igFetchedAt ? ' + Instagram (Apify)' : ''}`;
  const data = { updatedAt: new Date().toISOString(), since, source, igFetchedAt, count: contests.length, contests, ended: endedOut };
  await writeFile(OUT, JSON.stringify(data, null, 1) + '\n', 'utf8');
  console.log(`Zapisano ${contests.length} konkursów.`);
  return { changed: true, count: contests.length };
}

if (process.argv[1] && process.argv[1].endsWith('scrape.mjs')) {
  scrape().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
