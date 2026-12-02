import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endFromText, findDates, parseAkListing, akHasNext, parseAkDetail, akContest, fkContest, zgSplit, parseZgPage, zgContest, externalLink, fetchZg } from '../robot/sources.mjs';
import { dedupe, sameContest, titleTokens } from '../robot/dedupe.mjs';
import { mergeSource } from '../robot/scrape.mjs';
import { allContests, siteOf, sitesOf, resultsInfo, isImportant } from '../site/logic.js';

const T = '2026-12-02';

test('daty z opisu: termin zgłoszeń, a nie wyników', () => {
  assert.equal(endFromText('Konkurs trwa do 2 grudnia 2026 r.', T), '2026-12-02');
  assert.equal(endFromText('Tematyka dowolna.\nTermin nadsyłania prac upływa 4 grudnia 2026 r.', T), '2026-12-04');
  assert.equal(endFromText('Loteria trwa od 16 listopada 2026 do 28 marca 2027.', T), '2027-03-28');
  assert.equal(endFromText('Konkurs trwa od 1 do 31 grudnia 2026 r.', T), '2026-12-31');
  assert.equal(endFromText('Wyniki ogłosimy 20 stycznia 2027. Konkurs trwa do 5 stycznia 2027 r.', T), '2027-01-05');
  assert.equal(endFromText('Odpowiedz w terminie od 2 do 10 grudnia 2026.', T), '2026-12-10');
  assert.equal(endFromText('Aby dołączyć, do dnia 18.12.2026 do godziny 12:00 wykonaj zadania', T), '2026-12-18');
  assert.equal(endFromText('Zgłoszenia przyjmujemy do 5 stycznia', T), '2027-01-05'); // bez roku: najbliższy
  assert.equal(endFromText('Czas trwania filmu: od 1 do 5 minut.', T), null);
  assert.deepEqual(findDates('30.11.2026 i 7 grudnia', T).map((d) => d.iso), ['2026-11-30', '2026-12-07']);
});

test('aktualnekonkursy.pl: lista, strona konkursu i konkurs', () => {
  const row = (num, cat, title, desc) =>
    `<div class="item_row item_row0 no_details"><div class="item_img_box"><a href="/ad/${cat},2/x,${num}"><img alt=""/></a></div>` +
    `<div class="item_title"><h3><a class="title" href="/ad/${cat},2/x,${num}">${title}</a></h3></div>` +
    `<div class="item_desc"><a href="/ad/${cat},2/x,${num}">${desc}</a></div></div>`;
  const html =
    row('24953', 'konkursy-konsumenckie', 'Wielka loteria LOTTO!', 'Kup produkty LOTTO za min. 15 zł.<br /><br />Nagrody:<br />• 1 x 1 000 000 zł<br />• 200 x 1 000 zł<br /><br />Sprzedaż promocyjna trwa do <b>23 stycznia 2027 r.</b>') +
    row('24947', 'konkursy-plastyczne', 'Konkurs na plakat', 'Zwycięzca otrzyma 5 000 zł.<br />Termin nadsyłania prac mija 7 grudnia 2026 r.') +
    '<a href="/all?order=date_e&amp;ord_t=asc&amp;start=10">2</a>';
  const items = parseAkListing(html);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { path: '/ad/konkursy-konsumenckie,2/x,24953', cat: 'konkursy-konsumenckie', num: '24953', title: 'Wielka loteria LOTTO!', desc: items[0].desc });
  assert.equal(akHasNext(html, 0), true);
  assert.equal(akHasNext(html, 10), false);

  const detail = parseAkDetail(
    '<h2 itemprop="name">„Zapachem zimy” w Auchan</h2><div class="desc_content" itemprop="description"><p>30.11.2026</p><p><strong>Zasady konkursu w skrócie</strong></p><p>1. Kup w Auchan za min. 35 zł produkty Air Wick.</p>' +
      '<p>Regulamin <a href="https://example.com/regulamin.pdf">tutaj</a>.</p><p><strong>Termin</strong><br>Konkurs trwa <strong>od 1 do 31 grudnia 2026 r.</strong></p><p><strong>Nagrody</strong><br>• 3 x 10 000 zł<br>• 10 x karta Pluxee</p>' +
      '<p><a href="https://www.wyczyscnagrody.pl/akcje/114.html">Strona konkursu</a></p></div></div>',
  );
  assert.equal(detail.title, '„Zapachem zimy” w Auchan');
  assert.equal(detail.url, 'https://www.wyczyscnagrody.pl/akcje/114.html');
  assert.ok(!detail.text.startsWith('30.11.2026'));

  const c = akContest({ ...items[0], desc: 'Konkurs trwa od 1 do 31 grudnia 2026 r.' }, detail, T);
  assert.equal(c.id, 'ak:24953');
  assert.equal(c.site, 'ak');
  assert.equal(c.end, '2026-12-31');
  assert.match(c.prizes, /3 x 10 000 zł/);
  assert.doesNotMatch(c.task, /10 000 zł/);
  assert.ok(c.cats.includes('konkursy-promocyjne'));
  const plain = akContest(items[1], null, T);
  assert.equal(plain.end, '2026-12-07');
  assert.equal(plain.url, 'https://aktualnekonkursy.pl/ad/konkursy-plastyczne,2/x,24947');
  assert.ok(plain.cats.includes('plastyczne'));
});

