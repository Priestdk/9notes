'use strict';

/* ---------- Lokal database (IndexedDB) ----------
 * Alle poster har id, createdAt, updatedAt og deleted (gravsten i stedet for
 * rigtig sletning), så synkronisering kan tilføjes senere uden datamigrering. */
// Databasens interne navn beholdes, så eksisterende noter ikke forsvinder.
const DB_NAME = 'noter';
const DB_VERSION = 2; // v2: opgavelister ('lists'); opgaver får listId
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const name of ['notes', 'tasks', 'lists']) {
        if (!req.result.objectStoreNames.contains(name)) {
          req.result.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    // Et andet 9Notes-vindue med en ældre version holder databasen åben.
    req.onblocked = () => {
      const banner = $('updateBanner');
      banner.textContent = 'Luk de andre 9Notes-vinduer for at opdatere';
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
// Al gemning går herigennem, så sync.js også får ændringen med.
const save = async (store, obj) => {
  await putLocal(store, obj);
  window.nineSync?.push(store, obj);
};

function newRecord(fields) {
  const now = Date.now();
  return { id: crypto.randomUUID(), createdAt: now, updatedAt: now, deleted: false, ...fields };
}

// Levende poster: hverken slettet permanent (deleted) eller i papirkurven (trashedAt).
const isLive = (r) => !r.deleted && !r.trashedAt;

/* ---------- Tilstand ---------- */
let notes = [];
let tasks = [];
let lists = [];
let currentId = null;
let currentListId = localStorage.getItem('currentList');
let view = 'notes';

const $ = (id) => document.getElementById(id);
const editor = $('editor');

/* ---------- Navigation ---------- */
function setView(v) {
  view = v;
  document.body.classList.toggle('single-view', v !== 'notes');
  $('noteListPane').hidden = v !== 'notes';
  $('editorPane').hidden = v !== 'notes';
  $('tasksPane').hidden = v !== 'tasks';
  $('trashPane').hidden = v !== 'trash';
  $('notesNav').classList.toggle('active', v === 'notes');
  $('trashNav').classList.toggle('active', v === 'trash');
  renderLists();
  // På mobil åbnes tastaturet ikke af sig selv.
  if (v === 'tasks') { renderTasks(); if (!mobile.matches) $('taskInput').focus(); }
  if (v === 'trash') renderTrash();
}

/* ---------- Mobil: én skærm ad gangen ----------
 * Skærmene er 'list' (noteliste), 'menu' (sidebaren) og 'detail' (note, opgaveliste
 * eller papirkurv). På smalle skærme vises kun den aktuelle, og hver ny skærm lægges i
 * browserens historik, så Androids tilbage-knap går et skridt tilbage. */
const mobile = matchMedia('(max-width: 700px)');
let screens = ['list'];

function setScreen(s) {
  if (s === 'list' && view !== 'notes') setView('notes');
  document.body.dataset.screen = s;
}

function go(s) {
  if (!mobile.matches) return;
  if (s === 'list') {
    const depth = screens.length - 1;
    if (depth > 0) history.go(-depth); else setScreen('list');
    return;
  }
  if (screens[screens.length - 1] === s) { setScreen(s); return; }
  screens.push(s);
  history.pushState({ depth: screens.length - 1 }, '');
  setScreen(s);
}

function back() {
  if (screens.length > 1) history.back(); else setScreen('list');
}

window.addEventListener('popstate', (e) => {
  const depth = Math.min(e.state?.depth || 0, screens.length - 1);
  screens.length = depth + 1;
  setScreen(screens[depth]);
});

/* ---------- Opgavelister ---------- */
// Rækkefølgen styres af order; ældre poster uden order bruger tidspunkterne.
const listOrder = (l) => l.order ?? l.createdAt;
const noteOrder = (n) => n.order ?? n.updatedAt;

const liveLists = () =>
  lists.filter(isLive).sort((a, b) => listOrder(a) - listOrder(b));

function renderLists() {
  const nav = $('listNav');
  nav.innerHTML = '';
  for (const l of liveLists()) {
    const open = tasks.filter((t) => t.listId === l.id && isLive(t) && !t.done).length;
    const b = document.createElement('button');
    b.className = 'nav-item' + (view === 'tasks' && l.id === currentListId ? ' active' : '');
    b.dataset.listId = l.id;
    const name = document.createElement('span'); name.className = 'nav-name'; name.textContent = l.name;
    const count = document.createElement('span'); count.className = 'count'; count.textContent = open || '';
    b.append(name, count);
    nav.append(b);
  }
  renderTrashCount();
}

function openList(id) {
  currentListId = id;
  localStorage.setItem('currentList', id);
  setView('tasks');
}

async function createList() {
  const list = newRecord({ name: 'Ny liste' });
  lists.push(list);
  openList(list.id);
  go('detail');
  $('listName').focus();
  $('listName').select();
  await save('lists', list);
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
    const list = newRecord({ name: 'Opgaver' });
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

/* ---------- Noter ---------- */
const liveNotes = () =>
  notes.filter(isLive).sort((a, b) => (!!b.pinned - !!a.pinned) || noteOrder(b) - noteOrder(a));

function textLines(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  div.querySelectorAll('p,h1,h2,h3,h4,li,div,br').forEach((el) => el.after('\n'));
  return div.textContent.split('\n').map((s) => s.trim()).filter(Boolean);
}

function formatDate(ts) {
  return new Date(ts).toLocaleDateString('da-DK', { day: 'numeric', month: 'short', year: 'numeric' });
}

function renderNoteList() {
  const list = $('noteList');
  list.innerHTML = '';
  const items = liveNotes();
  const anyPinned = items.some((n) => n.pinned);
  let lastGroup = null;
  for (const n of items) {
    // Overskrifter vises kun, når der er fastgjorte noter.
    const group = n.pinned ? 'Fastgjort' : 'Noter';
    if (anyPinned && group !== lastGroup) {
      const h = document.createElement('li'); h.className = 'list-group'; h.textContent = group;
      list.append(h);
      lastGroup = group;
    }
    const [title = 'Ny note', ...rest] = textLines(n.html);
    const li = document.createElement('li');
    li.className = n.id === currentId ? 'active' : '';
    li.dataset.id = n.id;
    li.dataset.group = group;
    const t = document.createElement('div'); t.className = 'note-title'; t.textContent = title;
    const s = document.createElement('div'); s.className = 'note-snippet'; s.textContent = rest.join(' ');
    const d = document.createElement('div'); d.className = 'note-date'; d.textContent = formatDate(n.updatedAt);
    li.append(t, s, d);
    list.append(li);
  }
  $('noteCount').textContent = items.length || '';
}

function openNote(id) {
  currentId = id;
  const note = notes.find((n) => n.id === id);
  editor.innerHTML = note ? cleanHtml(note.html) : '';
  editor.hidden = !note;
  updatePinButton();
  $('toolbar').hidden = !note;
  $('emptyEditor').hidden = !!note;
  renderNoteList();
}

async function createNote() {
  const note = newRecord({ html: '<p><br></p>' });
  notes.push(note);
  setView('notes');
  openNote(note.id);
  go('detail');
  focusEditorStart();
  await save('notes', note);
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
  div.querySelectorAll('span, font').forEach((el) => el.replaceWith(...el.childNodes));
  // HTML-parseren lukker selv <p> før lister og overskrifter; tomme rester fjernes.
  div.querySelectorAll('p').forEach((p) => { if (!p.textContent && !p.querySelector('br')) p.remove(); });
  return div.innerHTML;
}

let saveTimer = null;
let pendingNote = null;
function scheduleSave() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  stripStyles(editor); // ændrer ikke markøren
  note.html = cleanHtml(editor.innerHTML);
  note.updatedAt = Date.now();
  note.order = note.updatedAt; // en rettet note hopper op øverst
  clearTimeout(saveTimer);
  pendingNote = note;
  saveTimer = setTimeout(() => { flushSave(); renderNoteList(); }, 300);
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
  const b = $('pinNote');
  b.classList.toggle('on', !!note?.pinned);
  b.textContent = note?.pinned ? 'Fastgjort' : 'Fastgør';
  b.title = note?.pinned ? 'Frigør noten' : 'Fastgør noten øverst i listen';
}

async function togglePin() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  Object.assign(note, { pinned: !note.pinned, updatedAt: Date.now() });
  await save('notes', note);
  updatePinButton();
  renderNoteList();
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
}

function setBlock(tag) {
  editor.focus();
  document.execCommand('formatBlock', false, `<${tag}>`);
  scheduleSave();
  updateToolbar();
}

/* ---------- Træk og slip ----------
 * Mus: trækket starter, når musen er flyttet 5 px. Touch: hold fingeren stille
 * et øjeblik og træk så (et almindeligt træk scroller). Elementer flyttes kun
 * inden for samme gruppe (data-group), fx fastgjorte noter for sig. */
let suppressClickUntil = 0;
document.addEventListener('click', (e) => {
  if (Date.now() < suppressClickUntil) { e.stopPropagation(); e.preventDefault(); }
}, true);

function makeSortable(container, selector, idOf, onDrop) {
  let drag = null;
  const group = (el) => el.dataset.group || '';
  const items = () => [...container.querySelectorAll(selector)];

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
    const same = items().filter((s) => group(s) === group(el));
    const i = same.indexOf(el);
    await onDrop(idOf(el), same[i - 1] && idOf(same[i - 1]), same[i + 1] && idOf(same[i + 1]));
  }

  container.addEventListener('pointerdown', (e) => {
    const el = e.target.closest(selector);
    if (!el || e.button !== 0) return;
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
    const others = items().filter((s) => s !== drag.el && group(s) === group(drag.el));
    const below = others.find((s) => { const r = s.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    if (below) { if (drag.el.nextElementSibling !== below) below.before(drag.el); }
    else if (others.length) others[others.length - 1].after(drag.el);
  });

  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  // Mens der trækkes på touch, må siden ikke scrolle eller vise lang-tryk-menuen.
  document.addEventListener('touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false });
  container.addEventListener('contextmenu', (e) => { if (drag) e.preventDefault(); });
}

// Ny placering midt mellem naboerne. Noter står med højeste order øverst, lister med laveste.
async function moveNote(id, aboveId, belowId) {
  const by = (x) => notes.find((n) => n.id === x);
  const note = by(id), a = by(aboveId), b = by(belowId);
  const order = a && b ? (noteOrder(a) + noteOrder(b)) / 2
    : a ? noteOrder(a) - 1000 : b ? Math.max(Date.now(), noteOrder(b) + 1) : noteOrder(note);
  Object.assign(note, { order, updatedAt: Date.now() });
  await save('notes', note);
  renderNoteList();
}

async function moveList(id, aboveId, belowId) {
  const by = (x) => lists.find((l) => l.id === x);
  const list = by(id), a = by(aboveId), b = by(belowId);
  const order = a && b ? (listOrder(a) + listOrder(b)) / 2
    : a ? listOrder(a) + 1000 : b ? listOrder(b) - 1000 : listOrder(list);
  Object.assign(list, { order, updatedAt: Date.now() });
  await save('lists', list);
  renderLists();
}

/* ---------- Opgaver ---------- */
function renderTasks() {
  const list = lists.find((l) => l.id === currentListId);
  $('listName').value = list ? list.name : '';
  const live = tasks.filter((t) => isLive(t) && t.listId === currentListId);
  const open = live.filter((t) => !t.done).sort((a, b) => a.createdAt - b.createdAt);
  const done = live.filter((t) => t.done).sort((a, b) => b.updatedAt - a.updatedAt);
  fillTaskList($('openTasks'), open);
  fillTaskList($('doneTasks'), done);
  $('doneCount').textContent = done.length ? `(${done.length})` : '';
  $('doneSection').hidden = done.length === 0;
  renderLists();
}

function fillTaskList(ul, items) {
  ul.innerHTML = '';
  for (const t of items) {
    const li = document.createElement('li');
    li.dataset.id = t.id;
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = t.done;
    const body = document.createElement('div'); body.className = 'task-body';
    const text = document.createElement('input');
    text.type = 'text'; text.value = t.text;
    // Detaljer: fri tekst under opgaven; skjult, når der ingen er.
    const details = document.createElement('textarea');
    details.className = 'details'; details.placeholder = 'Detaljer'; details.rows = 1;
    details.value = t.details || ''; details.hidden = !t.details;
    body.append(text, details);
    const add = document.createElement('button');
    add.className = 'task-action add-details'; add.title = 'Tilføj detaljer'; add.textContent = '≡';
    add.hidden = !!t.details;
    const rm = document.createElement('button');
    rm.className = 'task-action remove'; rm.title = 'Flyt til papirkurven'; rm.textContent = '×';
    li.append(cb, body, add, rm);
    ul.append(li);
  }
}

async function updateTask(id, changes) {
  const t = tasks.find((x) => x.id === id);
  Object.assign(t, changes, { updatedAt: Date.now() });
  await save('tasks', t);
  renderTasks();
}

/* ---------- Papirkurv ----------
 * Slettede noter, lister og opgaver får trashedAt og kan gendannes.
 * "Slet permanent" gør dem til gravsten (deleted) uden indhold. */
const STORES = { notes: () => notes, lists: () => lists, tasks: () => tasks };

async function moveToTrash(store, rec) {
  if (!rec) return;
  Object.assign(rec, { trashedAt: Date.now(), updatedAt: Date.now() });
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
}

function renderTrash() {
  const t = trashItems();
  const ul = $('trashList');
  ul.innerHTML = '';
  const groups = [
    ['Noter', 'notes', t.notes, (n) => [textLines(n.html)[0] || 'Ny note', '']],
    ['Opgavelister', 'lists', t.lists, (l) => {
      const n = tasks.filter((x) => x.listId === l.id && !x.deleted && !x.trashedAt).length;
      return [l.name, n === 1 ? '1 opgave' : `${n} opgaver`];
    }],
    ['Opgaver', 'tasks', t.tasks, (x) => [x.text, `fra ${listById(x.listId)?.name ?? 'en slettet liste'}`]],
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
      m.textContent = [meta, `slettet ${formatDate(rec.trashedAt)}`].filter(Boolean).join(' · ');
      text.append(n, m);
      const restore = document.createElement('button'); restore.dataset.act = 'restore'; restore.textContent = 'Gendan';
      const purge = document.createElement('button'); purge.dataset.act = 'purge'; purge.className = 'danger'; purge.textContent = 'Slet permanent';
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
  const blank = { notes: { html: '' }, lists: { name: '' }, tasks: { text: '', details: '' } }[store];
  Object.assign(rec, blank, { deleted: true, trashedAt: null, updatedAt: Date.now() });
  await save(store, rec);
  if (store === 'lists') {
    for (const t of tasks.filter((x) => x.listId === rec.id && !x.deleted)) await purge('tasks', t);
  }
}

async function purgeItem(store, id) {
  if (!confirm('Slet permanent? Det kan ikke fortrydes.')) return;
  await purge(store, STORES[store]().find((r) => r.id === id));
  renderTrash();
}

async function emptyTrash() {
  const t = trashItems();
  const n = t.notes.length + t.lists.length + t.tasks.length;
  if (!confirm(`Slet ${n === 1 ? '1 element' : `${n} elementer`} permanent? Det kan ikke fortrydes.`)) return;
  for (const [store, items] of Object.entries(t)) for (const rec of items) await purge(store, rec);
  renderTrash();
}

/* ---------- Hændelser ---------- */
function wireEvents() {
  // mousedown + preventDefault: knappen tager ikke fokus fra editoren.
  $('newNote').addEventListener('mousedown', (e) => e.preventDefault());
  $('newNote').addEventListener('click', createNote);
  $('deleteNote').addEventListener('click', deleteNote);
  $('pinNote').addEventListener('click', togglePin);
  $('trashNav').addEventListener('click', () => { setView('trash'); go('detail'); });
  $('newNoteMobile').addEventListener('click', createNote);
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', back));
  document.querySelectorAll('[data-go]').forEach((b) =>
    b.addEventListener('click', () => go(b.dataset.go)));
  $('emptyTrash').addEventListener('click', emptyTrash);
  $('trashPane').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const row = b.closest('li');
    if (b.dataset.act === 'restore') restoreItem(row.dataset.store, row.dataset.id);
    else purgeItem(row.dataset.store, row.dataset.id);
  });
  $('notesNav').addEventListener('click', () => { setView('notes'); go('list'); });
  $('listNav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-list-id]');
    if (b) { openList(b.dataset.listId); go('detail'); }
  });
  $('newList').addEventListener('click', createList);
  makeSortable($('listNav'), '[data-list-id]', (el) => el.dataset.listId, moveList);
  makeSortable($('noteList'), 'li[data-id]', (el) => el.dataset.id, moveNote);
  $('deleteList').addEventListener('click', deleteList);
  $('listName').addEventListener('change', renameList);
  $('listName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('taskInput').focus(); }
  });

  $('noteList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li) { openNote(li.dataset.id); go('detail'); }
  });

  editor.addEventListener('input', scheduleSave);
  // Indsæt altid som ren tekst, så kun de tilladte formater findes i noterne.
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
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

  // Genveje: ⌘⌥0 normal, ⌘⌥1–4 overskrifter, ⌃⌥N ny note, ⌃⌥T seneste opgaveliste.
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.altKey && /^Digit[0-4]$/.test(e.code) && document.activeElement === editor) {
      e.preventDefault();
      const n = e.code.slice(-1);
      setBlock(n === '0' ? 'p' : `h${n}`);
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyN') {
      e.preventDefault(); createNote();
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyT') {
      e.preventDefault(); if (currentListId) setView('tasks');
    }
  });

  $('taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('taskInput').value.trim();
    if (!text || !currentListId) return;
    const t = newRecord({ text, done: false, listId: currentListId });
    tasks.push(t);
    $('taskInput').value = '';
    await save('tasks', t);
    renderTasks();
  });

  const taskPane = $('tasksPane');
  taskPane.addEventListener('change', (e) => {
    const id = e.target.closest('li')?.dataset.id;
    if (!id) return;
    if (e.target.type === 'checkbox') updateTask(id, { done: e.target.checked });
    else if (e.target.type === 'text') {
      const text = e.target.value.trim();
      if (text) updateTask(id, { text });
      else moveToTrash('tasks', tasks.find((t) => t.id === id));
    } else if (e.target.classList.contains('details')) {
      updateTask(id, { details: e.target.value.replace(/\s+$/, '') });
    }
  });
  taskPane.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.type === 'text' && e.target.closest('.task-list')) e.target.blur();
  });
  taskPane.addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (e.target.classList.contains('remove')) {
      moveToTrash('tasks', tasks.find((t) => t.id === li.dataset.id));
    } else if (e.target.classList.contains('add-details')) {
      e.target.hidden = true;
      const d = li.querySelector('.details');
      d.hidden = false;
      d.focus();
    }
  });
  // Tomme detaljer skjules igen, når feltet forlades.
  taskPane.addEventListener('focusout', (e) => {
    if (!e.target.classList?.contains('details') || e.target.value.trim()) return;
    e.target.hidden = true;
    e.target.closest('li').querySelector('.add-details').hidden = false;
  });
}

