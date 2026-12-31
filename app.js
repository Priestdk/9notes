'use strict';

/* ---------- Lokal database (IndexedDB) ----------
 * Alle poster har id, createdAt, updatedAt og deleted (gravsten i stedet for
 * rigtig sletning), så synkronisering kan tilføjes senere uden datamigrering. */
// Databasens interne navn beholdes, så eksisterende noter ikke forsvinder.
const DB_NAME = 'noter';
// v2: opgavelister ('lists'); v3: notesektioner ('sections'); v4: mappe på computeren ('files'
// med en post pr. fil og 'settings'). v4 tilføjer kun lagre og rører ingen eksisterende poster.
const DB_VERSION = 4;
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const name of ['notes', 'tasks', 'lists', 'sections']) {
        if (!req.result.objectStoreNames.contains(name)) {
          req.result.createObjectStore(name, { keyPath: 'id' });
        }
      }
      // Kun på denne computer; synkroniseres ikke (se mappe-browser.js).
      if (!req.result.objectStoreNames.contains('files')) req.result.createObjectStore('files', { keyPath: 'path' });
      if (!req.result.objectStoreNames.contains('settings')) req.result.createObjectStore('settings', { keyPath: 'key' });
    };
    // Et andet 9Notes-vindue med en ældre version holder databasen åben.
    req.onblocked = () => {
      const banner = $('updateBanner');
      banner.textContent = txt('luk_andre_vinduer');
      banner.hidden = false;
    };
    req.onsuccess = () => {
      const d = req.result;
      // En nyere version i et andet vindue vil opgradere: giv slip og genindlæs.
      d.onversionchange = () => { d.close(); location.reload(); };
      resolve(d);
    };
    req.onerror = () => reject(req.error);
  });
}

function run(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
  });
}
const getAll = (store) => run(store, 'readonly', (s) => s.getAll());
// Lokal gemning uden sync (bruges til poster, der kommer fra en anden enhed).
const putLocal = (store, obj) => run(store, 'readwrite', (s) => s.put(obj));
// Al gemning går herigennem, så sync.js og mappen på computeren også får ændringen med.
const save = async (store, obj) => {
  await putLocal(store, obj);
  window.nineSync?.push(store, obj);
  window.NineMappe?.changed();
};

function newRecord(fields) {
  const now = Date.now();
  return { id: crypto.randomUUID(), createdAt: now, updatedAt: now, deleted: false, ...fields };
}

// Levende poster: hverken slettet permanent (deleted), i papirkurven (trashedAt) eller arkiveret (archivedAt, kun noter).
const isLive = (r) => !r.deleted && !r.trashedAt && !r.archivedAt;
// Noter, man kan linke til: også de arkiverede.
const inUse = (n) => !n.deleted && !n.trashedAt;

/* ---------- Tilstand ---------- */
let notes = [];
let tasks = [];
let lists = [];
let sections = [];
let currentId = null;
let currentListId = localStorage.getItem('currentList');
let view = 'notes';
// Desktop: den sektion, der vises i notekolonnen (null = alle noter, '' = Uden sektion).
let sectionFilter = null;

const $ = (id) => document.getElementById(id);

// Appens egen spørgeboks. Browserens prompt/confirm/alert viser sidens adresse øverst.
// ask(tekst) → true/false. ask(tekst, { input: '' }) → den indtastede tekst eller null.
// okKey og cancelKey: tekstnøgler til knapperne; danger: rød knap; alert: kun én knap; focusCancel: Annuller
// får fokus (til spørgsmål, der dukker op af sig selv, så Enter ikke siger ja).
// Der er kun én boks: kaldene stilles i kø, så hvert svar kun gælder sit eget spørgsmål.
let askQueue = Promise.resolve();
function ask(message, options) {
  const answer = askQueue.then(() => showAsk(message, options));
  askQueue = answer.catch(() => {});
  return answer;
}
function showAsk(message, { input, type = 'text', min = '', okKey = 'ok', danger = false, alert = false, focusCancel = false, cancelKey = 'annuller' } = {}) {
  const dlg = $('askDialog'), field = $('askInput');
  $('askText').textContent = message;
  field.hidden = input === undefined;
  field.type = type; field.min = min;
  field.value = input ?? '';
  $('askOk').textContent = txt(okKey);
  $('askOk').classList.toggle('danger', danger);
  $('askCancel').hidden = alert;
  $('askCancel').textContent = txt(cancelKey);
  dlg.returnValue = '';
  dlg.showModal();
  if (!field.hidden) field.focus();
  else if (focusCancel && !alert) $('askCancel').focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      resolve(input === undefined ? ok : ok ? field.value : null);
    }, { once: true });
  });
}
const editor = $('editor');

/* ---------- Sprog ----------
 * Alle tekster står i tekster.csv (se sprog.js). Elementer i index.html får deres tekst
 * fra data-t (tekst), data-t-title, data-t-aria og data-t-placeholder. */
let txt = Object.assign((key) => key, { count: (key) => key, all: () => [] });
let LOCALE = 'da';

async function loadTexts() {
  try {
    const table = Sprog.parse(await fetch('tekster.csv').then((r) => r.text()));
    const lang = Sprog.pickLanguage(table.langs, navigator.languages);
    txt = Sprog.translator(table, lang);
    LOCALE = Sprog.locale(lang, navigator.languages);
    document.documentElement.lang = lang;
  } catch (e) { console.warn('Sprog: tekster.csv kunne ikke læses', e); }
  const attrs = { tTitle: 'title', tAria: 'aria-label', tPlaceholder: 'placeholder' };
  for (const el of document.querySelectorAll('[data-t], [data-t-title], [data-t-aria], [data-t-placeholder]')) {
    if (el.dataset.t) el.textContent = txt(el.dataset.t);
    for (const [k, attr] of Object.entries(attrs)) if (el.dataset[k]) el.setAttribute(attr, txt(el.dataset[k]));
  }
}

/* ---------- Navigation ---------- */
/* Det sidste skærmbillede huskes pr. enhed, så appen starter samme sted næste gang. */
function remember() {
  localStorage.setItem('lastScreen', JSON.stringify({ view, noteId: currentId, screen: document.body.dataset.screen, section: sectionFilter }));
}

function setView(v) {
  if (v !== 'notes' && v !== 'note') leaveNote();
  view = v;
  queueMicrotask(remember);
  // 'notes': hele notelisten med datoer + editoren. 'note': kun editoren (noten er valgt i sidepanelet).
  document.body.classList.toggle('single-view', v !== 'notes');
  $('noteListPane').hidden = v !== 'notes';
  $('editorPane').hidden = v !== 'notes' && v !== 'note';
  $('tasksPane').hidden = v !== 'tasks';
  $('trashPane').hidden = v !== 'trash' && v !== 'archive';
  $('remindersPane').hidden = v !== 'reminders';
  $('overviewPane').hidden = v !== 'overview';
  $('notesNav').classList.toggle('active', v === 'notes');
  closeMenu();
  renderLists();
  renderNoteList();
  // På mobil åbnes tastaturet ikke af sig selv.
  if (v === 'tasks') { renderTasks(); if (!mobile.matches) $('taskInput').focus(); }
  if (v === 'trash' || v === 'archive') renderTrash();
  if (v === 'reminders') renderReminders();
  syncGraph();
}

/* ---------- Mobil: én skærm ad gangen ----------
 * Skærmene er 'menu' (sidepanelet, startskærmen), 'list' (alle noter med datoer) og
 * 'detail' (note, opgaveliste eller papirkurv). På smalle skærme vises kun den aktuelle, og hver ny skærm lægges i
 * browserens historik, så Androids tilbage-knap går et skridt tilbage. */
const mobile = matchMedia('(max-width: 700px)');
let screens = ['menu'];

function setScreen(s) {
  document.body.dataset.screen = s;
  remember();
}

function go(s) {
  if (!mobile.matches) return;
  if (s === 'menu') {
    const depth = screens.length - 1;
    if (depth > 0) history.go(-depth); else setScreen('menu');
    return;
  }
  if (screens[screens.length - 1] === s) { setScreen(s); return; }
  screens.push(s);
  history.pushState({ depth: screens.length - 1 }, '');
  setScreen(s);
}

function back() {
  if (screens.length > 1) history.back(); else setScreen('menu');
}

window.addEventListener('popstate', (e) => {
  const depth = Math.min(e.state?.depth || 0, screens.length - 1);
  screens.length = depth + 1;
  const step = trail[depth];
  trail.length = Math.min(trail.length, depth);
  if (screens[depth] !== 'detail') leaveNote();
  if (step?.view === 'overview') setView('overview');
  else if (step && notes.some((n) => n.id === step.id && inUse(n))) {
    if (view !== step.view) setView(step.view);
    openNote(step.id);
  }
  setScreen(screens[depth]);
  updateReturn();
});

/* Et link til en anden note er også et skridt i historikken, på computer og mobil: trail[dybde] er
 * noten, man kom fra, og to den, linket førte til. */
const trail = [];
function stepTo(id) {
  const depth = screens.length - 1;
  trail.length = depth;
  trail[depth] = { id: currentId, view: ['notes', 'overview'].includes(view) ? view : 'note', to: id };
  screens.push('detail');
  history.pushState({ depth: depth + 1 }, '');
}
function visitNote(id) {
  if (id === currentId && view !== 'overview') { $('noteScroll').scrollTop = 0; return; }
  stepTo(id);
  editor.blur(); // på mobil åbner tastaturet ikke, før man selv trykker i noten
  if (view !== 'notes' && view !== 'note') setView('note');
  openNote(id);
  setScreen('detail');
}

// Et link til en opgave åbner den i sin liste, og tilbage fører til siden, man kom fra.
function visitTask(id) {
  const t = usableTask(id);
  if (!t) { showInfo(txt('opgave_mangler')); return; }
  stepTo(id);
  editor.blur();
  showTask(t);
  setScreen('detail');
}

// På computeren vises tilbage-knappen kun i en note, man er kommet til ad et link.
function updateReturn() {
  document.body.classList.toggle('can-return', !!trail.length && trail[trail.length - 1]?.to === currentId);
}

/* ---------- Opgavelister ---------- */
// Rækkefølgen styres af order; ældre poster uden order bruger tidspunkterne.
const listOrder = (l) => l.order ?? l.createdAt;
const noteOrder = (n) => n.order ?? n.updatedAt;
const sectionOrder = (s) => s.order ?? s.createdAt;

const liveLists = () =>
  lists.filter(isLive).sort((a, b) => listOrder(a) - listOrder(b));

/* I menuen kan én opgaveliste foldes ud, så dens åbne opgaver står under navnet
 * og kan krydses af. Hvilken, huskes kun på denne enhed. */
let peekListId = localStorage.getItem('openTaskList');

function togglePeek(id) {
  peekListId = peekListId === id ? null : id;
  if (peekListId) localStorage.setItem('openTaskList', peekListId);
  else localStorage.removeItem('openTaskList');
  renderLists();
}

function renderLists() {
  if (view === 'overview') updateOverview(); // en opgave kan være færdig eller udsat
  const nav = $('listNav');
  nav.innerHTML = '';
  for (const l of liveLists()) {
    const open = tasks.filter((t) => t.listId === l.id && isLive(t) && !t.done && !isWaiting(t))
      .sort((a, b) => a.createdAt - b.createdAt);
    const peek = l.id === peekListId;
    const b = document.createElement('button');
    b.className = 'nav-item list-item' + (view === 'tasks' && l.id === currentListId ? ' active' : '') + (peek ? '' : ' folded');
    b.dataset.listId = l.id;
    const chev = document.createElement('span'); chev.className = 'chev'; chev.innerHTML = CHEV;
    chev.title = txt(peek ? 'fold_sammen' : 'vis_opgaver_her');
    const name = document.createElement('span'); name.className = 'nav-name'; name.textContent = l.name;
    const count = document.createElement('span'); count.className = 'count'; count.textContent = open.length || '';
    b.append(chev, name, count);
    nav.append(b);
    if (!peek) continue;
    const ul = document.createElement('ul');
    ul.className = 'list-peek';
    for (const t of open) {
      const li = document.createElement('li');
      li.dataset.taskId = t.id;
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.setAttribute('aria-label', txt('marker_faerdig'));
      const text = document.createElement('span'); text.className = 'peek-text'; text.textContent = t.text || txt('uden_tekst');
      li.append(cb, text, bellButton());
      ul.append(li);
    }
    if (!open.length) ul.insertAdjacentHTML('beforeend', `<li class="peek-empty">${txt('ingen_aabne_opgaver')}</li>`);
    nav.append(ul);
  }
  renderTrashCount();
}

function openList(id) {
  currentListId = id;
  localStorage.setItem('currentList', id);
  setView('tasks');
}

async function createList() {
  const list = newRecord({ name: txt('ny_liste') });
  lists.push(list);
  openList(list.id);
  go('detail');
  $('listName').focus();
  $('listName').select();
  await save('lists', list);
}

/* Ny opgave fra knappen eller ⌃⌥O: et lille felt, så man bliver, hvor man er. */
const defaultList = () =>
  liveLists().find((l) => txt.all('standardliste').includes(l.name)) || liveLists()[0];

let quickCaret = null; // markøren i noten, så man kan skrive videre samme sted bagefter

function openTaskDialog() {
  if (document.querySelector('dialog[open]')) return;
  const sel = getSelection();
  quickCaret = document.activeElement === editor && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  const live = liveLists();
  const chosen = (view === 'tasks' && live.find((l) => l.id === currentListId)) || defaultList();
  // Er der ingen lister, oprettes "Opgaver" først, når opgaven gemmes.
  $('quickList').replaceChildren(...(live.length ? live : [{ id: '', name: txt('standardliste') }])
    .map((l) => new Option(l.name, l.id, false, l === chosen)));
  $('quickTask').value = '';
  $('taskDialog').returnValue = '';
  $('taskDialog').showModal();
  $('quickTask').focus();
}

async function addQuickTask() {
  if (quickCaret && editor.contains(quickCaret.startContainer) && editor.contains(quickCaret.endContainer)) {
    editor.focus();
    getSelection().removeAllRanges();
    getSelection().addRange(quickCaret);
  }
  quickCaret = null;
  const text = $('quickTask').value.trim();
  if ($('taskDialog').returnValue !== 'ok' || !text) return;
  // Listen kan være slettet på en anden enhed, mens feltet var åbent.
  let list = liveLists().find((l) => l.id === $('quickList').value) || defaultList();
  if (!list) {
    list = newRecord({ name: txt('standardliste') });
    lists.push(list);
    await save('lists', list);
    currentListId = list.id;
  }
  await addTask(text, list.id);
  showInfo(txt('tilfoejet_til', { navn: list.name }));
}

async function addTask(text, listId) {
  const t = newRecord({ text, done: false, listId });
  tasks.push(t);
  await save('tasks', t);
  if (view === 'tasks') renderTasks(); else renderLists();
}

async function renameList() {
  const list = lists.find((l) => l.id === currentListId);
  const name = $('listName').value.trim();
  if (!list || !name || name === list.name) { $('listName').value = list ? list.name : ''; return; }
  Object.assign(list, { name, updatedAt: Date.now() });
  await save('lists', list);
  renderLists();
}

async function deleteList() {
  const list = lists.find((l) => l.id === currentListId);
  if (!list) return;
  // Opgaverne bliver liggende med listId og kommer tilbage, hvis listen gendannes.
  await moveToTrash('lists', list);
  const next = liveLists()[0];
  if (next) openList(next.id); else setView('notes');
}

/* Første start med lister: opret "Opgaver" og flyt opgaver uden liste ind i den. */
async function ensureLists() {
  // Kun ved allerførste start; ligger alle lister i papirkurven, oprettes ingen ny.
  if (!lists.length) {
    const list = newRecord({ name: txt('standardliste') });
    lists.push(list);
    await save('lists', list);
  }
  const first = liveLists()[0];
  if (!first) { currentListId = null; return; }
  for (const t of tasks.filter((x) => !x.listId)) {
    Object.assign(t, { listId: first.id, updatedAt: Date.now() });
    await save('tasks', t);
  }
  if (!liveLists().some((l) => l.id === currentListId)) currentListId = first.id;
}

/* ---------- Notesektioner ----------
 * Sektioner deler notelisten op og kan foldes sammen. Om en sektion er foldet
 * sammen, huskes kun på denne enhed. */
const liveSections = () =>
  sections.filter(isLive).sort((a, b) => sectionOrder(a) - sectionOrder(b));
// Sidepanelet og notelisten husker hver for sig, hvad der er foldet sammen.
const folds = { list: 'collapsedSections', side: 'collapsedSideSections' };
const loadFold = (k) => new Set(JSON.parse(localStorage.getItem(k) || localStorage.getItem(folds.list) || '[]'));
const collapsed = loadFold(folds.list);
const collapsedSide = loadFold(folds.side);

function setFold(key, side, fold) {
  const set = side ? collapsedSide : collapsed;
  if (fold) set.add(key); else set.delete(key);
  localStorage.setItem(side ? folds.side : folds.list, JSON.stringify([...set]));
}

// Menuen på mobil har højst én sektion åben; på desktop kan flere være åbne.
const oneSectionOpen = (side) => side && mobile.matches;
const sectionKeys = () => [...liveSections().map((s) => s.id), 'none'];

function toggleSection(key, side) {
  const unfold = (side ? collapsedSide : collapsed).has(key);
  if (unfold && oneSectionOpen(side)) for (const k of sectionKeys()) if (k !== key) collapsedSide.add(k);
  setFold(key, side, !unfold);
  renderNoteList();
}

/* Et klik på sektionens navn i menuen viser dens noter for sig: på desktop i
 * kolonnen til højre (og sektionen foldes sammen i sidepanelet), på mobil på
 * næste side. */
function showSection(key) {
  if (!mobile.matches) setFold(key || 'none', true, true);
  sectionFilter = key;
  setView('notes');
  go('list');
}

async function createSection() {
  const name = (await ask(txt('ny_sektion_navn'), { input: '' }))?.trim();
  if (!name) return;
  const last = liveSections().at(-1);
  const s = newRecord({ name, order: last ? sectionOrder(last) + 1000 : Date.now() });
  sections.push(s);
  await save('sections', s);
  renderNoteList();
}

async function renameSection(id) {
  const s = sections.find((x) => x.id === id);
  if (!s) return;
  const name = $('sectionName').value.trim();
  if (!name || name === s.name) { $('sectionName').value = s.name; return; }
  Object.assign(s, { name, updatedAt: Date.now() });
  await save('sections', s);
  renderNoteList();
}

// Noterne slettes ikke: de flyttes til "Uden sektion".
async function deleteSection(id) {
  const s = sections.find((x) => x.id === id);
  if (!await ask(txt('slet_sektion_spoerg', { navn: s.name }), { okKey: 'slet', danger: true })) return;
  for (const n of notes.filter((x) => x.sectionId === id)) {
    Object.assign(n, { sectionId: null, updatedAt: Date.now() });
    await save('notes', n);
  }
  Object.assign(s, { name: '', deleted: true, updatedAt: Date.now() });
  await save('sections', s);
  if (sectionFilter === id) { sectionFilter = null; go('menu'); }
  renderNoteList();
}

/* ---------- Noter ---------- */
const liveNotes = () =>
  notes.filter(isLive).sort((a, b) => (!!b.pinned - !!a.pinned) || noteOrder(b) - noteOrder(a));

function textLines(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  div.querySelectorAll('p,h1,h2,h3,h4,li,div,br').forEach((el) => el.after('\n'));
  div.querySelectorAll('ul,ol,tr').forEach((el) => el.before('\n')); // underpunkter og tabelrækker
  div.querySelectorAll('td').forEach((el) => el.after(' '));
  return div.textContent.split('\n').map((s) => s.trim()).filter(Boolean);
}

function formatDate(ts) {
  return new Date(ts).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}

// Hjerte: udfyldt = fastgjort, tomt = ikke fastgjort.
const HEART = (filled) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.9 3.6 4.5 7 4.5c2 0 3.6 1.1 5 2.9 1.4-1.8 3-2.9 5-2.9 3.4 0 5.6 3.4 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2Z" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;

function pinHeart() {
  const b = document.createElement('button');
  b.className = 'pin-heart'; b.dataset.act = 'unpin';
  b.title = txt('frigoer_tip'); b.setAttribute('aria-label', b.title);
  b.innerHTML = HEART(true);
  return b;
}

function noteItem(n, group, compact) {
  const [title = txt('ny_note'), ...rest] = textLines(n.html);
  const li = document.createElement('li');
  li.className = (n.id === currentId && (view === 'notes' || view === 'note') ? 'active' : '') + (n.pinned ? ' pinned-note' : '');
  li.dataset.id = n.id;
  li.dataset.group = group;
  if (compact) { // sidepanelet: kun titlen
    const t = document.createElement('span'); t.className = 'nav-name'; t.textContent = title;
    li.append(t);
    if (n.pinned) li.append(pinHeart());
    return li;
  }
  const t = document.createElement('div'); t.className = 'note-title'; t.textContent = title;
  if (n.by === 'ai') {
    const tag = document.createElement('span');
    tag.className = 'ai-tag'; tag.textContent = txt('ai_ai'); tag.title = txt('ai_maerke_tip');
    t.append(tag);
  }
  const s = document.createElement('div'); s.className = 'note-snippet'; s.textContent = rest.join(' ');
  const d = document.createElement('div'); d.className = 'note-date'; d.textContent = formatDate(n.updatedAt);
  li.append(t, s, d);
  if (n.pinned) li.append(pinHeart());
  return li;
}

const CHEV = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function sectionHeader(key, name, count, section, folded, active) {
  const li = document.createElement('li');
  li.className = 'list-group section-header' + (folded ? ' folded' : '') + (active ? ' active' : '');
  li.dataset.key = key;
  if (section) li.dataset.sid = section.id;
  const chev = document.createElement('span'); chev.className = 'chev'; chev.innerHTML = CHEV;
  chev.title = txt(folded ? 'fold_ud' : 'fold_sammen');
  const label = document.createElement('span'); label.className = 'section-name'; label.textContent = name;
  const c = document.createElement('span'); c.className = 'count'; c.textContent = count || '';
  li.append(chev, label, c);
  return li;
}

/* Notelisten: fastgjorte noter øverst (uden overskrift, med hjerte), så brugerens
 * sektioner og "Uden sektion". En fastgjort note beholder sin sektion: på sektionens
 * egen side står den øverst, men under overskriften i listen står den ikke igen.
 * Uden sektioner vises en ren liste uden overskrifter. */
function renderNoteList() {
  buildNoteList($('noteList'), false);
  buildNoteList($('sideNotes'), true);
  updateOverview();
}

/* ---------- Overblik ----------
 * Noten "Briefing" som kort (se overblik.js). Opgaver og punkter under Husk kan krydses af. Den åbner af sig selv én gang pr.
 * briefing, når man kommer til appen, men aldrig, mens man er i gang. */
const AWAY = 30 * 60000; // så længe skal man have været væk, før siden må åbne igen
const ARRIVAL = 60000;   // så længe må en ny briefing være om at komme med synkroniseringen
let overviewDrawn = '', awayAt = -Infinity, arrivedAt = -Infinity;
const briefing = () => Overblik.find(notes, Md.title);
const overviewSeen = (note) => localStorage.setItem('overblikSet', Overblik.mark(note.html));

function updateOverview() {
  const note = briefing();
  $('overviewNav').hidden = !note;
  $('overviewNav').classList.toggle('active', view === 'overview');
  if (view === 'overview') {
    if (note) renderOverview(note); else setView('note');
  } else if (note && note.id === currentId && editorFocused()) overviewSeen(note); // brugeren retter selv i den
  else if (note) openFreshOverview(note);
}

function openFreshOverview(note = briefing()) {
  if (!note || view === 'overview' || Date.now() - arrivedAt > ARRIVAL || document.visibilityState !== 'visible') return;
  if (localStorage.getItem('overblikSet') === Overblik.mark(note.html) || document.querySelector('dialog[open]')) return;
  arrivedAt = -Infinity;
  setView('overview');
  go('detail');
}