test('fajnekonkursy.pl: wpis z API WordPressa', () => {
  const post = {
    id: 68543,
    date: '2026-12-02T10:07:45',
    link: 'https://fajnekonkursy.pl/na-facebooku/w-kabinie-volvo/',
    title: { rendered: 'Konkurs &#8222;W kabinie Volvo&#8221;' },
    categories: [29],
    content: {
      rendered:
        '<div class="fusion-countdown"><div class="fusion-countdown-heading">Konkurs kończy się za:</div><div class="fusion-countdown-counter-wrapper" id="fusion-countdown-1" data-timer="2026-12-18-11-59-59"><div class="fusion-digit">0</div><div class="fusion-dash-title">Dni</div><div class="fusion-dash-title">Sek</div></div></div>' +
        '<h2>Wygraj nagrody 🎁</h2><p>• 3 x gadżety Volvo Trucks o wartości 416,16 zł</p>' +
        '<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>' +
        '<h3>Zasady konkursu „W kabinie Volvo”</h3><p>Do dnia 18.12.2026 dokończ zdanie i opublikuj je w komentarzu. Jury wybierze 5 najciekawszych odpowiedzi.</p>' +
        '<a href="https://www.facebook.com/sharer/sharer.php?u=x"></a><a href="https://www.facebook.com/photo?fbid=1613902574110060"><img src="x.png"></a>',
    },
  };
  const c = fkContest(post, { 29: 'na-facebooku', 72: 'archiwum' });
  assert.equal(c.id, 'fk:68543');
  assert.equal(c.title, 'Konkurs „W kabinie Volvo”');
  assert.equal(c.end, '2026-12-18');
  assert.equal(c.start, '2026-12-02');
  assert.equal(c.url, 'https://www.facebook.com/photo?fbid=1613902574110060');
  assert.match(c.prizes, /3 x gadżety/);
  assert.match(c.task, /dokończ zdanie/);
  assert.doesNotMatch(c.task, /kończy się za|adsbygoogle/);
  assert.equal(fkContest({ ...post, content: { rendered: '<p>Artykuł bez licznika</p>' } }, {}), null);
  assert.equal(fkContest({ ...post, categories: [72] }, { 72: 'archiwum' }).archived, true);
});