/* ---------- Sync ----------
 * sync.js (Firebase) bruger nineApp til at læse lokale poster og aflevere
 * poster fra andre enheder. Den nyeste ændring (updatedAt) vinder. */
let rerenderTimer = null;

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
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(rerenderAfterSync, 100);
  return true;
}

/* Hver enhed har oprettet sin egen standardliste "Opgaver". Findes der to, og er
 * den ene tom, ryger den tomme i papirkurven. Valget er det samme på alle enheder. */
async function dedupeDefaultLists() {
  const hasTasks = (l) => tasks.some((t) => t.listId === l.id && !t.deleted && !t.trashedAt);
  const dupes = liveLists().filter((l) => l.name === 'Opgaver');
  if (dupes.length < 2) return;
  const empty = dupes.filter((l) => !hasTasks(l)).sort((a, b) => (a.id < b.id ? 1 : -1));
  // Mindst én "Opgaver" bliver: er alle tomme, beholdes den med det mindste id.
  const remove = empty.length === dupes.length ? empty.slice(0, -1) : empty;
  for (const l of remove) await moveToTrash('lists', l);
}

// Den åbne note opdateres kun, når der ikke bliver skrevet i den.
function refreshOpenNote() {
  if (document.activeElement === editor || pendingNote) return;
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  if (!isLive(note)) { openNote(liveNotes()[0]?.id ?? null); return; }
  const html = cleanHtml(note.html);
  if (html !== cleanHtml(editor.innerHTML)) editor.innerHTML = html;
  updatePinButton();
}