// arrived: appen er åbnet som normalt, ikke ved et tryk på en påmindelse.
function wireOverview(arrived) {
  const leave = () => { if (awayAt === -Infinity) awayAt = Date.now(); };
  const come = () => {
    if (document.visibilityState !== 'visible') return;
    const away = Date.now() - awayAt;
    awayAt = -Infinity;
    if (away !== Infinity && away >= AWAY) arrivedAt = Date.now();
    updateOverview(); // også en ny dag
  };
  window.addEventListener('blur', leave);
  window.addEventListener('focus', come);
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? leave() : come()));
  // Rører man appen, er man i gang, og så åbner siden ikke af sig selv.
  for (const t of ['pointerdown', 'keydown']) document.addEventListener(t, () => { arrivedAt = -Infinity; }, true);
  if (!arrived) return;
  arrivedAt = Date.now();
  if (document.visibilityState !== 'visible') awayAt = 0; // åbnet i baggrunden: den tæller, når man ser den
  openFreshOverview();
}

/* Skal linjen med opgaven være væk? Ja, når den er færdig, slettet eller udsat, efter at briefingen blev
 * skrevet. En opgave, enheden ikke kender (endnu), vises uden et felt. */
const undone = new Map(); // id → påmindelsen, den fik tilbage ved Fortryd: den er ikke udsat
function taskGone(id, written) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return false;
  return t.done || !usableTask(id) || (isWaiting(t) && t.updatedAt > written && undone.get(id) !== t.remindAt);
}

function renderOverview(note) {
  const head = Overblik.parse(note.html), today = Overblik.isToday(head.date, note.updatedAt);
  const written = Overblik.writtenAt(head.date, head.meta, note.updatedAt);
  const { date, meta, cards, sources } = Overblik.parse(note.html, (id) => taskGone(id, written));
  for (const row of cards.flatMap((c) => c.rows)) if (row.task && !usableTask(row.task)) delete row.task;
  const log = Overblik.find(notes, Md.title, Overblik.LOG);
  const shown = note.html, drawn = JSON.stringify([new Date().toDateString(), today, shown, cards, log?.id, log?.html]);
  overviewSeen(note);
  if (drawn === overviewDrawn) return;
  overviewDrawn = drawn;
  const el = overviewEl;
  const top = el('div', 'overview-top');
  const status = el('p', `overview-status${today ? '' : ' old'}`, [today ? '' : txt('overblik_gammel'), meta && meta[0].toUpperCase() + meta.slice(1)].filter(Boolean).join(' · '));
  // Dagens dato skrives kort: "Mandag 4. maj". En ældre vises, som den står.
  const day = today ? date.replace(/ d\. (?=\d)/, ' ').replace(/ \d{4}$/, '') : date;
  top.append(el('h1', '', day || txt('overblik')), status);
  const grid = el('div', 'overview-grid');
  for (const c of cards) {
    const card = el('section', ['overview-card', c.first && 'first', c.wide && 'wide', c.short && 'short', c.urgent && 'urgent'].filter(Boolean).join(' '));
    if (c.title) {
      const h = el('h2'), b = el('button', '', c.title);
      b.type = 'button'; b.title = txt('overblik_aabn');
      h.append(b); card.append(h);
    }
    for (const r of c.rows) {
      const row = el('p', `overview-row ${r.kind}${r.when && !c.first ? ' timed' : ''}`), body = el('span');
      const when = r.when && el('span', 'when', r.when);
      if (when && !c.first) row.append(when, ' ');
      overviewParts(body, r.parts);
      if (when && c.first) body.append(' ', when); // under teksten, så linjerne flugter
      row.append(body); card.append(row);
      if (!r.task && !r.cut) continue;
      const box = el('input'), field = el('label', 'overview-check');
      box.type = 'checkbox';
      box.setAttribute('aria-label', txt('kryds_af', { tekst: r.parts.map((p) => p.text).join('') }));
      box.addEventListener('change', () => (r.task ? finishTask(r.task) : dropLine(note, shown, r.cut)));
      field.append(box);
      row.classList.add('checkable');
      const text = el('span'); text.append(...body.childNodes);
      body.append(field, text);
    }
    grid.append(card);
  }
  $('overview').replaceChildren(top, grid, ...brainCards(log, sources));
}

function overviewEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function overviewParts(body, parts) {
  for (const part of parts) {
    if (!part.target) { body.append(part.text); continue; }
    const b = overviewEl('button', 'overview-link', part.text);
    b.type = 'button'; b.dataset.target = part.target;
    body.append(b);
  }
}