test('zgarniajto.pl: treść wpisu i strona konkursu', () => {
  const page = parseZgPage(
    '<div class="zgt-sources-org">Organizator: <strong>Karlsbad</strong></div><div class="zgt-date-row"><div class="zgt-date-card"><span><i class="fa fa-calendar"></i> Początek konkursu</span><strong>01.12.2026</strong></div>' +
      '<div class="zgt-date-card"><span><i class="fa fa-calendar-check-o"></i> Koniec konkursu</span><strong>14.12.2026</strong></div></div>' +
      '<div class="zgt-cta-row"><a class="zgt-cta-main" href="https://swietazmilka.pl/" target="_blank">Weź udział</a><a class="zgt-cta-rules" href="https://swietazmilka.pl/r.pdf">Regulamin</a></div>',
  );
  assert.deepEqual(page, { start: '2026-12-01', end: '2026-12-14', org: 'Karlsbad', url: 'https://swietazmilka.pl/', rules: 'https://swietazmilka.pl/r.pdf' });
  const html = '<p>Codziennie do wygrania telewizor Samsung.</p><h2>Zasady konkursu</h2><p>1. Kup w Dino produkty Milka za 20 zł<br>2. Odpowiedz na pytanie</p><h2>Nagrody w konkursie</h2><p>– 14x telewizor Samsung<br>– 50x bon Dino o wartości 500 zł</p>';
  assert.deepEqual(zgSplit(html), { summary: 'Codziennie do wygrania telewizor Samsung.', task: '1. Kup w Dino produkty Milka za 20 zł\n2. Odpowiedz na pytanie', prizes: '– 14x telewizor Samsung\n– 50x bon Dino o wartości 500 zł' });
  const cats = { 14: { id: 14, slug: 'promocyjne', parent: 3 }, 4990: { id: 4990, slug: 'dino', parent: 0 } };
  const c = zgContest({ id: 42089, slug: 'konkurs-swieta-z-milka-w-dino', date: '2026-12-01T19:25:29', link: 'https://zgarniajto.pl/konkurs-swieta-z-milka-w-dino/', title: { rendered: 'Konkurs Święta z Milka w Dino' }, categories: [4990, 14], content: { rendered: html } }, page, cats, T);
  assert.equal(c.id, 'zg:konkurs-swieta-z-milka-w-dino');
  assert.equal(c.end, '2026-12-14');
  assert.equal(c.org, 'Karlsbad');
  assert.equal(c.url, 'https://swietazmilka.pl/');
  assert.ok(c.cats.includes('konkursy-promocyjne'));
});

test('zgarniajto.pl: pobieranie – tylko konkursy, strony nowych wpisów, zakończone zapamiętane', async () => {
  const urls = [];
  const pages = {
    'https://zgarniajto.pl/wp-json/wp/v2/categories?per_page=100&_fields=id,slug,parent': JSON.stringify([
      { id: 3, slug: 'konkursy', parent: 0 },
      { id: 14, slug: 'promocyjne', parent: 3 },
      { id: 4, slug: 'promocje', parent: 0 },
      { id: 16, slug: 'zakonczone', parent: 0 },
    ]),
    'https://zgarniajto.pl/wp-json/wp/v2/posts?per_page=100&page=1&categories_exclude=16&_fields=id,slug,date,link,title,categories,content': JSON.stringify([
      { id: 1, slug: 'nowy', date: '2026-12-01T10:00:00', link: 'https://zgarniajto.pl/nowy/', title: { rendered: 'Konkurs Nowy' }, categories: [14], content: { rendered: '<p>Zasady konkursu</p><p>Odpowiedz</p>' } },
      { id: 2, slug: 'cashback', date: '2026-12-01T10:00:00', link: 'https://zgarniajto.pl/cashback/', title: { rendered: 'Promocja zwrot' }, categories: [4], content: { rendered: '' } },
      { id: 3, slug: 'znany', date: '2026-11-20T10:00:00', link: 'https://zgarniajto.pl/znany/', title: { rendered: 'Konkurs Znany' }, categories: [14], content: { rendered: '' } },
      { id: 4, slug: 'po-terminie', date: '2026-10-01T10:00:00', link: 'https://zgarniajto.pl/po-terminie/', title: { rendered: 'Konkurs Stary' }, categories: [14], content: { rendered: '' } },
      { id: 5, slug: 'zabytek', date: '2018-01-01T10:00:00', link: 'https://zgarniajto.pl/zabytek/', title: { rendered: 'Konkurs z 2018' }, categories: [14], content: { rendered: '' } },
    ]),
    'https://zgarniajto.pl/nowy/': '<i class="fa fa-calendar-check-o"></i> Koniec konkursu</span><strong>20.12.2026</strong>',
    'https://zgarniajto.pl/po-terminie/': '<i class="fa fa-calendar-check-o"></i> Koniec konkursu</span><strong>30.11.2026</strong>',
  };
  const get = async (u) => {
    urls.push(u);
    return pages[u] ?? null;
  };
  const r = await fetchZg({
    get,
    sleep: async () => {},
    today: T,
    known: (id) => (id === 'zg:znany' ? { fresh: true, start: '2026-11-20', end: '2026-12-24', org: 'X', url: 'https://x.pl/' } : null),
  });
  assert.deepEqual(r.contests.map((c) => [c.id, c.end]), [['zg:nowy', '2026-12-20'], ['zg:znany', '2026-12-24']]);
  assert.deepEqual(r.ended, [['zg:po-terminie', '2026-11-30']]);
  assert.ok(!urls.includes('https://zgarniajto.pl/znany/')); // świeży – bez pobierania strony
  assert.ok(!urls.includes('https://zgarniajto.pl/cashback/'));
  assert.ok(!urls.includes('https://zgarniajto.pl/zabytek/'));
});

