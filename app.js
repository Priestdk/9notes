'use strict';

/* ---------- Lokal database (IndexedDB) ----------
 * Alle poster har id, createdAt, updatedAt og deleted (gravsten i stedet for
 * rigtig sletning), så synkronisering kan tilføjes senere uden datamigrering. */
// Databasens interne navn beholdes, så eksisterende noter ikke forsvinder.
const DB_NAME = 'noter';
const DB_VERSION = 1;
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('notes', { keyPath: 'id' });
      req.result.createObjectStore('tasks', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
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
const save = (store, obj) => run(store, 'readwrite', (s) => s.put(obj));

function newRecord(fields) {
  const now = Date.now();
  return { id: crypto.randomUUID(), createdAt: now, updatedAt: now, deleted: false, ...fields };
}

/* ---------- Tilstand ---------- */
let notes = [];
let tasks = [];
let currentId = null;
let view = 'notes';

const $ = (id) => document.getElementById(id);
const editor = $('editor');

/* ---------- Navigation ---------- */
function setView(v) {
  view = v;
  document.body.classList.toggle('tasks-view', v === 'tasks');
  $('noteListPane').hidden = v !== 'notes';
  $('editorPane').hidden = v !== 'notes';
  $('tasksPane').hidden = v !== 'tasks';
  document.querySelectorAll('.nav-item').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === v));
  if (v === 'tasks') $('taskInput').focus();
}

/* ---------- Noter ---------- */
const liveNotes = () =>
  notes.filter((n) => !n.deleted).sort((a, b) => b.updatedAt - a.updatedAt);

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
  for (const n of items) {
    const [title = 'Ny note', ...rest] = textLines(n.html);
    const li = document.createElement('li');
    li.className = n.id === currentId ? 'active' : '';
    li.dataset.id = n.id;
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
  $('toolbar').hidden = !note;
  $('emptyEditor').hidden = !!note;
  renderNoteList();
}

async function createNote() {
  const note = newRecord({ html: '<p><br></p>' });
  notes.push(note);
  setView('notes');
  openNote(note.id);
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

let saveTimer;
function scheduleSave() {
  const note = notes.find((n) => n.id === currentId);
  if (!note) return;
  stripStyles(editor); // ændrer ikke markøren
  note.html = cleanHtml(editor.innerHTML);
  note.updatedAt = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { save('notes', note); renderNoteList(); }, 300);
}

async function deleteNote() {
  const note = notes.find((n) => n.id === currentId);
  if (!note || !confirm('Slet denne note?')) return;
  Object.assign(note, { deleted: true, html: '', updatedAt: Date.now() });
  await save('notes', note);
  const next = liveNotes()[0];
  openNote(next ? next.id : null);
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

/* ---------- Opgaver ---------- */
function renderTasks() {
  const live = tasks.filter((t) => !t.deleted);
  const open = live.filter((t) => !t.done).sort((a, b) => a.createdAt - b.createdAt);
  const done = live.filter((t) => t.done).sort((a, b) => b.updatedAt - a.updatedAt);
  fillTaskList($('openTasks'), open);
  fillTaskList($('doneTasks'), done);
  $('doneCount').textContent = done.length ? `(${done.length})` : '';
  $('doneSection').hidden = done.length === 0;
  $('taskCount').textContent = open.length || '';
}

function fillTaskList(ul, items) {
  ul.innerHTML = '';
  for (const t of items) {
    const li = document.createElement('li');
    li.dataset.id = t.id;
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = t.done;
    const text = document.createElement('input');
    text.type = 'text'; text.value = t.text;
    const rm = document.createElement('button');
    rm.className = 'remove'; rm.title = 'Slet opgave'; rm.textContent = '×';
    li.append(cb, text, rm);
    ul.append(li);
  }
}

async function updateTask(id, changes) {
  const t = tasks.find((x) => x.id === id);
  Object.assign(t, changes, { updatedAt: Date.now() });
  await save('tasks', t);
  renderTasks();
}

/* ---------- Hændelser ---------- */
function wireEvents() {
  // mousedown + preventDefault: knappen tager ikke fokus fra editoren.
  $('newNote').addEventListener('mousedown', (e) => e.preventDefault());
  $('newNote').addEventListener('click', createNote);
  $('deleteNote').addEventListener('click', deleteNote);
  document.querySelectorAll('.nav-item').forEach((b) =>
    b.addEventListener('click', () => setView(b.dataset.view)));

  $('noteList').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (li) openNote(li.dataset.id);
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

  // Genveje: ⌘⌥0 normal, ⌘⌥1–4 overskrifter, ⌃⌥N ny note, ⌃⌥T opgaver.
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.altKey && /^Digit[0-4]$/.test(e.code) && document.activeElement === editor) {
      e.preventDefault();
      const n = e.code.slice(-1);
      setBlock(n === '0' ? 'p' : `h${n}`);
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyN') {
      e.preventDefault(); createNote();
    } else if (e.ctrlKey && e.altKey && e.code === 'KeyT') {
      e.preventDefault(); setView('tasks');
    }
  });

  $('taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('taskInput').value.trim();
    if (!text) return;
    const t = newRecord({ text, done: false });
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
      updateTask(id, text ? { text } : { deleted: true });
    }
  });
  taskPane.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.type === 'text' && e.target.closest('.task-list')) e.target.blur();
  });
  taskPane.addEventListener('click', (e) => {
    if (!e.target.classList.contains('remove')) return;
    updateTask(e.target.closest('li').dataset.id, { deleted: true });
  });
}

/* ---------- Opdateringsbesked ----------
 * Et fingeraftryk af appens filer gemmes. Er det ændret siden sidste start,
 * vises en diskret besked, der forsvinder ved første klik eller tastetryk. */
async function checkForNewVersion() {
  try {
    const files = ['index.html', 'app.js', 'style.css'];
    // force-cache: samme kopi som den, der netop er indlæst.
    const texts = await Promise.all(files.map((f) =>
      fetch(f, { cache: 'force-cache' }).then((r) => r.text())));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\0')));
    const version = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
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
  [notes, tasks] = await Promise.all([getAll('notes'), getAll('tasks')]);
  wireEvents();
  renderTasks();
  const first = liveNotes()[0];
  openNote(first ? first.id : null);
  setView('notes');
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js');
  }
  checkForNewVersion();
}

start();