const firstUpper = (s) => s[0].toUpperCase() + s.slice(1);
// "I dag", "I går" og ellers "Man. 28. dec."
function dayName(day) {
  const days = Math.round((day - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return firstUpper(days === 0 || days === -1 ? new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' }).format(days, 'day') : reminderDate(day.getTime()));
}

/* "Din second brain" under briefingen: Aktivitet og Scannet i alt fra noten Ændringslog og Forbindelser fra
 * briefingen. Kun visning. Et kort uden indhold er væk, og uden kort er overskriften det også. */
const ACTIVITY_ROWS = 5;
function brainCards(log, sources) {
  const el = overviewEl;
  const grid = el('div', 'overview-brain');
  const add = (cls, title, note) => {
    const card = el('section', `overview-card ${cls}`), h = el('h3'), b = el('button', '', title);
    b.type = 'button'; b.title = txt(note ? 'log_aabn' : 'overblik_aabn');
    if (note) card.dataset.note = note.id;
    h.append(b); card.append(h); grid.append(card);
    return card;
  };
  const list = log ? Overblik.activity(log.html) : [], scanned = Overblik.scanned(list);
  if (list.length) {
    const ol = el('ol');
    for (const a of list.slice(0, ACTIVITY_ROWS)) {
      const li = el('li'), body = el('p');
      li.append(el('span', 'when', a.at ? txt('aktivitet_tid', { dag: dayName(a.day), tid: reminderTime(a.at.getTime()) }) : dayName(a.day)), body);
      overviewParts(body, a.parts);
      ol.append(li);
    }
    add('activity', txt('aktivitet'), log).append(ol);
  }
  if (scanned) {
    const card = add('scanned', txt('scannet'), log);
    card.append(el('p', 'number', scanned.total.toLocaleString(LOCALE)));
    if (scanned.items.length) card.append(el('p', 'note', `${dayName(scanned.day)}: ${scanned.items.map(([n, what]) => `${n.toLocaleString(LOCALE)} ${what}`).join(', ')}`));
    const dato = scanned.since.toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
    card.append(el('p', 'note', txt('scannet_siden', { dato })));
  }
  if (sources.length) {
    const ul = el('ul');
    for (const s of sources) {
      const li = el('li', s.ok ? '' : 'bad');
      li.append(el('span', '', s.name), el('span', 'state', txt(s.ok ? 'virker' : 'virker_ikke')));
      ul.append(li);
    }
    add('sources', txt('forbindelser')).append(ul);
  }
  return grid.childElementCount ? [el('h2', 'overview-title', txt('second_brain')), grid] : [];
}

async function finishTask(id) {
  const t = usableTask(id);
  if (!t) { updateOverview(); return; }
  const remindAt = reminderOf(t);
  await updateTask(id, { done: true });
  showInfo(txt('opgave_faerdig'), () => {
    if (!usableTask(id)) return;
    undone.set(id, remindAt);
    updateTask(id, { done: false, remindAt });
  });
}

// Fjerner et punkt under Husk fra briefingen. drawn: noten, som den så ud, da punktet blev vist.
async function dropLine(note, drawn, cut) {
  const write = async (from, to) => {
    if (note.html !== from || !inUse(note)) { overviewDrawn = ''; updateOverview(); return false; } // rettet imens
    Object.assign(note, { html: to, order: noteOrder(note), updatedAt: Math.max(Date.now(), note.updatedAt + 1) });
    await save('notes', note);
    if (note.id === currentId) refreshOpenNote(true);
    renderNoteList();
    return true;
  };
  const after = Overblik.remove(drawn, cut);
  if (await write(drawn, after)) showInfo(txt('husk_fjernet'), () => write(after, drawn));
}

// Et link åbner noten eller opgaven, resten af kortet åbner briefingen eller loggen. Markerer man tekst, sker der ingenting.
function overviewClick(e) {
  if (e.target.closest('.overview-check')) return;
  const link = e.target.closest('.overview-link');
  if (link) { followTarget(link.dataset.target, link); return; }
  const card = e.target.closest('.overview-card');
  const note = card && getSelection().isCollapsed && (notes.find((n) => n.id === card.dataset.note) || briefing());
  if (note) visitNote(note.id);
}

function buildNoteList(list, compact) {
  list.innerHTML = '';
  const items = liveNotes();
  const secs = liveSections();
  const secIds = new Set(secs.map((s) => s.id));
  const sectionOf = (n) => (secIds.has(n.sectionId) ? n.sectionId : '');
  const pinned = items.filter((n) => n.pinned);
  const groups = [];
  for (const s of secs) groups.push({ key: s.id, section: s, name: s.name, notes: items.filter((n) => !n.pinned && sectionOf(n) === s.id) });
  const rest = items.filter((n) => !n.pinned && !sectionOf(n));
  const showHeaders = groups.length > 0;
  list.classList.toggle('grouped', showHeaders);
  groups.push({ key: '', name: txt(secs.length ? 'uden_sektion' : 'noter'), notes: rest });
  // Sektionens egen side viser også dens fastgjorte noter, øverst.
  const pinnedIn = (key) => pinned.filter((n) => sectionOf(n) === key);
  const group = (n) => (n.pinned ? 'pinned' : 'notes');
  // Notekolonnen kan vise én sektion alene, uden overskrifter.
  const filtered = !compact && view === 'notes' && sectionFilter !== null;
  const shown = filtered && groups.find((g) => g.key === sectionFilter);
  if (filtered && !shown) sectionFilter = null; // sektionen er slettet
  if (!compact) {
    // En rigtig sektion kan omdøbes og slettes i headeren, ligesom en opgaveliste.
    const editable = !!shown?.section;
    $('noteListTitle').textContent = shown ? shown.name : txt('alle_noter');
    $('noteListTitle').hidden = editable;
    $('sectionName').hidden = !editable;
    $('deleteSection').hidden = !editable;
    if (editable && document.activeElement !== $('sectionName')) $('sectionName').value = shown.name;
    $('notesNav').classList.toggle('active', view === 'notes' && !shown);
  }
  delete list.dataset.filter;
  if (shown) {
    list.dataset.filter = shown.key;
    list.classList.remove('grouped');
    for (const n of [...pinnedIn(shown.key), ...shown.notes]) list.append(noteItem(n, group(n), false));
    if (!shown.notes.length && !pinnedIn(shown.key).length) list.insertAdjacentHTML('beforeend', `<li class="list-empty">${txt('ingen_noter_i_sektion')}</li>`);
    $('noteCount').textContent = items.length || '';
    return;
  }
  const foldSet = compact ? collapsedSide : collapsed;
  // Står flere sektioner åbne fra før (eller fra desktop), beholdes kun den første på mobil.
  if (showHeaders && oneSectionOpen(compact)) {
    const open = groups.map((g) => g.key || 'none').filter((k) => !foldSet.has(k));
    if (open.length > 1) { for (const k of open.slice(1)) foldSet.add(k); setFold(open[0], true, false); }
  }
  for (const n of pinned) list.append(noteItem(n, 'pinned', compact));
  for (const g of groups) {
    const folded = foldSet.has(g.key || 'none');
    const active = compact && view === 'notes' && !mobile.matches && sectionFilter === g.key;
    if (showHeaders) list.append(sectionHeader(g.key, g.name, g.notes.length, g.section, folded, active));
    if (showHeaders && folded) continue;
    for (const n of g.notes) list.append(noteItem(n, group(n), compact));
  }
  const add = document.createElement('li');
  add.className = 'add-section';
  add.innerHTML = `<button class="nav-add" data-act="new-section">${txt('ny_sektion_knap')}</button>`;
  list.append(add);
  $('noteCount').textContent = items.length || '';
}

function openNote(id) {
  const changed = id !== currentId;
  if (changed) { leaveNote(); closeLinkMenu(); clearHits(); }
  currentId = id;
  remember();
  const note = notes.find((n) => n.id === id);
  editor.innerHTML = note ? cleanHtml(note.html) : '';
  fixNestedBlocks(); // vises rigtigt; gemmes først, når noten rettes
  linkifyEditor();
  editor.hidden = !note;
  $('noteScroll').hidden = !note;
  if (changed) $('noteScroll').scrollTop = 0;
  renderMentions();
  updateReturn();
  updatePinButton();
  $('toolbar').hidden = !note;
  $('emptyEditor').hidden = !!note;
  renderNoteList();
}

async function createNote() {
  const note = newRecord({ html: '<h1><br></h1>', by: 'user', aiEdit: false }); // første linje er altid Overskrift 1
  // Vises en sektion i notekolonnen, havner den nye note i den.
  if (view === 'notes' && sections.some((s) => s.id === sectionFilter && isLive(s))) note.sectionId = sectionFilter;
  notes.push(note);
  if (view !== 'notes') setView('note');
  openNote(note.id);
  go('detail');
  focusEditorStart();
  await save('notes', note);
}

/* Vejledning til AI fra ⋯-menuen: en almindelig note, der kendes på titlen (se vejledning.js).
 * Ligger den i arkivet eller papirkurven, kan den hentes tilbage; ellers kan den oprettes med en
 * starttekst i sektionen "Om mig". Intet oprettes eller flyttes, før brugeren har sagt ja. */
async function openGuide() {
  closeMenu();
  const how = { titleOf: Md.title, key: Net.key };
  const found = Vejledning.find(notes, how);
  let note = found.note;
  if (found.state === 'many') { ask(txt('vejl_flere', { antal: found.count, titel: Vejledning.titleIn(document.documentElement.lang) }), { alert: true }); return; }
  if (!note) {
    const old = notes.filter((n) => !n.deleted && Vejledning.isTitle(Md.title(n.html), Net.key)).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (old) {
      if (!await ask(txt(old.trashedAt ? 'vejl_i_papirkurv' : 'vejl_i_arkiv'), { okKey: 'gendan' })) return;
      Object.assign(old, { trashedAt: null, archivedAt: null, updatedAt: Date.now() });
      note = old;
    } else {
      if (!await ask(txt('vejl_opret_spoerg'), { okKey: 'vejl_opret' })) return;
      note = newRecord({ html: Md.fileToNote(Vejledning.startText(document.documentElement.lang)).html, by: 'user', aiEdit: false, sectionId: (await aboutSection()).id });
      notes.push(note);
    }
    await save('notes', note);
    renderTrashCount();
  }
  setView('note');
  openNote(note.id);
  go('detail');
}

// Sektionen til det, AI lærer om brugeren. Den oprettes sidst, hvis den ikke findes.
async function aboutSection() {
  const name = txt('vejl_sektion');
  const have = liveSections().find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
  if (have) return have;
  const last = liveSections().at(-1);
  const s = newRecord({ name, order: last ? sectionOrder(last) + 1000 : Date.now() });
  sections.push(s);
  await save('sections', s);
  return s;
}

function focusEditorStart() {
  editor.focus();
  const range = document.createRange();
  range.setStart(editor.firstChild || editor, 0);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/* Chrome tilføjer selv inline-stilarter (fx font-weight: normal) og spans.
 * Kun de tilladte tags gemmes; stilarter fjernes, spans pakkes ud. */
function stripStyles(root) {
  root.querySelectorAll('[style]').forEach((el) => el.removeAttribute('style'));
}

function cleanHtml(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  stripStyles(div);
  // Links gemmes ikke i noten; de findes igen, når noten vises (se linkifyEditor).
  div.querySelectorAll('span, font, a').forEach((el) => el.replaceWith(...el.childNodes));
  // HTML-parseren lukker selv <p> før lister og overskrifter; tomme rester fjernes.
  div.querySelectorAll('p').forEach((p) => { if (!p.textContent && !p.querySelector('br')) p.remove(); });
  return div.innerHTML;
}

/* Webadresser og [[links]] til andre noter vises som links. De laves kun i visningen: noten gemmes
 * som ren tekst. Teksten, markøren står i, røres ikke, før man går videre. */
function textLinks(text) {
  const own = Net.find(text);
  const web = Links.find(text).filter((l) => !own.some((o) => l.start < o.end && o.start < l.end));
  return [...own, ...web].sort((a, b) => a.start - b.start);
}

function makeLink(text, l, net) {
  const a = document.createElement('a');
  if (l.href) {
    a.href = l.href; a.target = '_blank'; a.rel = 'noopener';
    a.title = txt('aabn_link_tip', { url: l.href });
    a.textContent = text.slice(l.start, l.end);
    return a;
  }
  a.href = '#';
  a.className = 'note-link';
  markMissing(a, l, net);
  const mark = (from, to) => {
    const s = document.createElement('span');
    s.className = 'link-mark'; s.textContent = text.slice(from, to);
    return s;
  };
  a.append(mark(l.start, l.from), text.slice(l.from, l.to), mark(l.to, l.end));
  return a;
}

function markMissing(a, l, net) {
  const task = Overblik.taskId(l.target);
  if (task) {
    const found = !!usableTask(task);
    a.classList.toggle('missing', !found);
    a.title = txt(found ? 'aabn_opgave_tip' : 'opgave_mangler');
    return;
  }
  const missing = !net.ids(l.target).length;
  a.classList.toggle('missing', missing);
  a.title = txt(missing ? 'note_mangler_tip' : 'aabn_note_tip', { titel: l.target });
}

// Linket i a, når hele teksten stadig er ét link, ellers null.
function wholeLink(a) {
  const text = a.textContent, found = textLinks(text);
  return found.length === 1 && found[0].end - found[0].start === text.length ? found[0] : null;
}
function unlink(a) {
  a.querySelectorAll('.link-mark').forEach((s) => s.replaceWith(...s.childNodes));
  a.replaceWith(...a.childNodes);
}

// Sletter man fx [[ i et link, bliver det til tekst med det samme, og markøren bliver stående.
function unlinkBroken() {
  const sel = getSelection();
  const node = sel.focusNode, at = sel.focusOffset;
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  // Efter en sletning kan markøren stå lige ved siden af linket i stedet for inde i det.
  const near = [el?.closest('a'), node?.previousSibling, node?.nextSibling, ...(node?.nodeType === 1 ? [node.childNodes[at - 1], node.childNodes[at]] : [])];
  for (const a of new Set(near)) {
    if (a?.nodeName !== 'A' || !editor.contains(a) || wholeLink(a)) continue;
    const caret = caretOffset();
    unlink(a);
    if (node.nodeType === 3 && node.isConnected) sel.collapse(node, at);
    else if (caret !== null) placeCaretAt(caret);
  }
}

function linkifyEditor() {
  const net = network();
  const sel = document.getSelection();
  const busy = document.activeElement === editor && sel.rangeCount ? sel.focusNode : null;
  // Et link, hvis tekst er rettet, får ny adresse eller bliver til tekst igen.
  editor.querySelectorAll('a').forEach((a) => {
    if (a.contains(busy)) return;
    const l = wholeLink(a);
    const own = a.classList.contains('note-link');
    if (l?.href && !own) { a.href = l.href; return; }
    // Fed eller kursiv inde i linket bevares, så længe linket er helt.
    if (l && !l.href && own) { markMissing(a, l, net); return; }
    unlink(a);
  });
  // Tekststykker, der lå hver for sig, samles, så et nyt link kan findes i dem.
  for (const block of editor.children) if (!block.contains(busy)) block.normalize();
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n !== busy && !n.parentElement.closest('a') && textLinks(n.data).length) nodes.push(n);
  }
  for (const n of nodes) {
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const l of textLinks(n.data)) {
      if (l.start > at) frag.append(n.data.slice(at, l.start));
      frag.append(makeLink(n.data, l, net));
      at = l.end;
    }
    if (at < n.data.length) frag.append(n.data.slice(at));
    n.replaceWith(frag);
  }
}

/* ---------- Links til andre noter ----------
 * net.js finder [[links]] i teksten og ved, hvem der linker til hvem. Oversigten ligger kun i
 * hukommelsen; netCache gør, at kun rettede noter læses igen. */
const netCache = new Map();
let fileNames = new Map(); // noternes filnavne på denne computer, når en mappe er valgt
const network = () => Net.build(notes.filter(inUse).map(Ai.withLinks), { titleOf: Md.title, names: fileNames, cache: netCache });

async function readFileNames() {
  try {
    fileNames = new Map((await getAll('files')).filter((f) => f.id).map((f) => [f.id, f.path.slice(f.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')]));
  } catch { /* uden filnavne virker links på titlen */ }
}

const sectionName = (n) => sections.find((s) => s.id === n.sectionId && isLive(s))?.name || '';
const noteInfo = (n) => [sectionName(n), n.archivedAt ? txt('arkiv') : ''].filter(Boolean).join(' · ');

function renderMentions() {
  syncGraph();
  renderAiLinks();
  const found = currentId ? network().mentions(currentId) : [];
  const items = found.map((m) => ({ ...m, note: notes.find((n) => n.id === m.id) }))
    .sort((a, b) => noteOrder(b.note) - noteOrder(a.note));
  $('mentions').hidden = !items.length;
  $('mentionsTitle').textContent = txt.count('naevnt', items.length);
  $('mentionsList').replaceChildren(...items.map((m) => {
    const li = document.createElement('li'), b = document.createElement('button');
    const title = document.createElement('strong'), text = document.createElement('span');
    b.dataset.id = m.id;
    title.textContent = [Md.title(m.note.html) || txt('ny_note'), m.note.archivedAt ? txt('arkiv') : ''].filter(Boolean).join(' · ');
    text.textContent = m.text;
    b.append(title, text); li.append(b);
    return li;
  }));
}

// En ny note, som et link skal pege på. Den lægges i samme sektion som den note, man er i.
async function createLinked(title) {
  const h1 = document.createElement('h1');
  h1.textContent = title;
  const note = newRecord({ html: h1.outerHTML, by: 'user', aiEdit: false });
  const from = notes.find((n) => n.id === currentId);
  if (from && sectionName(from)) note.sectionId = from.sectionId;
  notes.push(note);
  await save('notes', note);
  renderNoteList();
  return note;
}

async function followLink(a) {
  const target = Net.find(a.textContent)[0]?.target;
  if (target) await followTarget(target, a);
}
async function followTarget(target, from) {
  const task = Overblik.taskId(target);
  if (task) { visitTask(task); return; }
  const ids = network().ids(target);
  if (ids.length > 1) { openLinkMenu({ mode: 'follow', ids, rect: from.getBoundingClientRect() }); return; }
  if (ids.length) { visitNote(ids[0]); return; }
  await createMissing(Net.lastPart(target).trim());
}
async function createMissing(title) {
  if (await ask(txt('note_mangler', { titel: title }), { okKey: 'opret' })) visitNote((await createLinked(title)).id);
}

/* Har noten fået en ny titel, spørges der om links til den gamle, når man forlader noten.
 * Uden et ja ændres ingen andre noter. */
let titleBefore = null; // { id, title }: titlen, før man begyndte at skrive
async function leaveNote() {
  const before = titleBefore;
  titleBefore = null;
  const note = before && notes.find((n) => n.id === before.id);
  if (!note || !inUse(note) || !Net.key(before.title)) return;
  const title = Md.title(note.html);
  if (!Net.key(title) || Net.key(title) === Net.key(before.title)) return;
  const net = network();
  if (net.ids(before.title).some((id) => id !== note.id)) return; // en anden note har stadig den titel
  const others = net.linkingTo(before.title).filter((id) => id !== note.id);
  if (!others.length) return;
  const vars = { fra: Net.name(before.title), til: Net.name(title) };
  if (!await ask(txt.count('ret_links', others.length, vars), { okKey: 'ret_links_knap', cancelKey: 'nej', focusCancel: true })) return;
  await flushSave();
  for (const n of notes.filter(inUse)) {
    const html = Net.rename(n.html, before.title, title);
    const aiLinks = n.aiLinks && Ai.renameLinks(n.aiLinks, before.title, title);
    if (html === n.html && aiLinks === n.aiLinks) continue;
    // order: noten beholder sin plads på listen, for brugeren har ikke selv skrevet i den.
    Object.assign(n, { html, ...(n.aiLinks && { aiLinks }), order: noteOrder(n), updatedAt: Math.max(Date.now(), n.updatedAt + 1) });
    await save('notes', n);
  }
  refreshOpenNote(true);
  renderMentions();
  renderNoteList();
}

/* ---------- Listen med noter at linke til ----------
 * mode 'type': man har skrevet [[ og skriver videre i noten. 'select': tekst er markeret, og der
 * søges i feltet på listen. 'follow': flere noter har den titel, et link peger på. */
let linkMenu = null;
let linkDismissed = null; // stedet, hvor listen er lukket med Esc

// Det halve link, markøren står i: fra [[ til markøren og et eventuelt ]] efter den.
function typedLink() {
  const sel = getSelection();
  const node = sel.focusNode;
  if (document.activeElement !== editor || !sel.isCollapsed || node?.nodeType !== 3 || !editor.contains(node)) return null;
  const m = /(^|[^!])\[\[([^\[\]|#^\n]{0,100})$/.exec(node.data.slice(0, sel.focusOffset));
  if (!m) return null;
  const rest = /^[^\[\]|\n]*(\|[^\[\]\n]*)?\]\]/.exec(node.data.slice(sel.focusOffset));
  return { node, start: m.index + m[1].length, end: sel.focusOffset + (rest ? rest[0].length : 0), query: m[2], alias: rest?.[1] || '' };
}

function onTyped() {
  const t = typedLink();
  if (!t) { linkDismissed = null; if (linkMenu?.mode === 'type') closeLinkMenu(); return; }
  if (linkDismissed?.node === t.node && linkDismissed.start === t.start) return;
  const range = document.createRange();
  range.setStart(t.node, t.start); range.setEnd(t.node, t.start + 2);
  openLinkMenu({ mode: 'type', query: t.query, rect: range.getBoundingClientRect() });
}

function linkChoices({ mode, ids, query = '' }) {
  const item = (n) => ({ id: n.id, title: Md.title(n.html), info: noteInfo(n) });
  if (mode === 'follow') return ids.map((id) => item(notes.find((n) => n.id === id))).map((i) => ({ ...i, info: [i.info, formatDate(notes.find((n) => n.id === i.id).updatedAt)].filter(Boolean).join(' · ') }));
  const words = Net.key(query).split(' ').filter(Boolean);
  const starts = (i) => (words.length && Net.key(i.title).startsWith(words[0]) ? 0 : 1);
  const found = notes.filter((n) => isLive(n) && n.id !== currentId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((n) => ({ n, key: Net.key(netCache.get(n.id)?.title ?? Md.title(n.html)) }))
    .filter(({ key }) => key && words.every((w) => key.includes(w)))
    .map(({ n }) => item(n))
    .sort((a, b) => starts(a) - starts(b));
  const exact = found.some((i) => Net.key(i.title) === Net.key(query));
  const title = query.trim();
  return [...found.slice(0, 6), ...(words.length && !exact ? [{ create: title, title: txt('link_opret', { titel: title }), info: '' }] : [])];
}

function openLinkMenu(menu) {
  const items = linkChoices(menu);
  if (!items.length && menu.mode !== 'select') { closeLinkMenu(); return; }
  linkMenu = { ...menu, items, at: 0 };
  $('linkQuery').hidden = menu.mode !== 'select';
  $('linkItems').replaceChildren(...items.map((i, at) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'nav-item'; b.dataset.at = at; b.tabIndex = -1;
    b.setAttribute('role', 'option');
    const name = document.createElement('span'), info = document.createElement('small');
    name.className = 'nav-name'; name.textContent = i.title; info.textContent = i.info;
    b.append(name, info);
    return b;
  }));
  $('linkMenu').hidden = false;
  markChoice(0);
  placeLinkMenu(menu.rect);
}

function markChoice(at) {
  const all = [...$('linkItems').children];
  if (!all.length) return;
  linkMenu.at = (at + all.length) % all.length;
  all.forEach((b, i) => b.setAttribute('aria-selected', String(i === linkMenu.at)));
  all[linkMenu.at].scrollIntoView({ block: 'nearest' });
}

// Under linket, hvis der er plads over tastaturet og formateringslinjen, og ellers over det.
function placeLinkMenu(r) {
  const menu = $('linkMenu'), m = menu.getBoundingClientRect();
  const bar = mobile.matches ? $('formatBar').getBoundingClientRect() : null;
  const bottom = (bar?.height ? bar.top : (window.visualViewport?.height ?? innerHeight)) - 4;
  const top = r.bottom + 4 + m.height > bottom ? Math.max(8, r.top - 4 - m.height) : r.bottom + 4;
  Object.assign(menu.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - m.width - 8))}px`, top: `${top}px` });
}

function closeLinkMenu() {
  linkMenu = null;
  window.CSS?.highlights?.delete('link-text');
  $('linkMenu').hidden = true;
}

async function chooseLink(at = linkMenu?.at) {
  const { mode, items, range } = linkMenu || {};
  const item = items?.[at];
  if (!item) return;
  if (mode === 'follow') { closeLinkMenu(); visitNote(item.id); return; }
  const title = item.create ?? item.title;
  const name = Net.name(title);
  let place = range, text = `[[${name}]]`;
  if (mode === 'type') {
    const t = typedLink();
    if (!t) { closeLinkMenu(); return; }
    place = { start: [t.node, t.start], end: [t.node, t.end] };
    text = `[[${name}${t.alias}]]`;
  } else {
    // Den markerede tekst bliver stående. Er den titlen, er der ikke brug for en anden tekst.
    const [, before, label, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(range.text);
    const same = Net.key(label) === Net.key(title) && Net.name(label) === label;
    text = `${before}[[${same ? label : `${name}|${label}`}]]${after}`;
    editor.focus({ preventScroll: true });
    place = { start: pointAt(range.start, true), end: pointAt(range.end, false) };
  }
  closeLinkMenu();
  if (item.create) await createLinked(item.create);
  getSelection().setBaseAndExtent(...place.start, ...place.end);
  // Linket sættes ind færdigt og i ét skridt, så ⌘Z fjerner det igen.
  const holder = document.createElement('div');
  const l = Net.find(text)[0];
  holder.append(text.slice(0, l.start), makeLink(text, l, network()), text.slice(l.end));
  document.execCommand('insertHTML', false, holder.innerHTML);
  plainSpaces();
  scheduleSave();
  closeLinkMenu();
}

// Chrome laver mellemrummet ved siden af det indsatte link om til et hårdt mellemrum.
function plainSpaces() {
  const node = getSelection().focusNode;
  const a = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('a.note-link') || (node?.previousSibling?.matches?.('a.note-link') ? node.previousSibling : null);
  const [before, after] = [a?.previousSibling, a?.nextSibling];
  if (before?.nodeType === 3 && /\S\u00a0$/.test(before.data)) before.replaceData(before.length - 1, 1, ' ');
  if (after?.nodeType === 3 && /^\u00a0\S/.test(after.data)) after.replaceData(0, 1, ' ');
}

const lineOf = (n) => (n.nodeType === 1 ? n : n.parentElement).closest('p, h1, h2, h3, h4, li, td, div');

// Links til noter, som markeringen rører, eller som markøren står i eller lige efter.
function selectedLinks() {
  const sel = getSelection();
  if (document.activeElement !== editor || !sel.rangeCount) return [];
  const range = sel.getRangeAt(0);
  const links = (range.collapsed ? lineOf(range.startContainer) : editor).querySelectorAll('a.note-link');
  if (!links.length) return [];
  const from = textOffset(range.startContainer, range.startOffset), to = from + range.toString().length;
  return [...links].filter((a) => {
    const start = textOffset(a, 0), end = start + a.textContent.length;
    return range.collapsed ? start < from && from <= end : start < to && from < end;
  });
}

// Parenteserne fjernes, og linkets tekst bliver stående. Sidste link først, så pladserne passer.
function removeLinks(links) {
  closeLinkMenu();
  for (const a of links.reverse()) {
    const l = wholeLink(a), start = textOffset(a, 0);
    if (!l) continue;
    const range = document.createRange();
    range.setStart(...pointAt(start + l.from, true)); range.setEnd(...pointAt(start + l.to, false));
    const holder = document.createElement('div');
    holder.append(range.cloneContents());
    // Fed og kursiv uden om linket skrives med, for browseren fjerner et tag, der bliver tomt.
    for (let el = a.parentElement; /^[BIU]$/.test(el.tagName); el = el.parentElement) {
      if (el.textContent !== a.textContent) break;
      const wrap = document.createElement(el.tagName);
      wrap.append(...holder.childNodes);
      holder.append(wrap);
    }
    // Ét skridt, så ⌘Z giver hele linket tilbage.
    range.selectNode(a);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.execCommand('insertHTML', false, holder.innerHTML);
  }
  updateToolbar();
}

// Linkknappen: fjerner det link, man står i. Ellers bliver markeret tekst til linkets tekst, og
// uden markering skrives [[, og listen åbner.
function insertLink() {
  const marked = selectedLinks();
  if (marked.length) { removeLinks(marked); return; }
  if (document.activeElement !== editor || !getSelection().rangeCount) { editor.focus(); getSelection().selectAllChildren(editor); getSelection().collapseToEnd(); }
  const range = getSelection().getRangeAt(0);
  if ([range.startContainer, range.endContainer].some((n) => (n.parentElement || n).closest('a'))) return;
  const text = range.toString();
  if (text.trim() && !/[\[\]|\n]/.test(text) && lineOf(range.startContainer) === lineOf(range.endContainer)) {
    const start = textOffset(range.startContainer, range.startOffset);
    const query = text.trim();
    openLinkMenu({ mode: 'select', query, rect: range.getBoundingClientRect(), range: { start, end: start + text.length, text } });
    // Mens feltet har fokus, viser browseren ikke selv, hvad der er markeret i noten.
    if (window.CSS?.highlights) CSS.highlights.set('link-text', new Highlight(range.cloneRange()));
    $('linkQuery').value = query;
    $('linkQuery').focus({ preventScroll: true });
    $('linkQuery').select();
    return;
  }
  getSelection().collapseToEnd();
  document.execCommand('insertText', false, '[[');
}

// Taster, mens listen er åben. Giver true, når tasten er brugt.
function onLinkKey(e) {
  if (!linkMenu || e.isComposing) return false;
  if (e.key === 'ArrowDown') markChoice(linkMenu.at + 1);
  else if (e.key === 'ArrowUp') markChoice(linkMenu.at - 1);
  else if (e.key === 'Enter' || e.key === 'Tab') chooseLink();
  else if (e.key === 'Escape') {
    const { mode, range } = linkMenu;
    linkDismissed = mode === 'type' ? typedLink() : null;
    closeLinkMenu();
    if (mode === 'select') { editor.focus({ preventScroll: true }); getSelection().setBaseAndExtent(...pointAt(range.start, true), ...pointAt(range.end, false)); }
  } else return false;
  e.preventDefault();
  return true;
}

let saveTimer = null;
let pendingNote = null;
function scheduleSave() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  if (titleBefore?.id !== note.id) titleBefore = { id: note.id, title: Md.title(note.html) };
  stripStyles(editor); // ændrer ikke markøren
  fixNestedLists();
  fixNestedBlocks();
  note.html = cleanHtml(editor.innerHTML);
  note.updatedAt = Date.now();
  note.order = note.updatedAt; // en rettet note hopper op øverst
  clearTimeout(saveTimer);
  pendingNote = note;
  saveTimer = setTimeout(() => { flushSave(); renderNoteList(); linkifyEditor(); renderMentions(); }, 300);
}

// Gemmer en ventende note med det samme (fx før en automatisk opdatering).
function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const note = pendingNote;
  pendingNote = null;
  return note ? save('notes', note) : Promise.resolve();
}

function updatePinButton() {
  const note = notes.find((n) => n.id === currentId);
  updateArchiveButton(note);
  updateAiButton(note);
  const b = $('pinNote');
  b.classList.toggle('on', !!note?.pinned);
  b.innerHTML = HEART(!!note?.pinned);
  b.title = txt(note?.pinned ? 'frigoer_tip' : 'fastgoer_tip');
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-pressed', String(!!note?.pinned));
}

async function togglePin() {
  const note = notes.find((n) => n.id === currentId);
  if (note) await setPinned(note.id, !note.pinned);
}

// Fastgør eller løsn. Sektionen ændres aldrig, så noten står i sin sektion igen, når den løsnes.
async function setPinned(id, on) {
  const note = notes.find((n) => n.id === id);
  if (!note || !!note.pinned === on) return;
  Object.assign(note, { pinned: on, updatedAt: Date.now() });
  await save('notes', note);
  updatePinButton();
  renderNoteList();
}

/* ---------- Arkiv ----------
 * Arkiverede noter får archivedAt: de forsvinder fra listerne, men slettes aldrig af sig selv.
 * Åbnes en arkiveret note fra arkivet, bliver knappen til "Hent tilbage". */
const archivedNotes = () => notes.filter((n) => n.archivedAt && !n.trashedAt && !n.deleted);

// Arkivér er en kasse med en pil ned; Hent tilbage den samme kasse med en pil op.
const ARCHIVE = (up) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/>${up ? '<path d="M12 18v-6"/><path d="m9 15 3-3 3 3"/>' : '<path d="M12 12v6"/><path d="m9 15 3 3 3-3"/>'}</svg>`;

function updateArchiveButton(note) {
  const b = $('archiveNote');
  const back = !!note?.archivedAt;
  b.innerHTML = ARCHIVE(back);
  b.title = txt(back ? 'hent_tilbage_tip' : 'arkiver_tip');
  b.setAttribute('aria-label', txt(back ? 'hent_tilbage' : 'arkiver'));
}

async function setArchived(note, on) {
  Object.assign(note, { archivedAt: on ? Date.now() : null, updatedAt: Date.now() });
  await save('notes', note);
  renderTrashCount();
}

async function archiveNote() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  if (note.archivedAt) { await setArchived(note, false); openNote(note.id); return; }
  await setArchived(note, true);
  const next = liveNotes()[0];
  openNote(next ? next.id : null);
  if (mobile.matches) back();
}

/* ---------- Låsen for AI ----------
 * En note er låst for AI, medmindre aiEdit er true (se ai.js). Kun brugeren kan åbne den, og kun
 * her. Broen og mappen afviser ændringer i en låst note. */
// Teksten "AI", med en streg over, når noten er låst.
const AI_ICON = (locked) => `<svg viewBox="0 0 28 24" width="28" height="24" aria-hidden="true"><text x="14" y="18" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor">AI</text>${locked ? '<path class="gap" d="M3 21 25 3" stroke-width="3.2"/><path d="M3 21 25 3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' : ''}</svg>`;

function updateAiButton(note) {
  const b = $('aiNote');
  const open = !!note && Ai.mayEdit(note);
  b.innerHTML = AI_ICON(!open);
  b.classList.toggle('open', open);
  b.title = txt(open ? 'ai_aaben_tip' : 'ai_laast_tip');
  b.setAttribute('aria-label', txt('ai_maa_rette'));
  b.setAttribute('aria-pressed', String(open));
}

async function toggleAi() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  await flushSave();
  Object.assign(note, { aiEdit: !Ai.mayEdit(note), order: noteOrder(note), updatedAt: Math.max(Date.now(), note.updatedAt + 1) });
  await save('notes', note);
  updateAiButton(note);
  renderNoteList();
  showInfo(txt(note.aiEdit ? 'ai_nu_aaben' : 'ai_nu_laast'));
}

// AI's links under noten. Hvert har et kryds, så brugeren kan fjerne det.
function renderAiLinks() {
  const lines = Ai.linkLines(notes.find((n) => n.id === currentId)?.aiLinks);
  $('aiLinks').hidden = !lines.length;
  $('aiLinksList').replaceChildren(...lines.map((line) => {
    const link = Net.find(line)[0];
    const li = document.createElement('li'), go = document.createElement('button');
    const title = document.createElement('strong'), why = document.createElement('span');
    go.type = 'button'; go.dataset.target = link?.target ?? '';
    title.textContent = link ? line.slice(link.from, link.to) : line;
    why.textContent = link ? line.slice(link.end).replace(/^\s*:\s*/, '') : '';
    go.append(title, why);
    const x = iconButton('remove', CROSS, txt('ai_fjern_link', { titel: title.textContent }), txt('ai_fjern_link', { titel: title.textContent }));
    x.dataset.line = line;
    li.append(go, x);
    return li;
  }));
}
const CROSS = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

async function aiLinksClick(e) {
  const b = e.target.closest('button');
  const note = notes.find((n) => n.id === currentId);
  if (!b || !note) return;
  if (b.dataset.line === undefined) { if (b.dataset.target) followTarget(b.dataset.target, b); return; }
  await flushSave();
  const aiLinks = Ai.linkLines(note.aiLinks).filter((l) => l !== b.dataset.line).join('\n');
  Object.assign(note, { aiLinks, order: noteOrder(note), updatedAt: Math.max(Date.now(), note.updatedAt + 1) });
  await save('notes', note);
  renderMentions();
}

/* Noterne fra før låsen har ikke feltet aiEdit og er derfor låst. Første gang vælger brugeren de
 * sektioner, AI vedligeholder. Kun noterne i dem ændres; resten røres ikke. Til der er valgt, virker
 * mappen på computeren som før (aiChosen). */
const AI_RELEASE = Date.UTC(2026, 11, 28);
const undecided = () => notes.filter((n) => !n.deleted && n.aiEdit === undefined);
const aiChosen = () => localStorage.getItem('aiChosen') === '1';
let aiAskTimer = null;
let aiLater = false; // "Senere": der spørges igen ved næste start

function askAiSoon() {
  clearTimeout(aiAskTimer);
  if (!aiChosen() && !aiLater) aiAskTimer = setTimeout(askAi, 2500); // når noterne fra skyen er kommet
}
function askAi() {
  if (aiChosen() || aiLater || $('aiDialog').open) return;
  if (!undecided().some(inUse)) return;
  // Er der valgt på en anden enhed, er gamle noter blevet AI's. Computeren med mappen spørger
  // alligevel: dér betyder valget noget, og en ny fil kan ligne en gammel note.
  if (!window.NineMappe?.status().folderName && notes.some((n) => n.by === 'ai' && n.createdAt < AI_RELEASE)) return;
  if (document.querySelector('dialog[open]') || document.visibilityState !== 'visible') { askAiSoon(); return; }
  renderAiChoice();
  $('aiDialog').returnValue = '';
  $('aiDialog').showModal();
}
// Vejledningen er brugerens regler for AI, så den åbnes ikke sammen med sin sektion.
const aiCandidates = () => {
  const ids = new Set(liveSections().map((s) => s.id));
  return undecided().filter((n) => !Vejledning.isTitle(Md.title(n.html), Net.key)).map((n) => ({ n, key: ids.has(n.sectionId) ? n.sectionId : '' }));
};
function renderAiChoice() {
  const all = aiCandidates().filter(({ n }) => inUse(n));
  const rows = [...liveSections().map((s) => ({ key: s.id, name: s.name })), { key: '', name: txt('uden_sektion') }]
    .map((r) => ({ ...r, count: all.filter((x) => x.key === r.key).length })).filter((r) => r.count);
  $('aiSections').replaceChildren(...rows.map((r) => {
    const label = document.createElement('label'), box = document.createElement('input');
    const name = document.createElement('span'), count = document.createElement('span');
    label.className = 'ai-section';
    box.type = 'checkbox'; box.value = r.key;
    name.textContent = r.name; count.className = 'count'; count.textContent = txt.count('ai_antal', r.count);
    label.append(box, name, count);
    return label;
  }));
}
async function saveAiChoice() {
  if ($('aiDialog').returnValue !== 'ok') { aiLater = true; return; }
  const picked = new Set([...$('aiSections').querySelectorAll('input:checked')].map((b) => b.value));
  await flushSave();
  for (const { n, key } of aiCandidates()) {
    if (!picked.has(key)) continue;
    Object.assign(n, { by: 'ai', aiEdit: true, order: noteOrder(n), updatedAt: Math.max(Date.now(), n.updatedAt + 1) });
    await save('notes', n);
  }
  localStorage.setItem('aiChosen', '1');
  updatePinButton();
  renderNoteList();
  window.NineMappe?.changed();
}

/* Lyst og mørkt tema. Uden et valg følger appen enhedens indstilling. Vælger man det samme
 * tema som enheden, glemmes valget, så appen igen følger enheden. */
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const deviceTheme = () => (darkQuery.matches ? 'dark' : 'light');
const currentTheme = () => localStorage.getItem('theme') || deviceTheme();

function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  if (graph && (sideShown || $('graphDialog').open)) renderGraph();
  $('themeColor').content = theme === 'dark' ? '#1a1715' : '#ffffff';
  const dark = theme === 'dark';
  $('themeNav').textContent = txt(dark ? 'lyst_tema' : 'moerkt_tema');
}

function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  if (next === deviceTheme()) localStorage.removeItem('theme');
  else localStorage.setItem('theme', next);
  applyTheme();
  closeMenu();
}

/* ⋯-menuen øverst i sidepanelet: tema, arkiv, papirkurv, fortrolighed og synkronisering. */
function closeMenu() {
  $('moreMenu').hidden = true;
  $('moreBtn').setAttribute('aria-expanded', 'false');
}

function toggleMenu() {
  const open = $('moreMenu').hidden;
  // Mappe på computeren: kun på computer i en browser, der kan vælge en mappe.
  $('folderNav').hidden = !window.NineMappe?.supported;
  $('moreMenu').hidden = !open;
  $('moreBtn').setAttribute('aria-expanded', String(open));
}

async function deleteNote() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  await moveToTrash('notes', note);
  const next = liveNotes()[0];
  openNote(next ? next.id : null);
  if (mobile.matches) back();
}

/* ---------- Editor-formatering ---------- */
document.execCommand('defaultParagraphSeparator', false, 'p');

function currentBlock() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  let el = sel.anchorNode;
  if (el && el.nodeType === 3) el = el.parentNode;
  while (el && el !== editor) {
    if (/^(P|H1|H2|H3|H4|LI|DIV)$/.test(el.tagName)) return el;
    el = el.parentNode;
  }
  return null;
}

function updateToolbar() {
  if (!editor.contains(getSelection().anchorNode)) return;
  const block = currentBlock();
  const tag = block ? block.tagName.toLowerCase() : 'p';
  $('blockStyle').value = /^h[1-4]$/.test(tag) ? tag : 'p';
  document.querySelectorAll('[data-cmd]').forEach((b) =>
    b.classList.toggle('on', document.queryCommandState(b.dataset.cmd)));
  const inTable = !!currentCell();
  if ($('tableTools').hidden === inTable) { $('tableTools').hidden = !inTable; fitFormatBar(); }
  const inLink = selectedLinks().length > 0;
  const b = $('insertLink');
  b.classList.toggle('on', inLink);
  b.title = txt(inLink ? 'link_fjern' : 'link_tip');
  b.setAttribute('aria-label', txt(inLink ? 'link_fjern' : 'link_knap'));
}

// Computer: linjen over noten er altid én linje. De sidste knapper, der ikke er plads til,
// flytter ned i menuen bag "…". Det er de samme knapper, så de virker ens begge steder.
function fitFormatBar() {
  const bar = $('formatBar'), menu = $('formatMenu'), more = $('formatMore');
  const before = menu.childElementCount;
  bar.append(...menu.children);
  more.hidden = true;
  if (!mobile.matches && $('toolbar').offsetWidth) {
    const full = () => {
      const last = [...bar.children].findLast((el) => !el.hidden);
      return !!last && last.getBoundingClientRect().right > bar.getBoundingClientRect().right + 0.5;
    };
    while (bar.childElementCount && full()) {
      more.hidden = false;
      menu.prepend(bar.lastElementChild);
    }
  }
  if (menu.childElementCount !== before) showFormatMenu(false);
}