test('link do organizatora: bez udostępniania, reklam i samego agregatora', () => {
  const html =
    '<a href="https://zgarniajto.pl/inny/">inny</a><a href="https://www.facebook.com/sharer/sharer.php?u=1">fb</a>' +
    '<a href="https://example.com/regulamin.pdf">Regulamin</a><a href="https://example.com/konkurs">Strona konkursu</a>';
  assert.equal(externalLink(html, 'zgarniajto.pl'), 'https://example.com/konkurs');
  assert.equal(externalLink('<a href="https://example.com/regulamin.pdf">Regulamin</a>', 'x.pl'), 'https://example.com/regulamin.pdf');
});

test('robot: nowy konkurs z dodatkowej strony, pierwszy import i zachowany opis', () => {
  const byId = new Map();
  const ended = {};
  const c = { id: 'zg:a', site: 'zg', title: 'Konkurs A', url: 'https://a.pl/', src: 'https://zgarniajto.pl/a/', start: '2026-12-01', end: '2026-12-20', task: 'Kup produkt i odpowiedz na pytanie', prizes: '3x 1000 zł', cats: ['konkursy-promocyjne'], detailed: true };
  assert.equal(mergeSource(byId, c, T, { firstImport: true, ended }), true);
  const a = byId.get('zg:a');
  assert.equal(a.seed, true);
  assert.equal(a.flags.purchase, true);
  assert.equal(a.prizeCount, 3);
  assert.equal(a.fetchedAt, T);
  // Następny dzień bez pobierania strony: opis i link zostają.
  assert.equal(mergeSource(byId, { ...c, task: '', url: c.src, detailed: false }, '2026-12-03', { ended }), false);
  assert.equal(byId.get('zg:a').task, c.task);
  assert.equal(byId.get('zg:a').url, 'https://a.pl/');
  assert.equal(byId.get('zg:a').fetchedAt, T);
  // Zakończony, zanim go zobaczyliśmy – tylko do pamięci zakończonych.
  assert.equal(mergeSource(byId, { ...c, id: 'zg:b', end: '2026-11-30' }, T, { ended }), false);
  assert.equal(byId.has('zg:b'), false);
  assert.equal(ended['zg:b'], '2026-11-30');
});