async function rerenderAfterSync() {
  await dedupeDefaultLists();
  if (!liveLists().some((l) => l.id === currentListId)) currentListId = liveLists()[0]?.id ?? null;
  renderNoteList();
  renderLists();
  refreshOpenNote();
  const busy = document.activeElement;
  const typingInTasks = busy && busy.id !== 'taskInput' && $('tasksPane').contains(busy) && /^(INPUT|TEXTAREA)$/.test(busy.tagName);
  if (view === 'tasks' && !typingInTasks) renderTasks();
  if (view === 'trash') renderTrash();
}

window.nineApp = { getAll, applyRemote };

/* ---------- Opdateringsbesked ----------
 * Et fingeraftryk af appens filer gemmes. Er det ændret siden sidste start,
 * vises en diskret besked, der forsvinder ved første klik eller tastetryk. */
let loadedVersion = null;

async function fingerprint(cacheMode) {
  const files = ['index.html', 'app.js', 'style.css'];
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

/* ---------- Start ---------- */
async function start() {
  db = await openDB();
  if (navigator.storage?.persist) navigator.storage.persist();
  [notes, tasks, lists] = await Promise.all([getAll('notes'), getAll('tasks'), getAll('lists')]);
  await ensureLists();
  wireEvents();
  renderTasks();
  const first = liveNotes()[0];
  openNote(first ? first.id : null);
  setView('notes');
  history.replaceState({ depth: 0 }, '');
  setScreen('list');
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js');
  }
  checkForNewVersion();
  editor.addEventListener('blur', () => setTimeout(refreshOpenNote, 400));
  // Sync er en tilføjelse: fejler indlæsningen (fx offline), virker appen som før.
  import('./sync.js').catch((e) => console.warn('Sync ikke tilgængelig:', e));
  window.addEventListener('blur', reloadIfUpdated);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') reloadIfUpdated();
  });
}

start();