function showFormatMenu(on) {
  $('formatMenu').hidden = !on;
  $('formatMore').setAttribute('aria-expanded', String(on));
}

function setBlock(tag) {
  editor.focus();
  document.execCommand('formatBlock', false, `<${tag}>`);
  scheduleSave();
  updateToolbar();
}

/* ---------- Indsæt fra andre programmer ----------
 * Formateringen oversættes til det, 9Notes kan: overskrifter, fed, kursiv, understreget,
 * lister og tabeller. Alt andet (farver, skrifttyper, billeder, links) bliver til ren tekst. */
const BLOCK_TAGS = /^(P|DIV|H[1-6]|UL|OL|LI|TABLE|THEAD|TBODY|TFOOT|TR|TD|TH|BLOCKQUOTE|PRE|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|FIGURE|DL|DT|DD|HR)$/;
const DROP_TAGS = /^(SCRIPT|STYLE|META|LINK|TITLE|HEAD|IMG|SVG|PICTURE|VIDEO|AUDIO|CANVAS|IFRAME|OBJECT|BUTTON|INPUT|SELECT|TEXTAREA|TEMPLATE|NOSCRIPT)$/;
const hasBlock = (el) => [...el.children].some((c) => BLOCK_TAGS.test(c.tagName) || hasBlock(c));

function pasteHtml(html, text) {
  if (!html) return textToHtml(text);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  markSizeHeadings(doc.body);
  const out = document.createElement('div');
  for (const n of [...doc.body.childNodes]) out.append(...convertNode(n));
  buildWordLists(out);
  // Løs tekst mellem afsnit og lister samles i afsnit; løse punkter i en liste.
  if ([...out.children].some((c) => BLOCK_TAGS.test(c.tagName))) {
    let run = null;
    for (const n of [...out.childNodes]) {
      const isBlock = n.nodeType === 1 && BLOCK_TAGS.test(n.tagName) && n.tagName !== 'LI';
      if (isBlock) { run = null; continue; }
      if (n.nodeType === 1 && n.tagName === 'LI') {
        if (run?.tagName !== 'UL') { run = document.createElement('ul'); n.before(run); }
      } else if (n.nodeType === 1 && n.tagName === 'BR') { run = null; n.remove(); continue; }
      else if (run?.tagName !== 'P') {
        if (n.nodeType === 3 && !n.data.trim()) { n.remove(); continue; }
        run = document.createElement('p'); n.before(run);
      }
      run.append(n);
    }
  }
  // Tomme afsnit og overskrifter fjernes; en liste skal have punkter.
  out.querySelectorAll('p, h1, h2, h3, h4').forEach((el) => { if (!el.textContent.trim() && !el.querySelector('br')) el.remove(); });
  out.querySelectorAll('ul, ol, table').forEach((el) => { if (!el.textContent.trim()) el.remove(); });
  dashLinesToList(out);
  // Overskrifter er fede i forvejen.
  out.querySelectorAll('h1 b, h2 b, h3 b, h4 b').forEach((b) => b.replaceWith(...b.childNodes));
  if (!out.textContent.trim()) return textToHtml(text);
  // Ét enkelt afsnit sættes ind i den linje, markøren står i.
  if (out.children.length === 1 && out.firstElementChild.tagName === 'P' && !out.firstElementChild.nextSibling && !out.firstChild.previousSibling) {
    return out.firstElementChild.innerHTML;
  }
  return out.innerHTML;
}

/* Afsnit, der starter med en bindestreg eller et punkttegn ("- Meditere"), bliver til
 * punkter i en liste. Det er sådan, mange skriver lister i Pages og andre programmer. */
const DASH = /^\s*[-–—*•‣◦▪]\s+/;
function dashLinesToList(root) {
  let ul = null;
  for (const el of [...root.children]) {
    if (el.tagName !== 'P' || !DASH.test(el.textContent)) { ul = null; continue; }
    // Tabulatorer og mellemrum før stregen (fx Pages' indrykning) fjernes også.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const blanks = [];
    let first = walker.nextNode();
    while (first && !first.data.trim()) { blanks.push(first); first = walker.nextNode(); }
    if (!first || !DASH.test(first.data)) { ul = null; continue; }
    blanks.forEach((t) => t.remove());
    first.data = first.data.replace(DASH, '');
    if (!ul) { ul = document.createElement('ul'); el.before(ul); }
    const li = document.createElement('li');
    li.append(...el.childNodes);
    ul.append(li);
    el.remove();
  }
}

/* Pages, Notes og andre Mac-programmer markerer ikke overskrifter som overskrifter, men
 * giver dem en større skrift. Korte afsnit med tydeligt større skrift end brødteksten
 * bliver til Overskrift 1–3 efter størrelse. */
function markSizeHeadings(body) {
  const px = (el) => {
    const v = parseFloat(el.style?.fontSize);
    return !v ? 0 : /pt$/.test(el.style.fontSize) ? (v * 4) / 3 : /px$/.test(el.style.fontSize) ? v : 0;
  };
  // Størrelsen på den første tekst i afsnittet (nærmeste element med en skriftstørrelse).
  const sizeOf = (block) => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.data.trim() ? 1 : 3) });
    for (let el = walker.nextNode()?.parentElement; el && el !== block.parentElement; el = el.parentElement) if (px(el)) return px(el);
    return 0;
  };
  const blocks = [...body.querySelectorAll('p, div')].filter((b) => !hasBlock(b) && b.textContent.trim() && !b.closest('li, td, th'))
    .map((b) => ({ b, size: Math.round(sizeOf(b) * 2) / 2, len: b.textContent.trim().length }));
  const weight = new Map();
  for (const { size, len } of blocks) if (size) weight.set(size, (weight.get(size) || 0) + len);
  if (weight.size < 2) return;
  const bodySize = [...weight].sort((a, b) => b[1] - a[1])[0][0];
  const bigger = [...new Set(blocks.filter((x) => x.size >= bodySize * 1.15).map((x) => x.size))].sort((a, b) => b - a);
  for (const x of blocks) {
    const rank = bigger.indexOf(x.size);
    if (rank >= 0 && x.len <= 150) x.b.dataset.h = `h${Math.min(rank + 1, 3)}`;
  }
}

// Formatering, der ligger i style i stedet for tags (fx fra Google Docs).
function styleWrap(el, nodes) {
  const s = el.style;
  if (!s || !nodes.length) return nodes;
  const wrap = (tag) => { const w = document.createElement(tag); w.append(...nodes); nodes = [w]; };
  const weight = s.fontWeight;
  if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) wrap('b');
  if (s.fontStyle === 'italic') wrap('i');
  if (/underline/.test(s.textDecoration || s.textDecorationLine || '')) wrap('u');
  return nodes;
}

function convertNode(node) {
  if (node.nodeType === 3) return [document.createTextNode(node.data.replace(/[\r\n]+/g, ' '))];
  if (node.nodeType !== 1) return []; // kommentarer, fx Words <![if !supportLists]>
  const el = node;
  const tag = el.tagName.replace(/^.*:/, ''); // o:p, w:… fra Word
  if (DROP_TAGS.test(tag)) return [];
  if (/mso-list:\s*Ignore/i.test(el.getAttribute('style') || '')) return []; // Words egne punkttegn
  const kids = () => [...el.childNodes].flatMap(convertNode);
  const make = (t, nodes = kids()) => { const n = document.createElement(t); n.append(...nodes); return n; };

  if (tag === 'BR') return [document.createElement('br')];
  if (/^H[1-6]$/.test(tag)) return [make(tag > 'H4' ? 'h4' : tag.toLowerCase())];
  if (tag === 'UL' || tag === 'OL') return [make(tag.toLowerCase(), kids().filter((n) => n.nodeType === 1 && /^(LI|UL|OL)$/.test(n.tagName)))];
  if (tag === 'LI') {
    // Afsnit inde i et punkt (Google Docs) pakkes ud.
    const li = make('li');
    li.querySelectorAll(':scope > p').forEach((p) => p.replaceWith(...p.childNodes));
    return [li];
  }
  if (tag === 'TABLE') {
    const rows = kids().flatMap((n) => (n.tagName === 'TBODY' ? [...n.childNodes] : [n])).filter((n) => n.tagName === 'TR');
    if (!rows.length) return [];
    const tbody = make('tbody', rows);
    return [make('table', [tbody])];
  }
  if (/^(THEAD|TBODY|TFOOT)$/.test(tag)) return [make('tbody', kids().filter((n) => n.tagName === 'TR'))];
  if (tag === 'TR') return [make('tr', kids().filter((n) => n.tagName === 'TD'))];
  if (tag === 'TD' || tag === 'TH') {
    const td = make('td', styleWrap(el, kids()));
    if (tag === 'TH' && td.textContent.trim()) { const b = document.createElement('b'); b.append(...td.childNodes); td.append(b); }
    td.querySelectorAll('p').forEach((p) => { p.after(document.createElement('br')); p.replaceWith(...p.childNodes); });
    if (td.lastChild?.nodeName === 'BR') td.lastChild.remove();
    if (!td.firstChild) td.append(document.createElement('br'));
    return [td];
  }
  if (tag === 'P' && /mso-list/i.test(el.getAttribute('style') || '')) {
    // Et punkt fra Word: niveau og type gemmes, og listerne bygges bagefter.
    const li = make('li', styleWrap(el, kids()));
    const marker = el.querySelector('[style*="mso-list:Ignore" i], [style*="mso-list: Ignore" i]')?.textContent.trim() || '';
    li.dataset.level = (/level(\d+)/i.exec(el.getAttribute('style')) || [, 1])[1];
    li.dataset.list = /^[\dA-Za-z]{1,4}[.)]$/.test(marker) ? 'ol' : 'ul';
    return [li];
  }
  if (BLOCK_TAGS.test(tag) || tag === 'BODY') {
    if (tag === 'HR') return [];
    if (hasBlock(el)) return styleWrap(el, kids()); // en beholder: kun indholdet
    if (el.dataset.h) return [make(el.dataset.h)]; // stor skrift fra fx Pages
    return [make('p', styleWrap(el, kids()))];
  }
  // Inline: kun fed, kursiv og understreget beholdes som tags.
  let nodes = kids();
  if (tag === 'B' || tag === 'STRONG') {
    const w = el.style.fontWeight;
    if (!(w === 'normal' || (Number(w) && Number(w) < 600)) && !hasBlock(el)) return [make('b', nodes)];
    return nodes; // Google Docs pakker alt ind i <b style="font-weight:normal">
  }
  if (tag === 'I' || tag === 'EM') return [make('i', nodes)];
  if (tag === 'U' || tag === 'INS') return [make('u', nodes)];
  nodes = styleWrap(el, nodes);
  return nodes;
}

// Words punkter (li med data-level) samles til rigtige, indlejrede lister.
function buildWordLists(root) {
  let stack = [];
  for (const li of [...root.children]) {
    if (li.tagName !== 'LI' || !li.dataset.level) { stack = []; continue; }
    const level = Math.max(1, Math.min(Number(li.dataset.level), 9));
    const type = li.dataset.list;
    delete li.dataset.level; delete li.dataset.list;
    while (stack.length > level) stack.pop();
    if (stack.length === level && stack[level - 1].tagName.toLowerCase() !== type) stack.pop();
    while (stack.length < level) {
      const list = document.createElement(type);
      if (stack.length) {
        const parent = stack.at(-1).lastElementChild || stack.at(-1).appendChild(document.createElement('li'));
        parent.append(list);
      } else li.before(list);
      stack.push(list);
    }
    stack.at(-1).append(li);
  }
}

/* Ren tekst: tomme linjer adskiller afsnit, og almindelige tegn bliver til formatering:
 * "- ", "* " og "• " til punkter, "1. " til en nummereret liste, "# " til overskrifter. */
function textToHtml(text) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  if (lines.length === 1) return esc(lines[0]); // en enkelt linje sættes ind, hvor markøren står
  let html = '';
  let list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.replace(/\t/g, '    ');
    const bullet = /^\s*[-*•‣◦▪]\s+(.*)$/.exec(line);
    const num = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line);
    const head = /^(#{1,4})\s+(.*)$/.exec(line);
    if (bullet || num) {
      const type = bullet ? 'ul' : 'ol';
      if (list !== type) { close(); html += `<${type}>`; list = type; }
      html += `<li>${esc((bullet || num)[1])}</li>`;
      continue;
    }
    close();
    if (!line.trim()) continue;
    html += head ? `<h${head[1].length}>${esc(head[2])}</h${head[1].length}>` : `<p>${esc(line)}</p>`;
  }
  close();
  return html;
}

/* ---------- Indrykning i lister ----------
 * Et underpunkt ligger i en ny liste inde i punktet ovenover (<li>…<ul><li>…</li></ul></li>). */
function inEditor(node) {
  const el = node?.nodeType === 3 ? node.parentNode : node;
  return el && editor.contains(el) ? el : null;
}

// Punkterne i markeringen; underpunkter følger med deres overpunkt.
function selectedItems() {
  const sel = getSelection();
  if (!sel.rangeCount) return [];
  const range = sel.getRangeAt(0);
  const first = inEditor(range.startContainer)?.closest('li');
  if (!first || !editor.contains(first)) return [];
  const hits = [...editor.querySelectorAll('li')].filter((li) =>
    li === first || (range.intersectsNode(li) && range.comparePoint(li, 0) >= 0));
  return hits.filter((li) => !hits.some((o) => o !== li && o.contains(li)));
}

// Flytning af noder nulstiller markeringen; den sættes tilbage bagefter.
function keepSelection(fn) {
  const sel = getSelection();
  const r = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  const pos = r && [r.startContainer, r.startOffset, r.endContainer, r.endOffset];
  fn();
  if (pos) sel.setBaseAndExtent(...pos);
}

function subList(li, tag) {
  let sub = li.lastElementChild;
  if (!sub || !/^(UL|OL)$/.test(sub.tagName)) {
    sub = document.createElement(tag);
    li.append(sub);
  }
  return sub;
}

function indentItems() {
  const items = selectedItems();
  if (!items.length) return false;
  keepSelection(() => items.forEach((li) => {
    const prev = li.previousElementSibling;
    if (prev?.tagName === 'LI') subList(prev, li.parentNode.tagName).append(li);
  }));
  return true;
}

