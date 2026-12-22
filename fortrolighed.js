/* Vinduet Fortrolighed (⋯-menuen): hvem der kan læse hvad, skiftet til låste noter, gendannelses-
 * koden, nye enheder og Claudes adgang. Alt arbejdet sker i laas.js og sync.js; her er kun skærmen.
 * Vinduet viser én del ad gangen: elementet med data-lock="<navn>" i index.html. */
(function () {
  const el = (id) => document.getElementById(id);
  const dlg = el('lockDialog');
  let api = null;          // nineSync.lock, når sync.js er klar
  let view = null;
  let onContinue = null;   // det, der sker, når koden er bekræftet
  let device = null;       // en åben tilføj-kode
  let stream = null;       // kameraet
  let working = false;     // brugeren har sat et skift i gang og ser på det
  const prompted = new Set(); // tilstande, der har åbnet vinduet af sig selv i denne session

  let promptTimer = null;

  const state = () => api?.state ?? { state: 'signedOut' };
  const LATER = 'laas:senere';

  function show(name) {
    if (view === 'key' && name !== 'key') stopCamera();
    if (view === 'add' && name !== 'add') closeDevice();
    view = name;
    for (const part of dlg.querySelectorAll('[data-lock]')) part.hidden = part.dataset.lock !== name;
    el('lockTitle').textContent = name === 'start' || name === 'work' ? txt('laas_titel') : name === 'code' ? txt('laas_kode_titel')
      : name === 'key' ? (state().state === 'lost' ? txt('laas_tabt_titel') : txt('laas_mangler_titel')) : name === 'add' ? txt('laas_tilfoej') : txt('fortrolighed');
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
  }
  const close = () => dlg.close();

  function problem(e) {
    const code = e?.code;
    const text = code === 'unavailable' || !navigator.onLine ? txt('laas_uden_net')
      : code === 'other-device' ? txt('laas_anden_enhed')
        : code === 'check-failed' ? txt('laas_kontrol_fejl', { antal: e.count })
          : code === 'too-large' ? txt('laas_for_stor', { titler: e.title })
            : code === 'newer' ? txt('laas_nyere') : txt('laas_fejl', { fejl: code || e?.message || '' });
    return text;
  }
  const tell = (e) => ask(problem(e), { alert: true });

  // Knappen er slået fra, mens der arbejdes, så et dobbeltklik ikke gør noget to gange.
  function wire(id, fn) {
    el(id).addEventListener('click', async (ev) => {
      const b = ev.currentTarget;
      if (b.disabled) return;
      b.disabled = true;
      try { await fn(); } catch (e) { tell(e); } finally { b.disabled = false; }
    });
  }

  /* ---------- Forsiden ---------- */
  function openInfo() {
    const s = state();
    const locked = s.state === 'ready';
    el('lockSummary').textContent = s.state === 'signedOut' ? txt('laas_ikke_logget_ind')
      : s.state === 'legacy' ? txt('laas_endnu_ikke') : locked ? txt('laas_laast') : txt('laas_vent');
    el('lockVisible').hidden = !locked;
    el('lockFolder').hidden = !locked || !window.NineMappe?.supported;
    el('lockClaudeRow').hidden = true;
    for (const id of ['lockAdd', 'lockShowCode', 'lockChange']) el(id).hidden = !locked;
    el('lockNow').hidden = s.state !== 'legacy';
    show('info');
    if (!locked) return;
    api.bridge().then(({ available, on }) => {
      if (view !== 'info' || state().state !== 'ready') return;
      el('lockClaudeRow').hidden = !available;
      el('lockClaude').checked = on;
      el('lockSummary').textContent = txt(on ? 'laas_laast_claude' : 'laas_laast');
    }).catch(() => {}); // uden net vises valget ikke
  }

  async function toggleClaude() {
    const box = el('lockClaude');
    const on = box.checked;
    box.disabled = true;
    try {
      if (on && !(await ask(txt('laas_claude_spoerg'), { okKey: 'laas_claude_ja' }))) { box.checked = false; return; }
      await api.setBridge(on);
      el('lockSummary').textContent = txt(on ? 'laas_laast_claude' : 'laas_laast');
    } catch (e) { box.checked = !on; tell(e); } finally { box.disabled = false; }
  }

  /* ---------- Skiftet ---------- */
  async function startLock() {
    if (view === 'info') { show('start'); return; }
    await flushSave();
    const ready = await api.prepare();
    if (ready.error === 'tooLarge') { const titler = ready.titles.join('\n'); await ask(txt('laas_for_stor', { titler }), { alert: true }); return; }
    if (ready.error) { await ask(txt('laas_uden_net'), { alert: true }); return; }
    await downloadBackup();
    await newCode(async () => {
      working = true;
      showWork();
      if (!(await api.register())) { working = false; openKey(); }
    });
  }

  function showWork() {
    const s = state();
    el('lockWorkText').textContent = s.error ? problem({ code: s.error, count: s.count, title: s.title })
      : s.working?.total ? txt('laas_arbejder_antal', { antal: s.working.done, alle: s.working.total }) : txt('laas_arbejder');
    el('lockRetry').hidden = !s.error;
    if (view !== 'work') show('work');
  }

  /* ---------- Koden ---------- */
  function openCode(code, next) {
    onContinue = next || null;
    el('lockCode').textContent = code;
    el('lockCopy').textContent = txt('kopier');
    el('lockConfirmRow').hidden = !next;
    el('lockConfirm').value = '';
    el('lockContinue').textContent = txt(next ? 'laas_fortsaet' : 'luk');
    show('code');
  }
  const newCode = async (next) => openCode(await api.begin(), next);

  async function confirmCode() {
    if (!onContinue) { openInfo(); return; }
    const field = el('lockConfirm');
    if (!api.confirms(el('lockCode').textContent, field.value)) {
      await ask(txt('laas_kode_passer_ikke'), { alert: true });
      field.select();
      return;
    }
    const next = onContinue;
    onContinue = null;
    try { await next(); } catch (e) { onContinue = next; working = false; show('code'); throw e; }
  }
  async function copyCode() {
    await navigator.clipboard.writeText(el('lockCode').textContent);
    el('lockCopy').textContent = txt('kopieret');
  }

  async function changeKey() {
    if (!(await ask(txt('laas_skift_spoerg'), { okKey: 'laas_skift' }))) return;
    openCode(await api.beginChange('change'), commit);
  }
  async function commit() {
    working = true;
    showWork();
    await api.commitChange();
  }

  /* ---------- Denne enhed mangler nøglen ---------- */
  function openKey() {
    const lost = state().state === 'lost';
    el('lockKeyText').textContent = txt(lost ? 'laas_tabt' : 'laas_mangler');
    el('lockKeyEntry').hidden = el('lockUnlock').hidden = lost;
    el('lockScan').hidden = lost || !('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia;
    show('key');
  }

  async function unlock(text) {
    const res = await api.unlockWith(text);
    if (res.ok) { el('lockInput').value = ''; stopCamera(); working = true; showWork(); return; }
    const message = res.error === 'expired' ? txt('laas_kode_udloebet') : res.error === 'wrong' ? txt('laas_kode_forkert') : txt('laas_kode_tastefejl');
    await ask(message, { alert: true });
  }

  async function scan() {
    if (stream) { stopCamera(); return; }
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    if (view !== 'key' || !dlg.open) { cam.getTracks().forEach((t) => t.stop()); return; }
    stream = cam;
    const video = el('lockVideo');
    video.srcObject = cam;
    video.hidden = false;
    await video.play();
    const look = async () => {
      if (stream !== cam) return;
      const [hit] = await detector.detect(video).catch(() => []);
      if (stream !== cam) return;
      // Andre QR-koder ignoreres.
      if (hit && Krypto.parseCode(hit.rawValue).type === 'pairing') { stopCamera(); unlock(hit.rawValue).catch(tell); return; }
      setTimeout(look, 200);
    };
    look();
  }
  function stopCamera() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    el('lockVideo').hidden = true;
    el('lockVideo').srcObject = null;
  }

  async function startOver() {
    const word = txt('laas_slet_ord');
    const typed = await ask(txt('laas_forfra_spoerg', { ord: word }), { input: '', okKey: 'laas_forfra', danger: true });
    if (typed === null) return;
    if (typed.trim().toUpperCase() !== word) { await ask(txt('laas_forfra_nej'), { alert: true }); return; }
    openCode(await api.beginChange('over'), commit);
  }

  /* ---------- Tilføj enhed ---------- */
  async function addDevice() {
    device = await api.addDevice(() => {
      device = null;
      showInfo(txt('laas_enhed_klar'));
      if (view === 'add' && dlg.open) openInfo();
    });
    el('lockQr').innerHTML = Qr.svg(device.code.replaceAll('-', ''));
    el('lockAddCode').textContent = device.code;
    show('add');
  }
  function closeDevice() {
    device?.close().catch(() => {}); // uden net udløber den af sig selv
    device = null;
    el('lockQr').textContent = '';
    el('lockAddCode').textContent = '';
  }

  /* ---------- Åbn og følg med ---------- */
  function open() {
    closeMenu();
    const s = state();
    if (s.working || (s.error && s.error !== 'unavailable')) showWork();
    else if (s.state === 'new') newCode(() => api.register()).catch(tell);
    else if (s.state === 'needKey' || s.state === 'lost') openKey();
    else openInfo();
  }

  // Vinduer, der åbner af sig selv, må ikke afbryde en, der skriver.
  const quiet = () => !document.querySelector('dialog[open]') && document.visibilityState === 'visible'
    && !(document.activeElement && (document.activeElement.isContentEditable || /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)));

  function promptFor(s) {
    if (!['legacy', 'new', 'needKey', 'lost'].includes(s) || prompted.has(s) || state().state !== s) return;
    if (s === 'legacy' && localStorage.getItem(LATER)) return;
    clearTimeout(promptTimer);
    if (!quiet()) { promptTimer = setTimeout(() => promptFor(s), 5000); return; }
    prompted.add(s);
    if (s === 'legacy') show('start'); else open();
  }

  function changed(s) {
    if (view === 'work' && dlg.open) {
      if (s.working || s.error || s.state === 'checking') showWork();
      else if (s.state === 'ready') { openInfo(); if (working) showInfo(txt('laas_faerdig')); working = false; } else { working = false; open(); }
    } else if (dlg.open && (view === 'key' || (view === 'code' && !onContinue)) && s.state === 'ready') openInfo();
    else if (dlg.open && view === 'code' && onContinue && s.state === 'needKey' && !prompted.has('needKey')) { prompted.add('needKey'); openKey(); } // en anden enhed kom først
    // Nøglen er ændret på en anden enhed, mens vinduet stod åbent.
    else if (dlg.open && ((['info', 'add'].includes(view) && ['needKey', 'lost'].includes(s.state)) || (view === 'start' && !['legacy', 'checking'].includes(s.state)))) open();
    // Godkendt: skiftes nøglen senere på en anden enhed, skal vinduet vises igen.
    if (s.state === 'ready') for (const p of ['new', 'needKey', 'lost']) prompted.delete(p);
    promptFor(s.state);
  }

  function start(a) {
    api = a;
    api.onChange(changed);
  }

  el('lockNav').addEventListener('click', open);
  wire('lockNow', startLock);
  wire('lockStart', startLock);
  wire('lockLater', () => { localStorage.setItem(LATER, String(Date.now())); close(); });
  wire('lockContinue', confirmCode);
  wire('lockCopy', copyCode);
  wire('lockUnlock', () => unlock(el('lockInput').value));
  wire('lockScan', scan);
  wire('lockOver', startOver);
  wire('lockLogout', async () => { close(); await api.signOut(); });
  wire('lockAdd', addDevice);
  wire('lockAddDone', openInfo);
  wire('lockShowCode', async () => openCode(await api.showCode()));
  wire('lockChange', changeKey);
  wire('lockRetry', () => api.retry());
  el('lockClaude').addEventListener('change', toggleClaude);
  for (const [field, button] of [['lockConfirm', 'lockContinue'], ['lockInput', 'lockUnlock']]) {
    el(field).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el(button).click(); } });
  }
  dlg.addEventListener('close', () => {
    if (dlg.open) return; // åbnet igen, før hændelsen nåede frem
    stopCamera();
    closeDevice();
    onContinue = null;
    view = null;
    el('lockCode').textContent = '';
    el('lockInput').value = '';
  });

  window.NineFortrolighed = { start, open };
})();