test('powtórzenia z różnych stron: jeden wpis z „też na…”', () => {
  assert.deepEqual(titleTokens('Konkurs „Święta z Milką” w Dino (18+) 2026'), ['swieta', 'milka', 'dino']);
  assert.equal(sameContest({ title: 'Wielka loteria LOTTO!', end: '2027-01-23' }, { title: 'Wielka Loteria LOTTO', end: '2027-01-23' }), true);
  assert.equal(sameContest({ title: 'Konkurs Tuborg w Żabce (18+)', end: '2026-12-10' }, { title: 'Konkurs Warka w Żabce (18+)', end: '2026-12-10' }), false);
  assert.equal(sameContest({ title: 'Wielka loteria LOTTO', end: '2027-01-23' }, { title: 'Wielka loteria LOTTO', end: '2027-03-23' }), false);
  assert.equal(sameContest({ title: 'Inny tytuł', url: 'https://swietazmilka.pl/konkurs', end: '2026-12-14' }, { title: 'Zupełnie inny', url: 'https://www.swietazmilka.pl/konkurs/', end: '2026-12-14' }), true);
  // Sama domena konkursu wystarcza przy tym samym terminie – ale nie profil na Facebooku ani różne posty.
  assert.equal(sameContest({ title: 'Konkurs Ben&Jerry’s w Żabce', url: 'https://konkursbj.pl/', end: '2026-12-10' }, { title: 'Najlepsze wieczory zaczynają się od Ben&Jerry’s', url: 'https://konkursbj.pl', end: '2026-12-10' }), true);
  assert.equal(sameContest({ title: 'A b', url: 'https://www.facebook.com/', end: '2026-12-10' }, { title: 'C d', url: 'https://facebook.com', end: '2026-12-10' }), false);
  assert.equal(sameContest({ title: 'Mikołajki pełne ciepła', url: 'https://www.facebook.com/photo/?fbid=1&set=a.1', end: '2026-12-02' }, { title: 'Gdyby kawa mogła mówić', url: 'https://www.facebook.com/photo/?fbid=2&set=a.1', end: '2026-12-02' }), false);
  // „P&G” to słowo, a nie dwie litery – inny konkurs niż z Pluxee.
  assert.equal(sameContest({ title: 'Konkurs Spełniaj świąteczne marzenia z Pluxee', end: '2026-12-23' }, { title: 'Konkurs "Spełnij świąteczne marzenia z P&G" Kaufland', end: '2026-12-23' }), false);

  const list = [
    { id: 'ak:1', site: 'ak', title: 'Wielka loteria LOTTO!', end: '2027-01-23', firstSeen: '2026-12-02', src: 'https://aktualnekonkursy.pl/ad/1' },
    { id: 'ek:wielka-loteria-lotto', title: 'Wielka Loteria LOTTO', end: '2027-01-23', firstSeen: '2026-11-25' },
    { id: 'zg:wielka-loteria-lotto', site: 'zg', title: 'Wielka Loteria LOTTO', end: '2027-01-23', firstSeen: '2026-12-02', src: 'https://zgarniajto.pl/wielka-loteria-lotto/' },
    { id: 'fk:2', site: 'fk', title: 'Wielka loteria LOTTO', end: '2027-01-23', firstSeen: '2026-12-02', src: 'https://fajnekonkursy.pl/loterie/wielka-lotto/', dup: 'stare' },
    { id: 'zg:inny', site: 'zg', title: 'Konkurs Tuborg w Żabce', end: '2026-12-10', firstSeen: '2026-12-02' },
    { id: 'ig:x', origin: 'ig', title: 'Wielka loteria LOTTO', end: '2027-01-23', firstSeen: '2026-12-01' },
  ];
  assert.equal(dedupe(list), 3);
  const [ak, ek, zg, fk, inny, ig] = list;
  assert.equal(ek.dup, undefined);
  assert.deepEqual(ek.also.map((a) => a.site), ['zg', 'fk', 'ak']);
  assert.equal(ak.dup, ek.id);
  assert.equal(zg.dup, ek.id);
  assert.equal(fk.dup, ek.id);
  assert.equal(inny.dup, undefined);
  assert.equal(ig.dup, undefined);

  // Aplikacja: duplikaty ukryte, chyba że masz przy nich zapisany status.
  const shown = allContests({ contests: list }, { items: { 'zg:wielka-loteria-lotto': { s: 'todo' } } }).map((c) => c.id);
  assert.deepEqual(shown, ['ek:wielka-loteria-lotto', 'zg:wielka-loteria-lotto', 'zg:inny', 'ig:x']);
  assert.equal(siteOf(ek), 'ek');
  assert.equal(siteOf(ig), 'ig');
  assert.equal(siteOf({ id: 'm1', manual: true }), 'manual');
  assert.deepEqual(sitesOf(ek), ['ek', 'zg', 'fk', 'ak']);
});

test('wyniki zakończonych konkursów i najważniejsze konkursy', () => {
  assert.deepEqual(resultsInfo({ end: '2026-11-25' }, {}, T), { date: '2026-11-28', estimated: true, ready: true });
  assert.deepEqual(resultsInfo({ end: '2026-11-30' }, {}, T), { date: '2026-12-03', estimated: true, ready: false });
  assert.deepEqual(resultsInfo({ end: '2026-11-30', results: '2026-12-15' }, {}, T), { date: '2026-12-15', estimated: false, ready: false });
  assert.deepEqual(resultsInfo({ end: '2026-11-30' }, { results: '2026-12-01' }, T), { date: '2026-12-01', estimated: false, ready: true });
  assert.equal(isImportant({ tier: 'high' }), true);
  assert.equal(isImportant({ tier: 'low' }, ['ski']), true);
  assert.equal(isImportant({ tier: 'mid' }, []), false);
  assert.equal(isImportant({ tier: 'mid' }, ['odds']), false); // sama duża szansa – zielona etykieta, bez złota
});