function outdentItems() {
  const items = selectedItems();
  if (!items.length) return false;
  if (items.some((li) => li.parentNode.parentNode.tagName !== 'LI')) {
    // Øverste niveau: punktet bliver til almindelig tekst igen.
    document.execCommand(items[0].parentNode.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList');
    return true;
  }
  keepSelection(() => items.reverse().forEach((li) => {
    const list = li.parentNode;
    const parentLi = list.parentNode;
    const after = [];
    for (let n = li.nextElementSibling; n; n = n.nextElementSibling) after.push(n);
    if (after.length) subList(li, list.tagName).append(...after);
    parentLi.after(li);
    if (!list.children.length) list.remove();
  }));
  return true;
}

function indent(out) {
  editor.focus();
  if (out ? outdentItems() : indentItems()) { scheduleSave(); updateToolbar(); }
}

/* ---------- Tabeller ---------- */
const emptyCell = () => '<td><br></td>';

function currentCell() {
  const sel = getSelection();
  return sel.rangeCount ? inEditor(sel.anchorNode)?.closest('td') || null : null;
}

function placeCaret(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function insertTable() {
  editor.focus();
  if (!editor.contains(getSelection().anchorNode)) placeCaret(editor);
  const before = new Set(editor.querySelectorAll('table'));
  const row = `<tr>${emptyCell().repeat(3)}</tr>`;
  document.execCommand('insertHTML', false, `<table><tbody>${row.repeat(3)}</tbody></table><p><br></p>`);
  const table = [...editor.querySelectorAll('table')].find((t) => !before.has(t));
  if (table) placeCaret(table.querySelector('td'));
  scheduleSave();
  updateToolbar();
}

function tableAction(act) {
  const td = currentCell();
  if (!td) return;
  const tr = td.parentNode;
  const table = td.closest('table');
  const col = td.cellIndex;
  let target = td;
  if (act === 'row') {
    const row = document.createElement('tr');
    row.innerHTML = emptyCell().repeat(tr.cells.length);
    tr.after(row);
    target = row.cells[col];
  } else if (act === 'col') {
    [...table.rows].forEach((r) => r.cells[col].insertAdjacentHTML('afterend', emptyCell()));
    target = tr.cells[col + 1];
  } else if (act === 'delrow') {
    const next = tr.nextElementSibling || tr.previousElementSibling;
    tr.remove();
    target = next ? next.cells[Math.min(col, next.cells.length - 1)] : null;
  } else if (act === 'delcol') {
    [...table.rows].forEach((r) => r.cells[col]?.remove());
    target = tr.cells[Math.min(col, tr.cells.length - 1)] || null;
  }
  if (act === 'deltable' || !table.querySelector('td')) {
    const after = table.nextElementSibling;
    table.remove();
    target = after;
  }
  editor.focus();
  if (target) placeCaret(target);
  scheduleSave();
  updateToolbar();
}

// Tab går til næste celle; i sidste celle kommer der en ny række.
function moveCell(td, back) {
  const cells = [...td.closest('table').querySelectorAll('td')];
  const i = cells.indexOf(td) + (back ? -1 : 1);
  if (i < 0) return;
  if (i >= cells.length) {
    placeCaret(td.parentNode.cells[0]);
    tableAction('row');
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(cells[i]);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// Chrome lægger nogle gange en liste direkte i en liste; den flyttes ind i punktet ovenover.
/* Sættes flere afsnit ind på en overskriftslinje, lægger Chrome dem inde i overskriften
 * (<h1><p>…</p></h1>): teksten bliver stor og fed, mens stilen viser "Normal".
 * Afsnittene løftes ud, og tom tekst omkring dem forsvinder. */
const INNER_BLOCK = /^(P|H[1-4]|UL|OL|TABLE|DIV)$/;
function fixNestedBlocks() {
  for (const el of [...editor.querySelectorAll('h1, h2, h3, h4, p')].reverse()) {
    if (![...el.children].some((c) => INNER_BLOCK.test(c.tagName))) continue;
    const parts = [];
    const runs = new Set();
    let run = null;
    for (const n of [...el.childNodes]) {
      if (n.nodeType === 1 && INNER_BLOCK.test(n.tagName)) { run = null; parts.push(n); continue; }
      if (!run) { run = document.createElement(el.tagName.toLowerCase()); parts.push(run); runs.add(run); }
      run.append(n);
    }
    el.replaceWith(...parts.filter((x) => !runs.has(x) || x.textContent.trim()));
  }
}

/* Chrome sætter ofte markøren forkert efter at have indsat flere afsnit (fx ved starten
 * af den sidste overskrift). Et usynligt mærke viser, hvor det indsatte slutter. */
function withEndMark(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  let el = tpl.content;
  while (el.lastElementChild && el.lastElementChild.tagName !== 'BR' && el.lastElementChild.tagName !== 'TABLE') el = el.lastElementChild;
  const mark = document.createElement('span'); mark.dataset.pasteEnd = ''; mark.textContent = '\u200b';
  el.append(mark);
  return tpl.innerHTML;
}

function caretToEndMark() {
  const mark = editor.querySelector('[data-paste-end]');
  if (!mark) return;
  const r = document.createRange();
  r.setStartBefore(mark); r.collapse(true);
  const parent = mark.parentNode;
  mark.remove();
  parent.normalize();
  getSelection().removeAllRanges(); getSelection().addRange(r);
}

function fixNestedLists() {
  const stray = [...editor.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol')];
  if (!stray.length) return;
  keepSelection(() => stray.forEach((list) => {
    const prev = list.previousElementSibling;
    if (prev?.tagName === 'LI') prev.append(list);
    else {
      const li = document.createElement('li');
      list.before(li);
      li.append(list);
    }
  }));
}

function onEditorKeydown(e) {
  if (onLinkKey(e)) return;
  // Enter i et tomt underpunkt rykker det et niveau ud, som i andre noteapps.
  if (e.key === 'Enter' && !e.shiftKey) {
    const li = selectedItems()[0];
    if (li && !li.textContent.trim() && !li.querySelector('ul, ol') && li.parentNode.parentNode.tagName === 'LI') {
      e.preventDefault();
      indent(true);
    }
    return;
  }
  if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault(); // Tab bliver i noten i stedet for at flytte fokus
  const td = currentCell();
  if (td) moveCell(td, e.shiftKey);
  else indent(e.shiftKey);
}

function onNoteListClick(e, alone) {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const header = e.target.closest('.section-header');
  // Hjertet løsner noten uden at åbne den.
  if (act === 'unpin') { setPinned(e.target.closest('li[data-id]')?.dataset.id, false); return; }
  if (act === 'new-section') createSection();
  else if (header) {
    const key = header.dataset.key;
    // Pilen folder kun ud/sammen. Navnet i menuen viser sektionens noter for sig.
    if (alone && !e.target.closest('.chev')) showSection(key);
    else toggleSection(key || 'none', alone);
  }
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  if (alone) setView('note');
  openNote(li.dataset.id);
  go('detail');
}

/* ---------- Søgning ----------
 * Et vindue med ét felt, der finder noter og opgaver, mens man skriver (se soeg.js). Søgeordene
 * bliver på enheden og glemmes, når vinduet lukker. */
const MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
const SEARCH_LIMIT = 20; // pr. gruppe, til man trykker "Vis alle"
const searchCache = new Map();
let searchAll = {};

function openSearch() {
  const dlg = $('searchDialog');
  if (!dlg.open) {
    closeLinkMenu();
    closeMenu();
    searchAll = {};
    $('searchInput').value = '';
    dlg.showModal();
    renderSearch();
  }
  $('searchInput').focus();
  $('searchInput').select();
}

function markedText(tag, { text, marks }) {
  const el = document.createElement(tag);
  let at = 0;
  for (const [a, b] of marks) {
    const m = document.createElement('mark');
    m.textContent = text.slice(a, b);
    el.append(text.slice(at, a), m);
    at = b;
  }
  el.append(text.slice(at));
  return el;
}

function searchRow(kind, r, info, done) {
  const row = document.createElement('div');
  row.className = 'search-row' + (done ? ' done' : '');
  row.id = `hit-${kind}-${r.id}`;
  row.dataset.kind = kind; row.dataset.id = r.id;
  row.setAttribute('role', 'option');
  const top = document.createElement('div'), small = document.createElement('small');
  top.className = 'search-top';
  small.textContent = info;
  const title = r.title.text ? markedText('strong', r.title) : Object.assign(document.createElement('strong'), { textContent: txt('ny_note') });
  if (kind === 'task') {
    const box = document.createElement('span');
    box.className = 'search-box'; box.setAttribute('aria-hidden', 'true');
    top.append(box);
  }
  top.append(title, small);
  row.append(top);
  if (r.snippet) row.append(markedText('p', r.snippet));
  return row;
}

function renderSearch() {
  const liveList = new Map(liveLists().map((l) => [l.id, l.name]));
  const secs = new Map(liveSections().map((s) => [s.id, s.name]));
  const byId = (arr) => new Map(arr.map((r) => [r.id, r]));
  const query = $('searchInput').value;
  const found = Soeg.search(query, {
    notes: notes.filter(inUse), tasks: tasks.filter((t) => isLive(t) && liveList.has(t.listId)),
    nameOf: (id) => liveList.get(id) || secs.get(id) || '', cache: searchCache,
  });
  const out = [];
  const group = (kind, heading, list, row) => {
    if (!list.length) return;
    const h = document.createElement('div');
    h.className = 'search-group'; h.textContent = heading; h.setAttribute('role', 'presentation');
    out.push(h, ...(searchAll[kind] ? list : list.slice(0, SEARCH_LIMIT)).map(row));
    if (searchAll[kind] || list.length <= SEARCH_LIMIT) return;
    const more = document.createElement('button');
    more.type = 'button'; more.className = 'nav-add'; more.dataset.more = kind;
    more.textContent = txt('soeg_vis_alle', { n: list.length });
    out.push(more);
  };
  const noteOf = byId(notes), taskOf = byId(tasks);
  group('note', txt('noter'), found.notes, (r) => searchRow('note', r, noteInfo(noteOf.get(r.id))));
  group('task', txt('opgaver'), found.tasks, (r) => {
    const t = taskOf.get(r.id);
    return searchRow('task', r, [liveList.get(t.listId), isWaiting(t) ? txt('paamindelse') : ''].filter(Boolean).join(' · '), t.done);
  });
  $('searchResults').replaceChildren(...out);
  $('searchResults').scrollTop = 0;
  const none = !out.length && found.words.length > 0;
  $('searchEmpty').hidden = !none;
  $('searchEmpty').textContent = none ? txt('soeg_intet', { ord: query.trim() }) : '';
  markHit(0);
}

const searchRows = () => [...$('searchResults').querySelectorAll('[data-kind]')];
function markHit(at) {
  const rows = searchRows();
  const i = rows.length ? (at + rows.length) % rows.length : -1;
  rows.forEach((r, n) => r.setAttribute('aria-selected', String(n === i)));
  if (i < 0) { $('searchInput').removeAttribute('aria-activedescendant'); return; }
  $('searchInput').setAttribute('aria-activedescendant', rows[i].id);
  if (i === 0) $('searchResults').scrollTop = 0; else rows[i].scrollIntoView({ block: 'nearest' });
}

function onSearchKey(e) {
  if (e.isComposing) return;
  const rows = searchRows(), at = rows.findIndex((r) => r.getAttribute('aria-selected') === 'true');
  if (e.key === 'ArrowDown') markHit(at + 1);
  else if (e.key === 'ArrowUp') markHit(at - 1);
  else if (e.key === 'Enter') { if (rows[at]) openHit(rows[at]); }
  else return;
  e.preventDefault();
}

function openHit(row) {
  const { kind, id } = row.dataset;
  const words = Soeg.wordsOf($('searchInput').value);
  const rec = (kind === 'note' ? notes : tasks).find((r) => r.id === id);
  // Slettet på en anden enhed, mens vinduet var åbent.
  if (!rec || !inUse(rec) || (kind === 'task' && !liveLists().some((l) => l.id === rec.listId))) { renderSearch(); return; }
  $('searchDialog').close();
  document.activeElement?.blur?.();
  if (kind === 'note') {
    setView('note');
    openNote(id);
    go('detail');
    showHits(words);
    return;
  }
  showTask(rec);
  go('detail');
}

// En opgave, der kan åbnes: den og dens liste er ikke slettet.
const usableTask = (id) => tasks.find((t) => t.id === id && isLive(t) && liveLists().some((l) => l.id === t.listId));

function showTask(rec) {
  const { id } = rec, waiting = isWaiting(rec);
  if (waiting) setView('reminders'); else openList(rec.listId);
  if (rec.done) $('doneSection').open = true;
  const li = $(waiting ? 'remindersList' : rec.done ? 'doneTasks' : 'openTasks').querySelector(`li[data-id="${CSS.escape(id)}"]`);
  if (!li) return;
  document.activeElement?.blur?.();
  li.scrollIntoView({ block: 'center' });
  li.classList.add('found');
  setTimeout(() => li.classList.remove('found'), 2500);
}

/* Ordene mærkes i noten, og den ruller hen til den første linje, hvor flest af dem står. Mærkerne
 * er kun i visningen og forsvinder, når man skriver eller åbner en anden note. */
function showHits(words) {
  const all = [], perLine = new Map();
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode, low = Soeg.fold(node.data);
    const line = lineOf(node);
    if (!perLine.has(line)) perLine.set(line, { words: new Set(), first: null });
    const l = perLine.get(line);
    for (const w of words) if (low.includes(w)) l.words.add(w);
    for (const [a, b] of Soeg.marks(low, words)) {
      const r = document.createRange();
      r.setStart(node, a); r.setEnd(node, b);
      all.push(r);
      l.first ||= r;
    }
  }
  if (!all.length) return;
  if (window.CSS?.highlights) CSS.highlights.set('search-hit', new Highlight(...all));
  const best = [...perLine.values()].reduce((x, y) => (y.words.size > x.words.size ? y : x));
  const box = $('noteScroll'), top = box.getBoundingClientRect(), hit = best.first.getBoundingClientRect();
  if (hit.bottom > top.bottom - 40) box.scrollTop += hit.top - top.top - top.height / 3;
}
function clearHits() { window.CSS?.highlights?.delete('search-hit'); }

/* ---------- Graf ----------
 * Et kort over noterne og linkene mellem dem (se graf.js), i hele vinduet eller ved siden af noten. Valgene gælder, til
 * appen lukkes, og gemmes ikke. */
let graph = null, graphWhole = null;
let graphFrom = null;            // noten, grafen blev åbnet fra
let graphNear = null;            // noten i midten, når kun dens naboer vises
// Menuen Visning. Valgene huskes på enheden.
const graphShow = { depth: 1, arrows: true, missing: false, lonely: false };
try { Object.assign(graphShow, JSON.parse(localStorage.getItem('graphShow'))); } catch { /* ingen gemte valg */ }
const graphOff = new Set();
const GRAPH_COLORS = 5;          // derefter samme farver som ring, og så grå

const noteOnScreen = () => (!mobile.matches && (view === 'note' || view === 'notes') ? currentId : null);

// Farven følger sektionens plads i menuen, så den er ens, uanset hvad der er slået fra.
function graphStyles() {
  const css = getComputedStyle(document.documentElement);
  const color = (name) => css.getPropertyValue(name).trim();
  const styles = new Map([['', { color: color('--secondary-grey'), ring: false }]]);
  liveSections().forEach((s, i) => styles.set(s.id, i < 2 * GRAPH_COLORS
    ? { color: color(`--graph-${(i % GRAPH_COLORS) + 1}`), ring: i >= GRAPH_COLORS }
    : { color: color('--secondary-grey'), ring: true }));
  return styles;
}
let graphStyle = new Map();

/* Ved siden af noten følger grafen den åbne note. Om den er åben, og hvor bred den er, huskes på
 * enheden. Er der ikke plads, er den skjult, og knappen åbner grafen i hele vinduet. */
const GRAPH_MIN = 360, NOTE_MIN = 480;
let graphSide = localStorage.getItem('graphSide') === '1';
let graphWidth = Number(localStorage.getItem('graphWidth')) || 460;
let sideShown = false, sideNear = true, sideQueued = false;
let graphDrawn = null;           // det, der er tegnet nu
const graphRoom = () => innerWidth - 260 - (view === 'notes' ? 280 : 0) - NOTE_MIN;
const canSide = () => !!noteOnScreen() && graphRoom() >= GRAPH_MIN && notes.some((n) => n.id === currentId && inUse(n));

function loadGraph() {
  graph ||= Graf.canvas($('graphCanvas'), {
    styleOf: (n) => (n.missing ? { color: graphStyle.get('').color, dash: true } : graphStyle.get(n.sectionId)),
    nameOf: (n) => n.title || txt('ny_note'),
    onSelect: renderGraphInfo,
    onOpen: openNode,
    arrows: () => graphShow.arrows,
    direct: () => sideShown,
    calm: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  });
  const live = new Set(liveSections().map((s) => s.id));
  for (const id of graphOff) if (id && !live.has(id)) graphOff.delete(id);
  graphWhole = Graf.graph(notes.filter(inUse).map((n) => ({ ...n, sectionId: live.has(n.sectionId) ? n.sectionId : '' })), network(), {
    missing: graphShow.missing ? (t) => { if (Overblik.taskId(t)) return null; const title = Net.lastPart(t).trim(); return { key: Net.key(title), title }; } : null,
  });
}

function openGraph(from) {
  const dlg = $('graphDialog');
  if (dlg.open) return;
  closeLinkMenu();
  closeMenu();
  hideSide();
  graphDrawn = null;
  showGraphMenu(false);
  loadGraph();
  const at = graphWhole.nodes.findIndex((n) => n.id === from);
  graphFrom = at >= 0 ? from : null;
  graphNear = at >= 0 && graphWhole.edges.some(([a, b]) => a === at || b === at) ? from : null;
  dlg.append($('graphView'));
  dlg.showModal();
  renderGraph();
}

function setGraphSide(on) {
  graphSide = on;
  localStorage.setItem('graphSide', on ? '1' : '0');
  layoutGraph();
}

function toggleGraph() {
  if (sideShown) setGraphSide(false);
  else if (canSide()) { closeMenu(); sideNear = true; setGraphSide(true); }
  else openGraph(noteOnScreen());
}

function hideSide() {
  if (!sideShown) return;
  sideShown = false; graphDrawn = null;
  if ($('graphPane').contains(document.activeElement)) $('graphNav').focus();
  graph.clear();
  $('graphPane').hidden = true;
  $('graphNav').setAttribute('aria-pressed', 'false');
  document.body.classList.remove('graph-side');
}

// Kaldes, når noten, visningen eller links kan være ændret. Flere kald i træk bliver til ét.
function syncGraph() {
  if (sideQueued) return;
  sideQueued = true;
  queueMicrotask(() => { sideQueued = false; layoutGraph(); });
}

function layoutGraph() {
  if ($('graphDialog').open) { $('graphSwap').hidden = !canSide(); return; }
  if (!graphSide || !canSide()) { hideSide(); return; }
  const width = Math.round(Math.max(GRAPH_MIN, Math.min(graphWidth, graphRoom())));
  document.body.style.setProperty('--graph-width', `${width}px`);
  const grip = $('graphGrip');
  grip.setAttribute('aria-valuenow', width); grip.setAttribute('aria-valuemin', GRAPH_MIN); grip.setAttribute('aria-valuemax', graphRoom());
  if (!sideShown) {
    sideShown = true; graphDrawn = null;
    showGraphMenu(false);
    $('graphPane').append($('graphView'));
    $('graphPane').hidden = false;
    $('graphNav').setAttribute('aria-pressed', 'true');
    document.body.classList.add('graph-side');
  }
  loadGraph();
  renderGraph();
}

function resizeGraph(width, done) {
  graphWidth = Math.max(GRAPH_MIN, Math.min(width, graphRoom()));
  document.body.style.setProperty('--graph-width', `${Math.round(graphWidth)}px`);
  $('graphGrip').setAttribute('aria-valuenow', Math.round(graphWidth));
  if (done) localStorage.setItem('graphWidth', String(Math.round(graphWidth)));
}

function renderGraph() {
  graphStyle = graphStyles();
  const mid = sideShown ? (graphWhole.nodes.some((n) => n.id === currentId) ? currentId : null) : graphNear || graphFrom;
  const center = sideShown ? (sideNear ? mid : null) : graphNear;
  const linked = new Set(graphWhole.edges.flatMap(([a, b]) => [a, b]));
  const count = new Map();
  graphWhole.nodes.forEach((n, i) => { if (!n.missing && (graphShow.lonely || linked.has(i))) count.set(n.sectionId, (count.get(n.sectionId) || 0) + 1); });
  const pressed = (id, on) => $(id).setAttribute('aria-pressed', String(on));
  pressed('graphAll', !center); pressed('graphNear', !!center);
  $('graphDepth').value = graphShow.depth; $('graphDepthNow').value = graphShow.depth;
  $('graphArrows').checked = graphShow.arrows; $('graphMissing').checked = graphShow.missing; $('graphLonely').checked = graphShow.lonely;
  $('graphDepthRow').hidden = !center;
  $('graphLonelyRow').hidden = !!center;
  const swap = $('graphSwap');
  swap.hidden = !sideShown && !canSide();
  swap.title = txt(sideShown ? 'graf_stor' : 'graf_side');
  swap.setAttribute('aria-label', swap.title);
  $('graphSections').replaceChildren(...[...liveSections(), { id: '', name: txt('uden_sektion') }].filter((s) => count.has(s.id)).map((s) => {
    const b = document.createElement('button'), dot = document.createElement('span'), { color, ring } = graphStyle.get(s.id);
    b.type = 'button'; b.dataset.section = s.id;
    b.setAttribute('aria-pressed', String(!graphOff.has(s.id)));
    dot.className = 'graph-dot'; dot.style.borderColor = color; dot.style.background = ring ? 'none' : color;
    b.append(dot, s.name);
    return b;
  }));
  const shown = Graf.view(graphWhole, { center, depth: graphShow.depth, off: graphOff, lonely: graphShow.lonely });
  const alone = !!center && shown.nodes.length === 1 && !network().links(center).length
    && !linked.has(graphWhole.nodes.findIndex((n) => n.id === center));
  $('graphEmpty').hidden = shown.nodes.length > 0 && !alone;
  $('graphEmpty').textContent = txt(alone ? 'graf_ene' : 'graf_tom');
  $('graphEmpty').classList.toggle('low', alone);
  // Der tegnes om, mens man skriver, og når et valg ændres. Er nettet det samme, bliver billedet stående.
  if (Graf.same(graphDrawn, shown)) graph.update(shown, mid);
  else graph.show(shown, mid);
  graphDrawn = shown;
  renderGraphInfo(shown.nodes.find((n) => n.id === graph.state().selected) || null);
}

function renderGraphInfo(node) {
  $('graphInfo').hidden = !node || sideShown;
  $('graphNear').disabled = sideShown ? !graphWhole?.nodes.some((n) => n.id === currentId) : !node && !graphFrom && !graphNear;
  if (!node) return;
  $('graphTitle').textContent = node.title || txt('ny_note');
  const name = sections.find((s) => s.id === node.sectionId)?.name || txt('uden_sektion');
  $('graphOpen').textContent = txt(node.missing ? 'opret' : 'graf_aabn');
  if (node.missing) { $('graphMeta').textContent = txt('graf_findes_ikke'); return; }
  $('graphMeta').textContent = [name, txt.count('naevnt', network().mentions(node.id).length)].join(' · ');
}

function openNode(node) {
  if (node.missing) { $('graphDialog').close(); createMissing(node.title); }
  else if (sideShown) visitNote(node.id);
  else openFromGraph(node.id);
}

function setGraphShow(change) {
  Object.assign(graphShow, change);
  localStorage.setItem('graphShow', JSON.stringify(graphShow));
  if ('missing' in change) loadGraph();
  renderGraph();
}
function showGraphMenu(on) {
  $('graphMenu').hidden = !on;
  $('graphShow').setAttribute('aria-expanded', String(on));
}

function openFromGraph(id) {
  const note = notes.find((n) => n.id === id);
  $('graphDialog').close();
  if (!note || !inUse(note)) return; // slettet på en anden enhed, mens grafen var åben
  // Åbnet fra en note: tilbage-knappen fører til den, ligesom efter et link.
  if (graphFrom && graphFrom === currentId) { visitNote(id); return; }
  setView('note');
  openNote(id);
  go('detail');
}

/* ---------- Træk og slip ----------
 * Mus: trækket starter, når musen er flyttet 5 px. Touch: hold fingeren stille
 * et øjeblik og træk så (et almindeligt træk scroller). Elementer flyttes kun
 * inden for samme gruppe (data-group), fx fastgjorte noter for sig. */
let suppressClickUntil = 0;
document.addEventListener('click', (e) => {
  if (Date.now() < suppressClickUntil) { e.stopPropagation(); e.preventDefault(); }
}, true);

function makeSortable(container, selector, targetsFor, onDrop) {
  let drag = null;

  function start() {
    drag.active = true;
    drag.el.classList.add('dragging');
    document.body.classList.add('is-dragging');
    navigator.vibrate?.(10);
  }

  async function finish() {
    if (!drag) return;
    clearTimeout(drag.timer);
    const { el, active } = drag;
    drag = null;
    if (!active) return;
    el.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
    suppressClickUntil = Date.now() + 300; // klikket efter et træk må ikke åbne elementet
    await onDrop(el);
  }

  container.addEventListener('pointerdown', (e) => {
    const el = e.target.closest(selector);
    if (!el || e.button !== 0 || e.target.closest('button:not(.nav-item)')) return;
    drag = { el, x: e.clientX, y: e.clientY, active: false, touch: e.pointerType !== 'mouse' };
    if (drag.touch) drag.timer = setTimeout(() => drag && start(), 350);
  });

  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const moved = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
    if (!drag.active) {
      if (drag.touch) { if (moved > 8) { clearTimeout(drag.timer); drag = null; } return; }
      if (moved < 5) return;
      start();
    }
    const others = targetsFor(drag.el).filter((s) => s !== drag.el);
    const below = others.find((s) => { const r = s.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    // En note må ikke lægges over den første sektionsoverskrift (ind blandt de fastgjorte).
    if (below && below === others[0] && below.classList.contains('section-header') && drag.el.dataset.id) return;
    if (below) { if (drag.el.nextElementSibling !== below) below.before(drag.el); }
    else if (others.length) others[others.length - 1].after(drag.el);
  });

  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  // Mens der trækkes på touch, må siden ikke scrolle eller vise lang-tryk-menuen.
  document.addEventListener('touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false });
  container.addEventListener('contextmenu', (e) => { if (drag) e.preventDefault(); });
}

// Nærmeste søskende i DOM'en, der opfylder test (springer andre elementer over).
function sibling(el, dir, test, stop = () => false) {
  for (let s = el[dir]; s; s = s[dir]) { if (test(s)) return s; if (stop(s)) return null; }
  return null;
}

// Ny placering midt mellem naboerne: højeste order øverst (noter) eller laveste øverst (lister, sektioner).
function between(a, b, ord, desc) {
  if (a && b) return (ord(a) + ord(b)) / 2;
  if (desc) return a ? ord(a) - 1000 : b ? Math.max(Date.now(), ord(b) + 1) : Date.now();
  return a ? ord(a) + 1000 : b ? ord(b) - 1000 : Date.now();
}

async function dropNote(el) {
  const isHeader = (s) => s.classList.contains('section-header');
  const byId = (s) => s && notes.find((n) => n.id === s.dataset.id);
  const note = byId(el);
  const above = byId(sibling(el, 'previousElementSibling', (s) => !!s.dataset.id, isHeader));
  const below = byId(sibling(el, 'nextElementSibling', (s) => !!s.dataset.id, isHeader));
  const changes = { order: between(above, below, noteOrder, true) };
  // I en kolonne med én sektion bliver noten i sin sektion.
  if (!note.pinned && el.closest('ul').dataset.filter === undefined) changes.sectionId = sibling(el, 'previousElementSibling', isHeader)?.dataset.key || null;
  Object.assign(note, changes, { updatedAt: Date.now() });
  await save('notes', note);
  renderNoteList();
}

async function dropSection(el) {
  const isSec = (s) => !!s.dataset.sid;
  const byId = (s) => s && sections.find((x) => x.id === s.dataset.sid);
  const sec = byId(el);
  const order = between(byId(sibling(el, 'previousElementSibling', isSec)),
    byId(sibling(el, 'nextElementSibling', isSec)), sectionOrder, false);
  Object.assign(sec, { order, updatedAt: Date.now() });
  await save('sections', sec);
  renderNoteList();
}

async function dropList(el) {
  const byId = (s) => s && lists.find((l) => l.id === s.dataset.listId);
  // En udfoldet liste har sine opgaver lige under sig; de er ikke naboer.
  const sib = (s, dir) => { while (s && !s.dataset.listId) s = s[dir]; return s; };
  const list = byId(el);
  const order = between(byId(sib(el.previousElementSibling, 'previousElementSibling')), byId(sib(el.nextElementSibling, 'nextElementSibling')), listOrder, false);
  Object.assign(list, { order, updatedAt: Date.now() });
  await save('lists', list);
  renderLists();
}

// Hvad et element kan trækkes hen til.
function noteListTargets(el) {
  const list = el.closest('ul');
  if (el.dataset.sid) return [...list.querySelectorAll('li[data-sid]')];
  if (el.dataset.group === 'pinned') return [...list.querySelectorAll('li[data-group="pinned"]')];
  return [...list.querySelectorAll('li[data-group="notes"], li.section-header:not([data-key="pinned"])')];
}

/* ---------- Opgaver ---------- */
function renderTasks() {
  const list = lists.find((l) => l.id === currentListId);
  $('listName').value = list ? list.name : '';
  const live = tasks.filter((t) => isLive(t) && t.listId === currentListId);
  const open = live.filter((t) => !t.done && !isWaiting(t)).sort((a, b) => a.createdAt - b.createdAt);
  const done = live.filter((t) => t.done).sort((a, b) => b.updatedAt - a.updatedAt);
  fillTaskList($('openTasks'), open);
  fillTaskList($('doneTasks'), done);
  $('doneCount').textContent = done.length ? `(${done.length})` : '';
  $('doneSection').hidden = done.length === 0;
  renderLists();
}

/* Felterne til opgavens tekst og detaljer vokser med indholdet. Browsere uden
 * field-sizing: content (fx ældre Safari) får højden sat her i stedet. */
const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');
function fitTextarea(el) {
  if (FIELD_SIZING || el.hidden) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}
function fitTaskFields(ul) {
  if (!FIELD_SIZING) requestAnimationFrame(() => ul.querySelectorAll('textarea').forEach(fitTextarea));
}

function bellButton() {
  const b = document.createElement('button');
  b.className = 'task-action remind'; b.title = txt('paamindelse');
  b.setAttribute('aria-label', txt('paamindelse'));
  b.innerHTML = BELL;
  return b;
}

function fillTaskList(ul, items) {
  ul.innerHTML = '';
  for (const t of items) {
    const li = document.createElement('li');
    li.dataset.id = t.id;
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = t.done;
    const body = document.createElement('div'); body.className = 'task-body';
    // Opgavens tekst ombrydes og vokser, så hele opgaven altid kan ses (Enter afslutter stadig).
    const text = document.createElement('textarea');
    text.className = 'task-text'; text.rows = 1; text.value = t.text;
    text.setAttribute('enterkeyhint', 'done');
    // Detaljer: fri tekst under opgaven. Tomme detaljer vises kun, mens opgaven har fokus.
    const details = document.createElement('textarea');
    details.className = 'details'; details.placeholder = txt('detaljer'); details.rows = 1;
    details.value = t.details || ''; details.hidden = !t.details;
    body.append(text, details);
    // Står der en webadresse i opgaven eller detaljerne, åbner link-ikonet den.
    const link = document.createElement('button');
    link.className = 'task-action link';
    link.innerHTML = LINK_ICON;
    updateTaskLink(link, t.text, t.details);
    // Klokken åbner appens egen vælger med dato og tid (i morgen kl. 8.00 valgt på forhånd).
    const remind = bellButton();
    remind.hidden = t.done;
    // Flyt til en anden liste; dæmpet og uden virkning, når der ikke er andre lister.
    const others = liveLists().some((l) => l.id !== t.listId);
    const move = document.createElement('button');
    move.className = 'task-action move' + (others ? '' : ' disabled');
    move.title = txt(others ? 'flyt_opgave' : 'ingen_andre_lister');
    move.setAttribute('aria-label', move.title);
    move.setAttribute('aria-disabled', String(!others));
    move.innerHTML = MOVE_ICON;
    // Ingen slet-knap: opgaver slettes kun samlet med "Slet alle færdige".
    li.append(cb, body, link, remind, move);
    ul.append(li);
  }
  fitTaskFields(ul);
}

function updateTaskLink(button, text, details) {
  const href = Links.first(`${text}\n${details || ''}`);
  button.hidden = !href;
  button.dataset.href = href || '';
  button.title = href ? txt('aabn_link_tip', { url: href }) : '';
  button.setAttribute('aria-label', txt('aabn_link'));
}

// Alle færdige opgaver i listen går i papirkurven på én gang og kan gendannes derfra.
async function clearDone(e) {
  e.preventDefault(); // knappen ligger i sektionens overskrift og må ikke folde den
  const now = Date.now();
  const done = tasks.filter((t) => isLive(t) && t.listId === currentListId && t.done);
  const n = done.length;
  if (!n || !await ask(txt.count('slet_faerdige_spoerg', n), { okKey: 'slet', danger: true })) return;
  for (const t of done) {
    Object.assign(t, { trashedAt: now, updatedAt: now });
    await save('tasks', t);
  }
  renderTasks();
  renderTrashCount();
}

// rerender: false, når feltet allerede viser ændringen (tekst, detaljer); så bevares fokus.
async function updateTask(id, changes, { rerender = true } = {}) {
  const t = tasks.find((x) => x.id === id);
  // En færdig opgave venter aldrig: påmindelsen glemmes, så den ikke forsvinder igen, hvis den gøres åben.
  if (changes.done) changes = { ...changes, remindAt: null };
  Object.assign(t, changes, { updatedAt: Date.now() });
  await save('tasks', t);
  if (rerender) renderTasks(); else renderLists();
}

/* ---------- Påmindelser ----------
 * En opgave med remindAt i fremtiden venter: den vises ikke i sin liste, men i
 * Påmindelser. Den beholder sit listId, så den altid kommer tilbage samme sted.
 * Funktionen paamindelser i Firebase sender notifikationen (se functions/). */
const REMIND_TIME = '08:00'; // standardtidspunkt, når man kun vælger en dato
const BELL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';

const LINK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>';
const MOVE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M8 13h7"/><path d="m12 10 3 3-3 3"/></svg>';

/* ---------- Flyt opgave ----------
 * Kun listId ændres; påmindelse og detaljer følger med. */
let moveTaskId = null;
function openMoveMenu(id, anchor) {
  const t = tasks.find((x) => x.id === id);
  const others = liveLists().filter((l) => l.id !== t?.listId);
  if (!others.length) return;
  moveTaskId = id;
  const items = $('moveItems');
  items.innerHTML = '';
  for (const l of others) {
    const b = document.createElement('button');
    b.className = 'nav-item'; b.setAttribute('role', 'menuitem'); b.dataset.listId = l.id; b.textContent = l.name;
    items.append(b);
  }
  const menu = $('moveMenu');
  menu.hidden = false;
  const r = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - m.width, innerWidth - m.width - 8));
  const top = r.bottom + 4 + m.height > innerHeight - 8 ? Math.max(8, r.top - 4 - m.height) : r.bottom + 4;
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });
  items.firstChild.focus({ preventScroll: true });
}

function closeMoveMenu() { $('moveMenu').hidden = true; moveTaskId = null; }

async function moveTask(id, listId) {
  closeMoveMenu();
  const list = lists.find((l) => l.id === listId);
  if (!list) return;
  await updateTask(id, { listId });
  showInfo(txt('flyttet_til', { navn: list.name }));
}

// Kort besked, der forsvinder af sig selv. Den tager kun imod klik på Fortryd, når undo er givet.
let infoTimer = null;
function showInfo(text, undo = null) {
  const el = $('infoToast');
  el.textContent = text; el.hidden = false;
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast-undo'; b.textContent = txt('fortryd');
    b.addEventListener('click', () => { el.hidden = true; undo(); }, { once: true });
    el.append(b);
  }
  clearTimeout(infoTimer);
  infoTimer = setTimeout(() => { el.hidden = true; }, undo ? 7000 : 3000);
}

const isWaiting = (t, now = Date.now()) => isLive(t) && !t.done && t.remindAt > now;

// Lokal tid på datoen 'YYYY-MM-DD' kl. 'HH:MM' (standard kl. 8.00).
function remindAtFor(dateStr, timeStr = REMIND_TIME) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [h, min] = timeStr.split(':').map(Number);
  return new Date(y, m - 1, d, h, min).getTime();
}

const timeValue = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const dateValue = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Opgaver følger deres liste: ligger listen i papirkurven, vises de ikke her.
function waitingTasks() {
  const liveList = (id) => { const l = lists.find((x) => x.id === id); return !l || isLive(l); };
  return tasks.filter((t) => isWaiting(t) && liveList(t.listId)).sort((a, b) => a.remindAt - b.remindAt);
}

async function setReminder(id, remindAt) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  Object.assign(t, { remindAt, updatedAt: Date.now() });
  await save('tasks', t);
  if (view === 'reminders') renderReminders();
  renderTasks();
}

function askPermissionForPush() {
  // Tilladelse til notifikationer skal bedes om direkte i brugerens klik, før noget
  // await (iOS). Bagefter registreres enheden til push.
  if (window.nineSync?.signedIn && 'Notification' in window) {
    const asked = Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve();
    asked.then(() => window.nineSync.enablePush?.()).catch(() => {});
  }
}

const reminderOf = (t) => (t?.remindAt > Date.now() ? t.remindAt : null);

/* Vælgeren til påmindelser: appens egen boks med hurtige valg, en månedskalender og
 * faste tidspunkter. Ser ens ud på alle enheder og følger temaet. I morgen kl. 8.00 er
 * valgt på forhånd; har opgaven en påmindelse, er den valgt i stedet. */
const REMIND_TIMES = ['07:00', '08:00', '09:00', '12:00', '17:00', '20:00'];
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
let picker = null; // { id, day, time, month }

function openReminderPicker(id) {
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  const at = reminderOf(t);
  const day = at ? startOfDay(at) : addDays(startOfDay(Date.now()), 1);
  picker = { id, day, time: at ? timeValue(at) : REMIND_TIME, month: new Date(day.getFullYear(), day.getMonth(), 1) };
  drawReminderPicker();
  const dlg = $('remindDialog');
  dlg.returnValue = '';
  dlg.showModal();
}

function drawReminderPicker() {
  const { day, time, month } = picker;
  const today = startOfDay(Date.now());
  const same = (a, b) => dateValue(a.getTime()) === dateValue(b.getTime());
  const quick = [[1, txt('i_morgen')], [2, txt('i_overmorgen')], [7, txt('om_en_uge')]];
  $('remindQuick').innerHTML = '';
  for (const [n, label] of quick) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.days = n; b.textContent = label;
    b.classList.toggle('on', same(addDays(today, n), day));
    $('remindQuick').append(b);
  }
  $('remindMonth').textContent = month.toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });
  $('remindPrev').disabled = month <= new Date(today.getFullYear(), today.getMonth(), 1);
  const cal = $('remindCal');
  cal.innerHTML = '';
  // Ugen starter mandag. Ugedagenes navne kommer fra enhedens sprog.
  for (let i = 0; i < 7; i++) {
    const h = document.createElement('span');
    h.textContent = new Date(2024, 0, 1 + i).toLocaleDateString(LOCALE, { weekday: 'short' }).replace('.', '').slice(0, 2);
    cal.append(h);
  }
  for (let i = 0; i < (month.getDay() + 6) % 7; i++) cal.append(document.createElement('span'));
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  for (let i = 1; i <= days; i++) {
    const d = new Date(month.getFullYear(), month.getMonth(), i);
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.date = dateValue(d.getTime()); b.textContent = i;
    b.disabled = d < today;
    b.classList.toggle('on', same(d, day));
    b.setAttribute('aria-label', d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }));
    cal.append(b);
  }
  $('remindTimes').innerHTML = '';
  for (const v of REMIND_TIMES) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.time = v;
    b.textContent = new Date(2024, 0, 1, ...v.split(':').map(Number)).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
    b.classList.toggle('on', v === time);
    $('remindTimes').append(b);
  }
  $('remindOther').value = time;
  $('remindOther').classList.toggle('on', !REMIND_TIMES.includes(time));
}

function initReminderPicker() {
  const dlg = $('remindDialog');
  dlg.addEventListener('click', async (e) => {
    if (e.target === dlg) { dlg.close('cancel'); return; } // klik uden for boksen
    const b = e.target.closest('button');
    if (!b || !picker) return;
    if (b.dataset.days) {
      picker.day = addDays(startOfDay(Date.now()), Number(b.dataset.days));
      picker.month = new Date(picker.day.getFullYear(), picker.day.getMonth(), 1);
    } else if (b.dataset.date) picker.day = new Date(`${b.dataset.date}T00:00`);
    else if (b.dataset.time) picker.time = b.dataset.time;
    else if (b === $('remindPrev')) picker.month = new Date(picker.month.getFullYear(), picker.month.getMonth() - 1, 1);
    else if (b === $('remindNext')) picker.month = new Date(picker.month.getFullYear(), picker.month.getMonth() + 1, 1);
    else if (b.value === 'ok') {
      e.preventDefault();
      const at = remindAtFor(dateValue(picker.day.getTime()), picker.time);
      if (at <= Date.now()) { await ask(txt('tid_passeret'), { alert: true }); return; }
      dlg.close('ok');
      await setReminder(picker.id, at);
      showReminderToast(at);
      return;
    } else return;
    drawReminderPicker();
  });
  $('remindOther').addEventListener('change', (e) => {
    if (!e.target.value || !picker) return;
    picker.time = e.target.value;
    drawReminderPicker();
  });
}

// Kort besked efter en ny påmindelse; den forsvinder af sig selv.
let toastTimer = null;
function showReminderToast(at) {
  const toast = $('reminderToast');
  toast.textContent = txt('paamindelse_sat', { tidspunkt: formatReminder(at) });
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
}

function reminderDate(ms) {
  const d = new Date(ms);
  // Året skrives kun, når det ikke er i år.
  const year = d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {};
  return d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', ...year });
}
const reminderTime = (ms) => new Date(ms).toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' });

function formatReminder(ms) {
  return txt('paamindelse_tidspunkt', { dato: reminderDate(ms), tid: reminderTime(ms) });
}

const PEN = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>';
// Fjern påmindelse: klokken med en streg over, så det ikke ligner, at opgaven slettes.
const BELL_OFF = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="m2 2 20 20"/></svg>';
const TRASH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

function renderReminders() {
  const ul = $('remindersList');
  ul.innerHTML = '';
  // Dato og tid står samlet med én pen; et tryk åbner vælgeren med påmindelsen valgt.
  const editable = (title, text) => {
    const b = document.createElement('button');
    b.className = 'reminder-edit'; b.dataset.act = 'edit'; b.title = title;
    b.setAttribute('aria-label', `${title}: ${text}`);
    const span = document.createElement('span'); span.textContent = text;
    b.append(span);
    b.insertAdjacentHTML('beforeend', PEN);
    return b;
  };
  for (const t of waitingTasks()) {
    const li = document.createElement('li'); li.className = 'reminder-item'; li.dataset.id = t.id;
    // Opgavens navn med listen, den hører til, i dæmpet skrift under.
    const name = document.createElement('div'); name.className = 'reminder-text';
    const title = document.createElement('div'); title.className = 'reminder-name'; title.textContent = t.text;
    name.append(title);
    const list = lists.find((l) => l.id === t.listId);
    if (list) {
      const from = document.createElement('div'); from.className = 'reminder-list'; from.textContent = list.name;
      name.append(from);
    }
    const remove = document.createElement('button');
    remove.dataset.act = 'remove'; remove.className = 'reminder-remove';
    remove.title = txt('fjern_paamindelse'); remove.setAttribute('aria-label', remove.title);
    remove.innerHTML = BELL_OFF;
    li.append(
      name,
      editable(txt('skift_paamindelse'), formatReminder(t.remindAt)),
      remove,
    );
    ul.append(li);
  }
  $('remindersEmpty').hidden = ul.children.length > 0;
}

// Én timer til den nærmeste påmindelse, så opgaven dukker op i sin liste, mens appen er åben.
let reminderTimer = null;
function scheduleNextReminder() {
  clearTimeout(reminderTimer);
  const next = waitingTasks()[0];
  if (!next) return;
  reminderTimer = setTimeout(remindersDue, Math.min(next.remindAt - Date.now() + 500, 2 ** 31 - 1));
}

function remindersDue() {
  const now = Date.now();
  // Uden login sender serveren intet; så viser appen selv notifikationen, når den er åben.
  if (!window.nineSync?.signedIn && 'Notification' in window && Notification.permission === 'granted') {
    for (const t of tasks.filter((x) => isLive(x) && !x.done && x.remindAt > now - 60_000 && x.remindAt <= now)) {
      // Via service workeren: new Notification findes ikke på Android og kaster der.
      const options = { body: t.text, tag: t.id, icon: 'assets/9notes-192.png' };
      navigator.serviceWorker?.ready.then((r) => r.showNotification(txt('paamindelse'), options))
        .catch(() => { try { new Notification(txt('paamindelse'), options); } catch { /* ingen notifikation */ } });
    }
  }
  renderTasks();
  if (view === 'reminders') renderReminders();
}

/* ---------- Papirkurv ----------
 * Slettede noter, lister og opgaver får trashedAt og kan gendannes.
 * "Slet permanent" gør dem til gravsten (deleted) uden indhold. */
const STORES = { notes: () => notes, lists: () => lists, tasks: () => tasks, sections: () => sections };

async function moveToTrash(store, rec) {
  if (!rec) return;
  // En arkiveret note, der slettes, kommer tilbage blandt de aktive noter, hvis den gendannes.
  Object.assign(rec, { trashedAt: Date.now(), updatedAt: Date.now() }, rec.archivedAt ? { archivedAt: null } : {});
  await save(store, rec);
  if (store === 'tasks') renderTasks();
  else renderLists();
  renderTrashCount();
}

// Opgaver i en liste i papirkurven vises ikke for sig: de følger listen.
function trashItems() {
  const inTrash = (r) => r.trashedAt && !r.deleted;
  const listById = (id) => lists.find((l) => l.id === id);
  return {
    notes: notes.filter(inTrash),
    lists: lists.filter(inTrash),
    tasks: tasks.filter((t) => inTrash(t) && !listById(t.listId)?.trashedAt),
  };
}

function renderTrashCount() {
  const t = trashItems();
  $('trashCount').textContent = (t.notes.length + t.lists.length + t.tasks.length) || '';
  $('archiveCount').textContent = archivedNotes().length || '';
  $('remindersCount').textContent = waitingTasks().length || '';
  scheduleNextReminder();
}

function renderArchive() {
  const ul = $('trashList');
  ul.innerHTML = '';
  for (const n of archivedNotes().sort((a, b) => b.archivedAt - a.archivedAt)) {
    const [title = txt('ny_note'), ...rest] = textLines(n.html);
    const li = document.createElement('li'); li.className = 'trash-item archive-item';
    li.dataset.store = 'notes'; li.dataset.id = n.id;
    const text = document.createElement('div'); text.className = 'trash-text'; text.dataset.act = 'open';
    const t = document.createElement('div'); t.className = 'trash-name'; t.textContent = title;
    const s = document.createElement('div'); s.className = 'note-snippet'; s.textContent = rest.join(' ');
    const m = document.createElement('div'); m.className = 'note-date'; m.textContent = txt('arkiveret_dato', { dato: formatDate(n.archivedAt) });
    text.append(t, s, m);
    const back = iconButton('unarchive', ARCHIVE(true), txt('hent_tilbage'), txt('hent_tilbage_tip'));
    const del = iconButton('trash', TRASH, txt('flyt_til_papirkurv'), txt('flyt_til_papirkurv'), true);
    li.append(text, back, del);
    ul.append(li);
  }
  const empty = !ul.children.length;
  $('trashEmpty').textContent = txt('arkiv_tomt');
  $('trashEmpty').hidden = !empty;
  $('emptyTrash').hidden = true;
  renderTrashCount();
}

// Ikonknap i Arkiv og Papirkurv: ikonet vises, teksten bruges som værktøjstip og til skærmlæsere.
const RESTORE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
function iconButton(act, icon, label, tip, danger) {
  const b = document.createElement('button');
  b.dataset.act = act; b.className = 'icon-btn' + (danger ? ' danger' : '');
  b.innerHTML = icon; b.title = tip; b.setAttribute('aria-label', label);
  return b;
}

function renderTrash() {
  const archive = view === 'archive';
  $('tabArchive').setAttribute('aria-selected', String(archive));
  $('tabTrash').setAttribute('aria-selected', String(!archive));
  if (archive) return renderArchive();
  $('trashEmpty').textContent = txt('papirkurv_tom');
  const t = trashItems();
  const ul = $('trashList');
  ul.innerHTML = '';
  const groups = [
    [txt('noter'), 'notes', t.notes, (n) => [textLines(n.html)[0] || txt('ny_note'), '']],
    [txt('opgavelister'), 'lists', t.lists, (l) => {
      const n = tasks.filter((x) => x.listId === l.id && !x.deleted && !x.trashedAt).length;
      return [l.name, txt.count('opgaver_antal', n)];
    }],
    [txt('opgaver'), 'tasks', t.tasks, (x) => [x.text, txt('fra_liste', { liste: listById(x.listId)?.name ?? txt('slettet_liste') })]],
  ];
  function listById(id) { return lists.find((l) => l.id === id); }
  for (const [label, store, items, describe] of groups) {
    if (!items.length) continue;
    const h = document.createElement('li'); h.className = 'list-group'; h.textContent = label;
    ul.append(h);
    for (const rec of items.sort((a, b) => b.trashedAt - a.trashedAt)) {
      const [name, meta] = describe(rec);
      const li = document.createElement('li'); li.className = 'trash-item';
      li.dataset.store = store; li.dataset.id = rec.id;
      const text = document.createElement('div'); text.className = 'trash-text';
      const n = document.createElement('div'); n.className = 'trash-name'; n.textContent = name;
      const m = document.createElement('div'); m.className = 'note-date';
      m.textContent = [meta, txt('slettet_dato', { dato: formatDate(rec.trashedAt) })].filter(Boolean).join(' · ');
      text.append(n, m);
      const restore = iconButton('restore', RESTORE, txt('gendan'), txt('gendan'));
      const purge = iconButton('purge', TRASH, txt('slet_permanent'), txt('slet_permanent'), true);
      li.append(text, restore, purge);
      ul.append(li);
    }
  }
  const empty = !ul.children.length;
  $('trashEmpty').hidden = !empty;
  $('emptyTrash').hidden = empty;
  renderTrashCount();
}

async function restoreItem(store, id) {
  const rec = STORES[store]().find((r) => r.id === id);
  Object.assign(rec, { trashedAt: null, updatedAt: Date.now() });
  await save(store, rec);
  renderNoteList();
  renderLists();
  renderTrash();
}

// Gravsten: indholdet fjernes, id'et bliver, så en senere synkronisering ved, at posten er væk.
async function purge(store, rec) {
  const blank = { notes: { html: '' }, lists: { name: '' }, tasks: { text: '', details: '' }, sections: { name: '' } }[store];
  Object.assign(rec, blank, { deleted: true, trashedAt: null, updatedAt: Date.now() });
  await save(store, rec);
  if (store === 'lists') {
    for (const t of tasks.filter((x) => x.listId === rec.id && !x.deleted)) await purge('tasks', t);
  }
}

async function purgeItem(store, id) {
  if (!await ask(txt('slet_permanent_spoerg'), { okKey: 'slet', danger: true })) return;
  await purge(store, STORES[store]().find((r) => r.id === id));
  renderTrash();
}

async function emptyTrash() {
  const t = trashItems();
  const n = t.notes.length + t.lists.length + t.tasks.length;
  if (!await ask(txt.count('toem_spoerg', n), { okKey: 'slet', danger: true })) return;
  for (const [store, items] of Object.entries(t)) for (const rec of items) await purge(store, rec);
  renderTrash();
}

/* ---------- Hændelser ---------- */
function wireEvents() {
  // mousedown + preventDefault: knappen tager ikke fokus fra editoren.
  $('newNote').addEventListener('mousedown', (e) => e.preventDefault());
  $('newNote').addEventListener('click', createNote);
  for (const id of ['newTask', 'fabTask']) {
    $(id).addEventListener('mousedown', (e) => e.preventDefault());
    $(id).addEventListener('click', openTaskDialog);
  }
  $('taskDialog').addEventListener('close', addQuickTask);
  $('deleteNote').innerHTML = TRASH;
  initReminderPicker();
  $('deleteNote').addEventListener('click', deleteNote);
  $('pinNote').addEventListener('click', togglePin);
  $('trashNav').addEventListener('click', () => { setView('trash'); go('detail'); });
  $('archiveNav').addEventListener('click', () => { setView('archive'); go('detail'); });
  $('remindersNav').addEventListener('click', () => { setView('reminders'); go('detail'); });
  $('overviewNav').addEventListener('click', () => { setView('overview'); go('detail'); });
  $('overview').addEventListener('click', overviewClick);
  $('remindersList').addEventListener('click', (e) => {
    const b = e.target.closest('button'); const id = b?.closest('li')?.dataset.id;
    if (!id) return;
    if (b.dataset.act === 'remove') setReminder(id, null);
    else if (b.dataset.act === 'edit') openReminderPicker(id);
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') remindersDue(); });
  $('themeNav').addEventListener('click', toggleTheme);
  darkQuery.addEventListener('change', applyTheme);
  applyTheme();
  $('tabTrash').addEventListener('click', () => setView('trash'));
  $('tabArchive').addEventListener('click', () => setView('archive'));
  $('aiNote').addEventListener('click', toggleAi);
  $('aiLinksList').addEventListener('click', aiLinksClick);
  $('aiDialog').addEventListener('close', saveAiChoice);
  $('archiveNote').addEventListener('click', archiveNote);
  $('moreBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  $('syncStatus').addEventListener('click', closeMenu);
  document.addEventListener('click', (e) => { if (!e.target.closest('#moreMenu')) closeMenu(); });
  document.addEventListener('click', (e) => {
    if ($('moveMenu').hidden || e.target.closest('#moveMenu') || e.target.closest('.move')) return;
    closeMoveMenu();
  });
  $('moveItems').addEventListener('click', (e) => {
    const b = e.target.closest('[data-list-id]');
    if (b && moveTaskId) moveTask(moveTaskId, b.dataset.listId);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('moveMenu').hidden) closeMoveMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  $('newNoteMobile').addEventListener('click', createNote);
  $('searchNav').title = `${txt('soeg')} (${MAC ? '⌘K' : 'Ctrl+K'})`;
  $('searchNav').addEventListener('click', openSearch);
  $('searchClose').addEventListener('click', () => $('searchDialog').close());
  // Et klik uden for boksen rammer selve dialogen, for alt inde i den er andre elementer.
  $('searchDialog').addEventListener('mousedown', (e) => { if (e.target === $('searchDialog')) $('searchDialog').close(); });
  $('searchDialog').addEventListener('close', () => {
    if ($('searchDialog').open) return; // åbnet igen, før hændelsen nåede frem
    $('searchInput').value = ''; $('searchResults').replaceChildren();
  });
  $('searchInput').addEventListener('input', () => { searchAll = {}; renderSearch(); });
  $('searchInput').addEventListener('keydown', onSearchKey);
  $('searchResults').addEventListener('click', (e) => {
    const more = e.target.closest('[data-more]'), hit = e.target.closest('[data-kind]');
    if (more) { searchAll[more.dataset.more] = true; renderSearch(); $('searchInput').focus(); }
    else if (hit) openHit(hit);
  });
  $('guideNav').addEventListener('click', openGuide);
  $('graphNav').addEventListener('click', toggleGraph);
  $('mentionsGraph').addEventListener('click', () => {
    if (!canSide()) { openGraph(currentId); return; }
    sideNear = true; setGraphSide(true);
  });
  $('graphClose').addEventListener('click', () => { if (sideShown) setGraphSide(false); else $('graphDialog').close(); });
  $('graphSwap').addEventListener('click', () => {
    if (sideShown) { const near = sideNear; openGraph(currentId); if (!near) { graphNear = null; renderGraph(); } return; }
    sideNear = !!graphNear;
    $('graphDialog').close();
    setGraphSide(true);
  });
  $('graphDialog').addEventListener('close', () => {
    if ($('graphDialog').open) return; // åbnet igen, før hændelsen nåede frem
    if (!sideShown) graph?.clear();
    syncGraph();
  });
  addEventListener('resize', () => { if (graphSide || $('graphDialog').open) syncGraph(); });
  const grip = $('graphGrip');
  let gripAt = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    gripAt = e.clientX - $('graphPane').getBoundingClientRect().left;
  });
  grip.addEventListener('pointermove', (e) => { if (gripAt !== null) resizeGraph(innerWidth - e.clientX + gripAt, false); });
  const gripEnd = () => { if (gripAt !== null) { gripAt = null; resizeGraph(graphWidth, true); } };
  grip.addEventListener('pointerup', gripEnd);
  grip.addEventListener('pointercancel', gripEnd);
  grip.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: 24, ArrowRight: -24 }[e.key];
    if (step) { e.preventDefault(); resizeGraph($('graphPane').offsetWidth + step, true); }
  });
  $('graphAll').addEventListener('click', () => { if (sideShown) sideNear = false; else graphNear = null; renderGraph(); });
  $('graphNear').addEventListener('click', () => { if (sideShown) sideNear = true; else graphNear = graph.state().selected || graphFrom; renderGraph(); });
  $('graphShow').addEventListener('click', () => showGraphMenu($('graphMenu').hidden));
  $('graphDepth').addEventListener('input', (e) => setGraphShow({ depth: Number(e.target.value) }));
  $('graphArrows').addEventListener('change', (e) => { setGraphShow({ arrows: e.target.checked }); });
  $('graphMissing').addEventListener('change', (e) => setGraphShow({ missing: e.target.checked }));
  $('graphLonely').addEventListener('change', (e) => setGraphShow({ lonely: e.target.checked }));
  document.addEventListener('pointerdown', (e) => {
    if (!$('graphMenu').hidden && !e.target.closest('#graphMenu, #graphShow')) showGraphMenu(false);
  });
  // Først menuen, så grafen: Escape må ikke lukke begge på én gang.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || $('graphMenu').hidden) return;
    e.preventDefault();
    const inside = $('graphMenu').contains(document.activeElement);
    showGraphMenu(false);
    if (inside) $('graphShow').focus();
  });
  $('graphSections').addEventListener('click', (e) => {
    const b = e.target.closest('[data-section]');
    if (!b) return;
    if (!graphOff.delete(b.dataset.section)) graphOff.add(b.dataset.section);
    renderGraph();
  });
  $('graphIn').addEventListener('click', () => graph.zoom(1.4));
  $('graphOut').addEventListener('click', () => graph.zoom(1 / 1.4));
  $('graphFit').addEventListener('click', () => graph.all());
  $('graphOpen').addEventListener('click', () => openNode(graphDrawn.nodes.find((n) => n.id === graph.state().selected)));
  $('sectionName').addEventListener('change', () => renameSection(sectionFilter));
  $('sectionName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
  $('deleteSection').addEventListener('click', () => deleteSection(sectionFilter));
  $('fab').addEventListener('mousedown', (e) => e.preventDefault());
  $('fab').addEventListener('click', createNote);
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', back));
  document.querySelectorAll('[data-go]').forEach((b) =>
    b.addEventListener('click', () => go(b.dataset.go)));
  $('emptyTrash').addEventListener('click', emptyTrash);
  $('trashPane').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const row = b.closest('li');
    const note = notes.find((n) => n.id === row.dataset.id);
    if (b.dataset.act === 'open') { openNote(note.id); setView('note'); go('detail'); return; }
    if (b.dataset.act === 'unarchive') { setArchived(note, false).then(() => { renderTrash(); renderNoteList(); }); return; }
    if (b.dataset.act === 'trash') { moveToTrash('notes', note).then(renderTrash); return; }
    if (b.dataset.act === 'restore') restoreItem(row.dataset.store, row.dataset.id);
    else purgeItem(row.dataset.store, row.dataset.id);
  });
  $('notesNav').addEventListener('click', () => { sectionFilter = null; setView('notes'); go('list'); });
  mobile.addEventListener('change', renderNoteList);
  // Sidepanelet viser noterne med titler; et klik åbner noten alene.
  for (const [id, alone] of [['noteList', false], ['sideNotes', true]]) {
    $(id).addEventListener('click', (e) => onNoteListClick(e, alone));
    makeSortable($(id), 'li[data-id], li[data-sid]', noteListTargets, (el) => (el.dataset.sid ? dropSection(el) : dropNote(el)));
  }
  $('listNav').addEventListener('click', (e) => {
    // Afkrydsning i en udfoldet liste gør opgaven færdig; den forsvinder så fra menuen.
    const peekTask = e.target.closest('.list-peek li[data-task-id]');
    if (peekTask) {
      if (e.target.matches('input[type=checkbox]')) updateTask(peekTask.dataset.taskId, { done: true });
      else if (e.target.closest('.remind')) { askPermissionForPush(); openReminderPicker(peekTask.dataset.taskId); }
      else { openList(peekTask.closest('.list-peek').previousElementSibling.dataset.listId); go('detail'); }
      return;
    }
    const b = e.target.closest('[data-list-id]');
    if (!b) return;
    if (e.target.closest('.chev')) togglePeek(b.dataset.listId); // pilen folder kun ud/sammen
    else { openList(b.dataset.listId); go('detail'); }
  });
  $('newList').addEventListener('click', createList);
  makeSortable($('listNav'), '[data-list-id]', () => [...$('listNav').querySelectorAll('[data-list-id]')], dropList);
  $('deleteList').addEventListener('click', deleteList);
  $('listName').addEventListener('change', renameList);
  $('listName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('taskInput').focus(); }
  });


  editor.addEventListener('input', () => { clearHits(); unlinkBroken(); scheduleSave(); onTyped(); });
  document.addEventListener('selectionchange', () => { if (linkMenu?.mode === 'type') onTyped(); });
  $('noteScroll').addEventListener('scroll', () => { if (linkMenu?.mode === 'type') onTyped(); else if (linkMenu) closeLinkMenu(); });
  // På touch må et tryk på et link ikke åbne tastaturet.
  editor.addEventListener('mousedown', (e) => { if (mobile.matches && e.target.closest('a.note-link')) e.preventDefault(); });
  $('linkItems').addEventListener('mousedown', (e) => e.preventDefault());
  $('linkItems').addEventListener('click', (e) => { const b = e.target.closest('[data-at]'); if (b) chooseLink(Number(b.dataset.at)); });
  $('linkQuery').addEventListener('input', (e) => openLinkMenu({ ...linkMenu, query: e.target.value }));
  $('linkQuery').addEventListener('keydown', onLinkKey);
  document.addEventListener('pointerdown', (e) => {
    if (linkMenu && !e.target.closest(linkMenu.mode === 'type' ? '#linkMenu, #editor' : '#linkMenu')) closeLinkMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && linkMenu?.mode === 'follow') closeLinkMenu(); });
  $('mentionsList').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) visitNote(b.dataset.id); });
  // Et tryk på et link åbner noten eller adressen i browseren.
  editor.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || !editor.contains(a)) return;
    e.preventDefault();
    if (a.classList.contains('note-link')) { followLink(a); return; }
    window.open(a.href, '_blank', 'noopener');
  });
  // Indsæt altid som ren tekst, så kun de tilladte formater findes i noterne.
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const html = pasteHtml(e.clipboardData.getData('text/html'), e.clipboardData.getData('text/plain'));
    if (html) document.execCommand('insertHTML', false, withEndMark(html));
    fixNestedBlocks();
    caretToEndMark();
    scheduleSave();
  });
  document.addEventListener('selectionchange', updateToolbar);

  // Knapper beholder markeringen i editoren (mousedown i stedet for click).
  document.querySelectorAll('[data-cmd]').forEach((b) =>
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      document.execCommand(b.dataset.cmd);
      scheduleSave();
      updateToolbar();
    }));
  $('blockStyle').addEventListener('change', (e) => setBlock(e.target.value));
  editor.addEventListener('keydown', onEditorKeydown);
  const tap = (el, fn) => el.addEventListener('mousedown', (e) => { e.preventDefault(); fn(e); });
  tap($('indent'), () => indent(false));
  tap($('outdent'), () => indent(true));
  tap($('insertLink'), insertLink);
  tap($('insertTable'), insertTable);
  document.querySelectorAll('[data-table]').forEach((b) => tap(b, () => tableAction(b.dataset.table)));

  // Mobil: formateringen ligger i en linje lige over tastaturet, mens man skriver.
  const placeFormatBar = () => {
    if (mobile.matches) $('noteScroll').after($('formatBar'));
    else $('toolbar').querySelector('.back-btn').after($('formatBar'));
    fitFormatBar();
  };
  placeFormatBar();
  mobile.addEventListener('change', placeFormatBar);
  // Bredden ændrer sig med vinduet, grafen, notelisten og tilbageknappen.
  const fitting = new ResizeObserver(fitFormatBar);
  fitting.observe($('toolbar'));
  fitting.observe($('toolbar').querySelector('.back-btn'));
  document.fonts.ready.then(fitFormatBar);
  $('formatMore').addEventListener('mousedown', (e) => e.preventDefault());
  $('formatMore').addEventListener('click', () => showFormatMenu($('formatMenu').hidden));
  $('formatMenu').addEventListener('mousedown', (e) => {
    if (e.target.closest('select')) return;
    e.preventDefault();
    if (e.target.closest('button')) showFormatMenu(false);
  });
  $('formatMenu').addEventListener('change', () => showFormatMenu(false));
  document.addEventListener('pointerdown', (e) => {
    if (!$('formatMenu').hidden && !e.target.closest('#formatMenu, #formatMore')) showFormatMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || $('formatMenu').hidden) return;
    e.preventDefault();
    showFormatMenu(false);
  });
  const editingCheck = () => setTimeout(() => {
    const a = document.activeElement;
    document.body.classList.toggle('editing', a === editor || a === $('linkQuery') || $('formatBar').contains(a));
  });
  document.addEventListener('focusin', editingCheck);
  document.addEventListener('focusout', editingCheck);
  // Uden understøttelse af interactive-widget (fx iOS) følger højden det synlige område.
  if (window.visualViewport) {
    const fit = () => document.documentElement.style.setProperty('--vvh', `${visualViewport.height}px`);
    visualViewport.addEventListener('resize', fit);
    fit();
  }

  // Genveje: ⌘K og ⇧⌘F søgning, ⌘⌥0 normal, ⌘⌥1–4 overskrifter, ⌃⌥N ny note, ⌃⌥O ny opgave, ⌃⌥T seneste opgaveliste.
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.altKey && /^Digit[0-4]$/.test(e.code) && document.activeElement === editor) {
      e.preventDefault();
      const n = e.code.slice(-1);
      setBlock(n === '0' ? 'p' : `h${n}`);
    } else if (mod && !e.altKey && (e.shiftKey ? e.code === 'KeyF' : e.key.toLowerCase() === 'k')) {
      const other = document.querySelector('dialog[open]:not(#searchDialog)');
      if (!other) { e.preventDefault(); openSearch(); }
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyN') {
      e.preventDefault(); createNote();
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyO') {
      e.preventDefault(); openTaskDialog();
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyT') {
      e.preventDefault(); if (currentListId) setView('tasks');
    }
  });

  $('taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('taskInput').value.trim();
    if (!text || !currentListId) return;
    $('taskInput').value = '';
    await addTask(text, currentListId);
  });

  $('clearDone').addEventListener('click', clearDone);
  if (!FIELD_SIZING) {
    $('doneSection').addEventListener('toggle', () => fitTaskFields($('doneTasks')));
    addEventListener('resize', () => { fitTaskFields($('openTasks')); fitTaskFields($('doneTasks')); });
  }
  const taskPane = $('tasksPane');
  taskPane.addEventListener('change', (e) => {
    const id = e.target.closest('li')?.dataset.id;
    if (!id) return;
    if (e.target.type === 'checkbox') updateTask(id, { done: e.target.checked });
    else if (e.target.classList.contains('task-text')) {
      const text = e.target.value.trim();
      // En tom tekst sletter ikke opgaven; den gamle tekst sættes tilbage.
      // Ingen ny tegning af listen, så fokus kan gå videre til detaljerne.
      if (text) updateTask(id, { text }, { rerender: false });
      else e.target.value = tasks.find((t) => t.id === id)?.text ?? '';
    } else if (e.target.classList.contains('details')) {
      updateTask(id, { details: e.target.value.replace(/\s+$/, '') }, { rerender: false });
    }
  });
  // Link-ikonet følger med, mens man skriver.
  taskPane.addEventListener('input', (e) => {
    const li = e.target.closest('.task-list li');
    const b = li?.querySelector('.link');
    // En opgave er én linje: linjeskift, fx fra en indsat tekst, bliver til mellemrum.
    if (e.target.classList?.contains('task-text') && /[\r\n]/.test(e.target.value)) {
      const at = e.target.selectionStart;
      e.target.value = e.target.value.replace(/\r?\n/g, ' ');
      e.target.setSelectionRange(at, at);
    }
    if (e.target.tagName === 'TEXTAREA') fitTextarea(e.target);
    if (b) updateTaskLink(b, li.querySelector('.task-text').value, li.querySelector('.details').value);
  });
  taskPane.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('task-text')) { e.preventDefault(); e.target.blur(); }
  });
  taskPane.addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (e.target.closest('.link')) {
      window.open(e.target.closest('.link').dataset.href, '_blank', 'noopener');
    } else if (e.target.closest('.remind')) {
      askPermissionForPush();
      openReminderPicker(li.dataset.id);
    } else if (e.target.closest('.move')) {
      const b = e.target.closest('.move');
      if (!b.classList.contains('disabled')) openMoveMenu(li.dataset.id, b);
    }
  });
  // Et tryk på opgavens tekst viser feltet til detaljer lige under.
  taskPane.addEventListener('focusin', (e) => {
    if (!e.target.classList.contains('task-text')) return;
    const d = e.target.closest('li').querySelector('.details');
    if (d) { d.hidden = false; fitTextarea(d); }
  });
  // Tomme detaljer skjules igen, når fokus forlader opgaven (ikke når det går fra tekst til detaljer).
  taskPane.addEventListener('focusout', (e) => {
    const li = e.target.closest?.('.task-list li');
    if (!li || li.contains(e.relatedTarget)) return;
    const d = li.querySelector('.details');
    if (d && !d.value.trim()) d.hidden = true;
  });
  // Ændringer fra mappen eller skyen, der ventede på, at man holdt op med at skrive. Lidt senere,
  // så et klik, der flyttede fokus, når frem først.
  taskPane.addEventListener('focusout', () => {
    if (tasksStale) setTimeout(() => { if (tasksStale) scheduleRerender(); }, 400);
  });
}

/* ---------- Sync ----------
 * sync.js (Firebase) bruger nineApp til at læse lokale poster og aflevere
 * poster fra andre enheder. Den nyeste ændring (updatedAt) vinder. */
let rerenderTimer = null;
let tasksStale = false; // opgaverne er ændret udefra, mens der blev skrevet i dem; tegnes bagefter

async function applyRemote(store, rec) {
  const arr = STORES[store]();
  const local = arr.find((r) => r.id === rec.id);
  if (local && local.updatedAt >= rec.updatedAt) return false;
  let target = rec;
  if (local) {
    for (const k of Object.keys(local)) delete local[k];
    target = Object.assign(local, rec);
  } else arr.push(rec);
  await putLocal(store, target);
  scheduleRerender();
  askAiSoon();
  window.NineMappe?.changed();
  return true;
}

function scheduleRerender() {
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(rerenderAfterSync, 100);
}

/* Hver enhed har oprettet sin egen standardliste "Opgaver" (på enhedens sprog). Findes
 * der to, og er den ene tom, ryger den tomme i papirkurven. Valget er det samme på alle enheder. */
async function dedupeDefaultLists() {
  const hasTasks = (l) => tasks.some((t) => t.listId === l.id && !t.deleted && !t.trashedAt);
  const dupes = liveLists().filter((l) => txt.all('standardliste').includes(l.name));
  if (dupes.length < 2) return;
  const empty = dupes.filter((l) => !hasTasks(l)).sort((a, b) => (a.id < b.id ? 1 : -1));
  // Mindst én "Opgaver" bliver: er alle tomme, beholdes den med det mindste id.
  const remove = empty.length === dupes.length ? empty.slice(0, -1) : empty;
  for (const l of remove) await moveToTrash('lists', l);
}

// Editoren har fokus i et vindue, der selv har fokus (se busyId).
// Feltet på linklisten hører med: man er midt i at sætte et link ind i noten.
const editorFocused = () => document.hasFocus() && (document.activeElement === editor || document.activeElement === $('linkQuery'));

// Markørens plads som antal tegn fra editorens start, eller null, når den ikke står i editoren.
function caretOffset() {
  const sel = getSelection();
  if (document.activeElement !== editor || !sel.rangeCount || !editor.contains(sel.focusNode)) return null;
  return textOffset(sel.focusNode, sel.focusOffset);
}
function textOffset(node, offset) {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.setEnd(node, offset);
  return range.toString().length;
}
// Stedet, hvor tegn nummer offset står. next: på grænsen mellem to tekststykker vælges det sidste.
function pointAt(offset, next) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let left = offset, last = null;
  for (let n; (n = walker.nextNode()); left -= n.length) {
    last = n;
    if (next ? left < n.length : left <= n.length) break;
  }
  return last ? [last, Math.min(left, last.length)] : [editor, 0];
}
function placeCaretAt(offset) { getSelection().collapse(...pointAt(offset, false)); }

// Den åbne note opdateres kun, når der ikke bliver skrevet i den. Samme regel som busyId, så en
// rettelse fra mappen, der er kommet ind, mens vinduet var uden fokus, også vises i editoren.
// force: noten er rettet her i appen (links til en ny titel) og skal vises, også med markøren i den.
function refreshOpenNote(force = false) {
  if (force !== true && (editorFocused() || pendingNote)) return;
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  // En arkiveret note, der er åbnet fra arkivet, bliver stående.
  if (note.deleted || note.trashedAt) { openNote(liveNotes()[0]?.id ?? null); return; }
  const html = cleanHtml(note.html);
  // Står markøren i editoren, mens vinduet er uden fokus, bliver den på samme plads i teksten.
  const caret = html !== cleanHtml(editor.innerHTML) ? caretOffset() : null;
  if (html !== cleanHtml(editor.innerHTML)) { editor.innerHTML = html; fixNestedBlocks(); }
  linkifyEditor();
  if (caret !== null) placeCaretAt(caret);
  updatePinButton();
}

async function rerenderAfterSync() {
  await dedupeDefaultLists();
  await readFileNames();
  if (!liveLists().some((l) => l.id === currentListId)) currentListId = liveLists()[0]?.id ?? null;
  renderNoteList();
  renderLists();
  refreshOpenNote();
  renderMentions();
  const busy = document.activeElement;
  const typingInTasks = busy && busy.id !== 'taskInput' && $('tasksPane').contains(busy) && /^(INPUT|TEXTAREA)$/.test(busy.tagName);
  if (view === 'tasks' && !typingInTasks) renderTasks();
  tasksStale = view === 'tasks' && !!typingInTasks;
  if (view === 'reminders') renderReminders();
  if (view === 'trash') renderTrash();
}

/* ---------- Mappe på computeren ----------
 * Det, mappe-browser.js og Mappe.sync (mappe.js) bruger. Se kontrakten over sync i mappe.js. */
const changedError = (id) => Object.assign(new Error(`Ændret undervejs: ${id}`), { code: 'changed' });

// Noten, brugeren skriver i: den åbne note, når editoren har fokus, eller når en gemning venter.
// Er brugeren skiftet til et andet program (fx Obsidian), er vinduet uden fokus, selv om
// editoren stadig er document.activeElement; så kan en rettelse udefra komme ind.
const busyId = () => (editorFocused() || pendingNote ? currentId : null);
const isBusy = (id) => id === busyId() || id === pendingNote?.id;

const folderApp = {
  notes: async () => notes,
  sections: async () => sections,

  /* En ny note (uden id) eller en rettelse af en eksisterende fra en fil. Kun felterne i
   * handlingen ændres. Er noten rettet, siden sync kiggede (baseUpdatedAt), eller skriver
   * brugeren i den, ændres intet, og sync prøver igen senere. */
  async importNote(a) {
    if (!a.id) {
      const note = newRecord({
        html: a.html, by: 'ai', aiEdit: true, // en fil, 9Notes ikke selv har lavet, regnes som AI's
        ...(a.aiLinks ? { aiLinks: a.aiLinks } : {}),
        ...(a.frontmatter ? { frontmatter: a.frontmatter } : {}),
        ...(a.sectionId ? { sectionId: a.sectionId } : {}),
        ...(a.archived ? { archivedAt: a.updatedAt } : {}),
        order: a.order, createdAt: a.createdAt, updatedAt: a.updatedAt,
      });
      notes.push(note);
      await save('notes', note);
      scheduleRerender();
      return note.id;
    }
    const note = notes.find((n) => n.id === a.id);
    if (!note || isBusy(a.id) || (a.baseUpdatedAt !== undefined && note.updatedAt !== a.baseUpdatedAt)) throw changedError(a.id);
    const fields = { html: a.html, order: a.order, updatedAt: a.updatedAt };
    if (a.frontmatter || note.frontmatter !== undefined) fields.frontmatter = a.frontmatter ?? null;
    // I arkivet beholder noten sin sektion (som i planen), så den kommer samme sted hen igen.
    const sectionId = a.archived ? note.sectionId ?? null : a.sectionId ?? null;
    if ((note.sectionId ?? null) !== sectionId) fields.sectionId = sectionId;
    if (a.archived && !note.archivedAt) fields.archivedAt = a.updatedAt;
    if (!a.archived && note.archivedAt) fields.archivedAt = null;
    Object.assign(note, fields);
    if (note.id === currentId) refreshOpenNote();
    await save('notes', note);
    scheduleRerender();
    return note.id;
  },

  // AI's links fra filen, også til en låst note. Teksten og pladsen på listen er de samme.
  async setAiLinks(id, aiLinks, { baseUpdatedAt, updatedAt }) {
    const note = notes.find((n) => n.id === id);
    if (!note || isBusy(id) || note.updatedAt !== baseUpdatedAt) throw changedError(id);
    Object.assign(note, { aiLinks, order: noteOrder(note), updatedAt });
    await save('notes', note);
    scheduleRerender();
  },

  // Filens udgave af en låst note: den kommer ikke ind i noten, men kan findes i papirkurven.
  async keepRejected({ html, frontmatter, now }) {
    const note = newRecord({ html, by: 'ai', aiEdit: true, trashedAt: now, ...(frontmatter ? { frontmatter } : {}) });
    notes.push(note);
    await save('notes', note);
    scheduleRerender();
  },

  async trashNote(id, baseUpdatedAt) {
    const note = notes.find((n) => n.id === id);
    if (!note || note.deleted || note.trashedAt) return;
    if (isBusy(id) || (baseUpdatedAt !== undefined && note.updatedAt !== baseUpdatedAt)) throw changedError(id);
    await moveToTrash('notes', note);
    if (id === currentId) refreshOpenNote();
    scheduleRerender();
  },

  async createSection(folder) {
    const last = liveSections().at(-1);
    const s = newRecord({ name: folder, order: last ? sectionOrder(last) + 1000 : Date.now() });
    sections.push(s);
    await save('sections', s);
    scheduleRerender();
    return s.id;
  },

  async renameSection(id, folder) {
    const s = sections.find((x) => x.id === id);
    if (!s) throw changedError(id);
    Object.assign(s, { name: folder, updatedAt: Date.now() });
    await save('sections', s);
    scheduleRerender();
  },
};

// Det, Opgaver.sync (opgaver.js) bruger. Se kontrakten over sync dér.
const listApp = {
  lists: async () => lists,
  tasks: async () => tasks,

  async createList({ name, now }) {
    const last = liveLists().at(-1);
    const list = newRecord({ name, createdAt: Math.max(now, last ? listOrder(last) + 1 : 0), updatedAt: now });
    lists.push(list);
    await save('lists', list);
    scheduleRerender();
    return list.id;
  },

  async createTasks(listId, creates) {
    const added = creates.map((c) => newRecord({ ...c, listId }));
    tasks.push(...added);
    for (const t of added) await save('tasks', t);
    scheduleRerender();
    return added.map((t) => t.id);
  },
};

// Navne, når en mappe vælges. Arkiv og Opgaver ændres ikke bagefter (se mappe-browser.js).
function folderDefaults() {
  const en = document.documentElement.lang === 'en';
  return { lang: en ? 'en' : 'da', archive: txt('mappe_arkiv'), tasks: txt('mappe_opgaver'), fallback: txt('ny_note'), sectionFallback: txt('mappe_sektion'), listFallback: txt('ny_liste'), conflict: en ? 'conflict' : 'konflikt', rejected: en ? 'not saved' : 'ikke gemt' };
}

// De lagre, der kun findes på denne computer ('files' og 'settings').
const local = {
  getAll,
  get: (store, key) => run(store, 'readonly', (s) => s.get(key)),
  put: putLocal,
  delete: (store, key) => run(store, 'readwrite', (s) => s.delete(key)),
  clear: (store) => run(store, 'readwrite', (s) => s.clear()),
  // Fletter felterne ind i posten i én transaktion, så andre ændringer imens ikke går tabt.
  merge: (store, key, patch) => run(store, 'readwrite', (s) => {
    const r = s.get(key);
    r.onsuccess = () => s.put({ ...(r.result || { [s.keyPath]: key }), ...patch });
  }),
};

window.nineApp = { getAll, applyRemote, folderApp, listApp, busyId, folderDefaults, aiChosen, local };

/* ---------- Mappe på computeren: menupunkt, vindue og banner ----------
 * Vinduet har tre tilstande: ingen mappe valgt, valgt før start og forbundet. Det, der vises,
 * kommer fra NineMappe.status(), for connect, setExcluded og disconnect udføres måske af et
 * andet vindue (det med låsen), og at kaldet er færdigt, betyder ikke, at mappen er forbundet. */
let folderChoice = null; // { handle, sameAsBefore, fileCount, tasks, listFiles, lists, excluded: Set } mellem valg og Start
let folderStartedName = ''; // mappens navn, til vinduet med låsen har svaret
let folderStartedAt = 0; // tidspunktet for Start; indtil en kørsel er færdig derefter, gemmes der
let folderAsking = false;
const folderDeclined = new Set(); // ventende fjernelser, brugeren har sagt nej til i denne session

const folderSettings = async () => (await local.get('settings', 'mappe')) || {};

// Sikkerhedskopi af alt (også papirkurv, arkiv og slettede poster) som JSON i Overførsler.
async function downloadBackup() {
  const [n, t, l, s] = await Promise.all(['notes', 'tasks', 'lists', 'sections'].map(getAll));
  const data = JSON.stringify({ app: '9Notes', createdAt: new Date().toISOString(), notes: n, tasks: t, lists: l, sections: s }, null, 1);
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `9Notes-sikkerhedskopi-${day}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Antal noter, der får en fil: ikke i papirkurven, med en titel og ikke i en sektion, der er holdt ude.
function folderNoteCount(excluded) {
  const live = new Set(liveSections().map((s) => s.id));
  return notes.filter((n) => !n.deleted && !n.trashedAt && Md.title(n.html)
    && !(live.has(n.sectionId) && excluded.has(n.sectionId))).length;
}

const folderSaveText = (excluded) => {
  const n = folderNoteCount(excluded);
  return txt.count('mappe_vil_gemme', n, { antal: n });
};

// Afkrydsningsfelter for sektionerne. onToggle(id, checked, box) bestemmer, hvad der sker.
function renderFolderSections(box, excluded, onToggle) {
  box.replaceChildren();
  const secs = liveSections();
  box.hidden = !secs.length;
  if (!secs.length) return;
  const head = Object.assign(document.createElement('div'), { className: 'remind-label', textContent: txt('mappe_sektioner') });
  const list = Object.assign(document.createElement('div'), { className: 'folder-sections' });
  for (const s of secs) {
    const label = document.createElement('label');
    const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !excluded.has(s.id) });
    cb.addEventListener('change', () => onToggle(s, cb.checked, cb));
    label.append(cb, document.createTextNode(s.name));
    list.append(label);
  }
  box.append(head, list);
}

// Fluebenet, der bestemmer, om opgavelisterne er med. tasks er navnet på deres mappe.
function renderFolderLists(box, tasks, checked, onToggle) {
  renderFolderCheck(box, txt('mappe_lister', { navn: tasks }), checked, onToggle);
}

function renderFolderCheck(box, text, checked, onToggle) {
  const label = document.createElement('label');
  const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked });
  cb.addEventListener('change', () => onToggle(cb.checked, cb));
  label.append(cb, document.createTextNode(text));
  const row = Object.assign(document.createElement('div'), { className: 'folder-sections' });
  row.append(label);
  box.replaceChildren(row);
}

/* Vejledningen til AI i CLAUDE.md og AGENTS.md. Findes en af filerne i forvejen, spørges der, før
 * 9Notes føjer noget til den. */
async function toggleFolderGuide(on, cb) {
  try {
    if (on) {
      const files = await window.NineMappe.guideFiles();
      const filer = files.join(', ');
      if (filer && !await ask(txt('vejl_findes_spoerg', { filer }), { okKey: 'vejl_tilfoej' })) { cb.checked = false; return; }
    }
    await window.NineMappe.setGuide(on);
    renderFolderDialog();
  } catch (e) {
    cb.checked = !on;
    folderError(e);
  }
}

function renderFolderGuide(on, states) {
  renderFolderCheck($('folderGuide'), txt('vejl_mappe'), on, toggleFolderGuide);
  const named = (state) => Object.keys(states).filter((f) => states[f] === state).join(', ');
  const edited = named('edited'), failed = named('error');
  $('folderGuideProblem').textContent = [edited && txt('vejl_rettet', { filer: edited }), failed && txt('vejl_fejl', { filer: failed })].filter(Boolean).join(' ');
  $('folderGuideProblem').hidden = !on || !(edited || failed);
}

// Vinduet før Start: hvad der sker med opgavelisterne.
function renderFolderListPlan(c) {
  const n = liveLists().length;
  $('folderWillSaveLists').textContent = txt.count('mappe_vil_gemme_lister', n, { antal: n, navn: c.tasks });
  $('folderWillSaveLists').hidden = !c.lists || !n;
  $('folderWillFetchLists').textContent = txt.count('mappe_vil_hente_lister', c.listFiles, { antal: c.listFiles, navn: c.tasks });
  $('folderWillFetchLists').hidden = !c.lists || !c.listFiles;
  $('folderListsNote').textContent = txt.count('mappe_lister_findes', c.listFiles, { antal: c.listFiles, navn: c.tasks });
  $('folderListsNote').hidden = c.lists || !c.listFiles;
}

// Listerne slås til eller fra, mens mappen er forbundet. Før de tages med, siges der ja, og en
// sikkerhedskopi hentes ned, som når mappen vælges.
async function toggleFolderLists(on, cb, tasks) {
  try {
    if (on) {
      const n = await window.NineMappe.newListFiles();
      const text = [txt('mappe_lister_til_spoerg', { navn: tasks }), n ? txt.count('mappe_vil_blive_lister', n, { antal: n, navn: tasks }) : ''].filter(Boolean).join(' ');
      if (!await ask(text, { okKey: 'mappe_start' })) { cb.checked = false; return; }
      await downloadBackup();
    } else if (!await ask(txt('mappe_lister_fra_spoerg', { navn: tasks }), { okKey: 'mappe_lister_stop' })) {
      cb.checked = true;
      return;
    }
    await window.NineMappe.setLists(on);
  } catch (e) {
    cb.checked = !on;
    folderError(e);
  }
}

async function renderFolderDialog() {
  const st = window.NineMappe.status();
  const connected = st.state !== 'off' || !!folderStartedAt;
  $('folderIntro').hidden = !!folderChoice || connected;
  $('folderReady').hidden = !folderChoice;
  $('folderConnected').hidden = !!folderChoice || !connected;
  if (folderChoice) {
    const c = folderChoice;
    $('folderReadyText').textContent = txt.count('mappe_klar', c.fileCount + c.listFiles, { navn: c.handle.name, antal: c.fileCount + c.listFiles });
    $('folderWillSave').textContent = folderSaveText(c.excluded);
    $('folderWillFetch').textContent = txt.count('mappe_vil_hente', c.fileCount, { antal: c.fileCount });
    $('folderWillFetch').hidden = !c.fileCount;
    renderFolderSections($('folderReadySections'), c.excluded, (s, on) => {
      if (on) c.excluded.delete(s.id); else c.excluded.add(s.id);
      $('folderWillSave').textContent = folderSaveText(c.excluded);
    });
    renderFolderLists($('folderReadyLists'), c.tasks, c.lists, (on) => { c.lists = on; renderFolderListPlan(c); });
    renderFolderListPlan(c);
    return;
  }
  if (!connected) return;
  renderFolderStatus(st);

  // Filer, der er sprunget over: for store, ikke UTF-8 eller ikke til at læse lige nu. "Vis" folder
  // stierne ud.
  const skipped = $('folderSkipped');
  const open = new Set([...skipped.querySelectorAll('details[open]')].map((d) => d.dataset.reason));
  skipped.replaceChildren();
  const skipText = {
    size: (n) => txt.count('mappe_for_store', n, { antal: n }),
    encoding: (n) => txt.count('mappe_ikke_utf8', n, { antal: n }),
    unreadable: (n) => txt.count('mappe_ulaest', n, { antal: n }),
  };
  for (const [reason, text] of Object.entries(skipText)) {
    const paths = st.skipped.filter((p) => (st.skippedReasons[p] || 'size') === reason);
    if (!paths.length) continue;
    const det = Object.assign(document.createElement('details'), { className: 'folder-skipped', open: open.has(reason) });
    det.dataset.reason = reason;
    const sum = document.createElement('summary');
    sum.append(`${text(paths.length)} `, Object.assign(document.createElement('span'), { className: 'folder-show', textContent: txt('mappe_vis') }));
    const ul = document.createElement('ul');
    for (const p of paths) ul.append(Object.assign(document.createElement('li'), { textContent: p }));
    det.append(sum, ul);
    skipped.append(det);
  }

  const settings = await folderSettings();
  const tasksName = settings.tasks || folderDefaults().tasks;
  renderFolderLists($('folderLists'), tasksName, !!settings.lists, (on, cb) => toggleFolderLists(on, cb, tasksName));
  renderFolderGuide(!!settings.guide?.on, st.guide || {});
  const excluded = new Set(settings.excluded || []);
  renderFolderSections($('folderSections'), excluded, async (s, on, cb) => {
    if (!on && !await ask(txt('mappe_fjern_sektion_spoerg', { navn: s.name }), { okKey: 'mappe_fjern', danger: true })) {
      cb.checked = true;
      return;
    }
    const now = new Set((await folderSettings()).excluded || []);
    if (on) now.delete(s.id); else now.add(s.id);
    try { await window.NineMappe.setExcluded([...now]); } catch (e) { cb.checked = !on; folderError(e); }
  });
}

// Linjen med status i det forbundne vindue, og problemet, hvis der er et.
function renderFolderStatus(st) {
  // Den første gemning efter Start: vent på en kørsel, der er færdig efter Start.
  // "Gemmer…" kun, mens mappen virker, og den første kørsel (efter Start) ikke er færdig.
  // Ved manglende adgang eller fejl står kun navnet; problemlinjen nedenfor siger resten.
  const saving = st.state === 'ok' && (folderStartedAt ? !(st.lastSync >= folderStartedAt) : !st.lastSync);
  const folder = (folderStartedAt && folderStartedName) || st.folderName || '';
  const name = `"${folder}"`;
  const time = st.lastSync ? new Date(st.lastSync).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) : '';
  $('folderStatus').textContent = saving ? `${name} · ${st.progress ? txt('mappe_gemmer_antal', { antal: st.progress.done, alle: st.progress.total }) : txt('mappe_gemmer')}`
    : st.lastSync ? txt.count('mappe_status', st.fileCount, { navn: folder, tid: time, antal: st.fileCount })
    : name;
  const problem = st.state === 'needsPermission' ? txt('mappe_banner_adgang', { navn: folder })
    : st.state === 'error' ? txt('mappe_ikke_laest') : '';
  $('folderProblem').textContent = problem;
  $('folderProblem').title = st.state === 'error' ? st.error || '' : '';
  $('folderProblem').hidden = !problem;
  $('folderGrant').hidden = st.state !== 'needsPermission';
}

const folderError = (e) => ask(e?.code === 'busy' ? txt('mappe_optaget') : txt('mappe_fejl', { fejl: e?.message || String(e) }), { alert: true });

function openFolderDialog() {
  closeMenu();
  folderChoice = null;
  const dlg = $('folderDialog');
  renderFolderDialog();
  if (!dlg.open) dlg.showModal();
  askFolderRemovals(true);
}

// Viser mappevælgeren (skal ske fra et klik) og derefter tilstanden "valgt før start".
async function chooseFolder() {
  let choice;
  try {
    choice = await window.NineMappe.choose();
  } catch (e) {
    if (e?.name !== 'AbortError') folderError(e);
    return;
  }
  const settings = await folderSettings();
  // Samme mappe som før: de sektioner, der var holdt ude, er det stadig.
  const excluded = new Set(settings.handle ? settings.excluded || [] : []);
  folderChoice = { ...choice, excluded };
  renderFolderDialog();
}

// Start: først sikkerhedskopien, så forbindelsen. Fejler kopien, forbindes intet. Knapperne
// slås fra, mens kopien laves, så et dobbeltklik ikke starter to gange. Lukkes vinduet imens
// (Escape), er valget væk (folderChoice), og der forbindes ikke.
async function startFolder() {
  const c = folderChoice;
  if (!c || c.starting) return;
  c.starting = true;
  const buttons = [$('folderStart'), $('folderCancel')];
  for (const b of buttons) b.disabled = true;
  try {
    await downloadBackup();
  } catch (e) {
    ask(txt('mappe_kopi_fejl', { fejl: e?.message || String(e) }), { alert: true });
    return;
  } finally {
    c.starting = false;
    for (const b of buttons) b.disabled = false;
  }
  if (folderChoice !== c || !$('folderDialog').open) return;
  folderChoice = null;
  folderStartedAt = Date.now();
  folderStartedName = c.handle.name;
  renderFolderDialog();
  try {
    await window.NineMappe.connect(c.handle, { excluded: [...c.excluded], lists: c.lists });
  } catch (e) {
    folderStartedAt = 0;
    renderFolderDialog();
    folderError(e);
  }
}

// Banneret øverst, når adgangen til mappen er væk, eller når mappen ikke kunne læses to gange i
// træk (den første fejl kan være forbigående). Knappen giver adgang eller åbner vinduet.
function updateFolderBanner(st) {
  const denied = st.state === 'needsPermission';
  const broken = st.state === 'error' && st.failures > 1;
  if (denied || broken) {
    $('folderBannerText').textContent = txt(denied ? 'mappe_banner_adgang' : 'mappe_banner_fejl', { navn: st.folderName ?? '' });
    $('folderBannerGrant').textContent = txt(denied ? 'mappe_giv_adgang' : 'mappe_vis');
  }
  $('folderBanner').hidden = !(denied || broken);
}

/* Mange filer væk på én gang: spørg, før noterne kommer i papirkurven. Kun i det vindue, man
 * ser, og kun én gang pr. sæt filer; åbnes vinduet Mappe på computeren, spørges der igen. */
async function askFolderRemovals(again = false) {
  const st = window.NineMappe.status();
  if (st.state !== 'confirmRemovals' || folderAsking || document.visibilityState !== 'visible') return;
  const key = [...st.pendingRemovals].sort().join('\n');
  if (folderDeclined.has(key) && !again) return;
  folderAsking = true;
  let askAgain = false;
  try {
    const n = st.pendingRemovals.length;
    const text = txt.count('mappe_mange_vaek', n, { antal: n });
    const yes = await ask(text, { okKey: 'flyt_til_papirkurv', danger: true, focusCancel: true });
    // Svaret gælder kun de filer, spørgsmålet handlede om (listen sendes med, så en fil, der
    // forsvinder bagefter, ikke kommer med i ja'et). Har listen ændret sig, mens boksen
    // stod åben (eller ventede i kø), spørges der igen om den nye.
    const now = window.NineMappe.status();
    const same = now.state === 'confirmRemovals' && [...now.pendingRemovals].sort().join('\n') === key;
    if (!yes) folderDeclined.add(key);
    else if (same) { folderDeclined.delete(key); window.NineMappe.confirmRemovals(st.pendingRemovals); }
    else askAgain = now.state === 'confirmRemovals';
  } finally {
    folderAsking = false;
  }
  if (askAgain) askFolderRemovals(true);
}

function onFolderStatus(st) {
  if (folderStartedAt && st.state !== 'off' && (st.state !== 'ok' || st.lastSync >= folderStartedAt)) folderStartedAt = 0;
  updateFolderBanner(st);
  // Fremdriften ændrer kun statuslinjen, så resten af vinduet ikke tegnes om hele tiden.
  if (st.progress && !$('folderConnected').hidden) { renderFolderStatus(st); return; }
  if ($('folderDialog').open) renderFolderDialog();
  askFolderRemovals();
}

function wireFolder() {
  const M = window.NineMappe;
  if (!M) return;
  $('folderNav').addEventListener('click', openFolderDialog);
  $('folderChoose').addEventListener('click', chooseFolder);
  $('folderChange').addEventListener('click', chooseFolder);
  $('folderStart').addEventListener('click', startFolder);
  $('folderCancel').addEventListener('click', () => { folderChoice = null; renderFolderDialog(); if (M.status().state === 'off') $('folderDialog').close(); });
  $('folderDisconnect').addEventListener('click', async () => {
    try { await M.disconnect(); } catch (e) { folderError(e); }
  });
  const grant = () => M.grant().catch(folderError);
  $('folderGrant').addEventListener('click', grant);
  $('folderBannerGrant').addEventListener('click', () => (M.status().state === 'needsPermission' ? grant() : openFolderDialog()));
  $('folderDialog').addEventListener('close', () => { folderChoice = null; });
  // Et klik på baggrunden (uden for boksen, ikke på dens kant) lukker vinduet.
  $('folderDialog').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (e.target === e.currentTarget && outside) e.currentTarget.close();
  });
  document.addEventListener('visibilitychange', () => askFolderRemovals());
  M.onStatus(onFolderStatus);
  onFolderStatus(M.status());
}

/* ---------- Opdateringsbesked ----------
 * Et fingeraftryk af appens filer gemmes. Er det ændret siden sidste start,
 * vises en diskret besked, der forsvinder ved første klik eller tastetryk. */
let loadedVersion = null;

async function fingerprint(cacheMode) {
  const files = ['index.html', 'app.js', 'style.css', 'sprog.js', 'links.js', 'md.js', 'net.js', 'ai.js', 'vejledning.js', 'soeg.js', 'graf.js', 'mappe.js', 'opgaver.js', 'mappe-browser.js', 'krypto.js', 'laas.js', 'qr.js', 'fortrolighed.js', 'sync.js', 'tekster.csv'];
  const texts = await Promise.all(files.map((f) =>
    fetch(f, { cache: cacheMode }).then((r) => {
      if (!r.ok) throw new Error(`${f}: ${r.status}`);
      return r.text();
    })));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\0')));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* Et app-vindue står ofte åbent i dagevis. Når brugeren forlader vinduet,
 * tjekkes serveren; er der en ny version, genindlæses appen i baggrunden. */
let lastUpdateCheck = 0;
async function reloadIfUpdated() {
  if (!loadedVersion || Date.now() - lastUpdateCheck < 60_000) return;
  lastUpdateCheck = Date.now();
  try {
    if (await fingerprint('no-cache') === loadedVersion) return;
    // Et tekstfelt i gang med at blive redigeret ville miste teksten: prøv næste gang.
    if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) { lastUpdateCheck = 0; return; }
    await flushSave();
    location.reload();
  } catch { /* offline: prøv næste gang */ }
}

async function checkForNewVersion() {
  try {
    // force-cache: samme kopi som den, der netop er indlæst.
    const version = await fingerprint('force-cache');
    loadedVersion = version;
    const previous = localStorage.getItem('appVersion');
    localStorage.setItem('appVersion', version);
    if (!previous || previous === version) return;
    const banner = $('updateBanner');
    banner.hidden = false;
    const hide = () => {
      banner.hidden = true;
      ['pointerdown', 'keydown'].forEach((t) => document.removeEventListener(t, hide, true));
    };
    ['pointerdown', 'keydown'].forEach((t) => document.addEventListener(t, hide, true));
  } catch { /* fx offline første gang: ingen besked */ }
}

/* Åbner det skærmbillede, der sidst var åbent. På mobil lægges de mellemliggende
 * skærme i historikken, så Androids tilbage-knap virker som før. */
function restoreLastScreen() {
  let last = {};
  try { last = JSON.parse(localStorage.getItem('lastScreen')) || {}; } catch { /* ingen gemt skærm */ }
  sectionFilter = last.section ?? null;
  const note = liveNotes().find((n) => n.id === last.noteId) || liveNotes()[0];
  openNote(note ? note.id : null);
  history.replaceState({ depth: 0 }, '');
  setScreen('menu');
  if (last.view === 'tasks' && liveLists().some((l) => l.id === currentListId)) setView('tasks');
  else if (['trash', 'archive', 'notes', 'reminders'].includes(last.view) || (last.view === 'overview' && briefing())) setView(last.view);
  else setView('note');
  if (view === 'notes' && (last.screen === 'list' || last.screen === 'detail')) go('list');
  if (last.screen === 'detail' && (note || (view !== 'notes' && view !== 'note'))) go('detail');
}

// Et klik på en påmindelse åbner appen med ?list=<id> (se sw.js).
function openTaskList(listId) {
  if (!liveLists().some((l) => l.id === listId)) return;
  openList(listId);
  go('detail');
}

function openListFromUrl() {
  const id = new URLSearchParams(location.search).get('list');
  if (id === null) return false;
  history.replaceState(history.state, '', './');
  openTaskList(id);
  return true;
}

/* ---------- Start ---------- */
async function start() {
  await loadTexts();
  db = await openDB();
  if (navigator.storage?.persist) navigator.storage.persist();
  [notes, tasks, lists, sections] = await Promise.all(['notes', 'tasks', 'lists', 'sections'].map(getAll));
  await ensureLists();
  await readFileNames();
  wireEvents();
  renderTasks();
  restoreLastScreen();
  wireOverview(!openListFromUrl());
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js');
  }
  checkForNewVersion();
  // Når brugeren forlader noten, kan en ventende rettelse fra mappen komme ind.
  editor.addEventListener('blur', () => { setTimeout(refreshOpenNote, 400); window.NineMappe?.changed(); });
  // Sync er en tilføjelse: fejler indlæsningen (fx offline), virker appen som før.
  import('./sync.js').catch((e) => console.warn('Sync ikke tilgængelig:', e));
  // Mappen på computeren er også en tilføjelse: uden den virker appen som før.
  try { wireFolder(); window.NineMappe?.start(); } catch (e) { console.warn('Mappe ikke tilgængelig:', e); }
  askAiSoon();
  window.addEventListener('blur', reloadIfUpdated);
  // Forlader brugeren vinduet med markøren i noten, er noten ikke længere i brug (se busyId):
  // en afstemning henter en rettelse udefra, uden at brugeren skal komme tilbage først.
  window.addEventListener('blur', () => { if (document.activeElement === editor) window.NineMappe?.changed(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') reloadIfUpdated();
  });
}

start();
