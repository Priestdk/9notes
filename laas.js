/* Nøglens gang: ny konto, skiftet fra læsbar til låst sky, nye enheder, skift af nøgle og
 * Claudes adgang. Selve låsen er krypto.js. Skyen er en lille grænseflade (se sync.js og
 * test/fake-sky.js), så alt kan prøves af uden net:
 *   get(sti), list(samling) → [{ id, data }], hasLegacy(), tx(fn) med get, set og delete.
 * Reglen er, at intet læsbart slettes, før den låste udgave er hentet igen og sammenlignet. */
(function (root) {
  const K = typeof require !== 'undefined' ? require('./krypto.js') : root.Krypto;
  const STORES = ['notes', 'tasks', 'lists', 'sections'];
  const PAIR_TIME = 10 * 60_000;
  const ROUNDS = 5;      // så mange gange gennemgås de gamle samlinger, hvis der bliver ved at komme nyt
  const AT_ONCE = 8;

  const fail = (code, more) => Object.assign(new Error(code), { code }, more);

  // Ens, uanset felternes rækkefølge; et felt uden værdi tæller som et felt, der mangler.
  function same(a, b) {
    if (Object.is(a, b) || a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = (o) => Object.keys(o).filter((k) => o[k] !== undefined);
    const ka = keys(a);
    return ka.length === keys(b).length && ka.every((k) => same(a[k], b[k]));
  }

  // Kører fn på alle, højst AT_ONCE ad gangen. Ved en fejl stopper det, og fejlen kastes.
  async function each(items, fn) {
    let next = 0;
    let stopped = false;
    const worker = async () => {
      while (next < items.length && !stopped) {
        const item = items[next++];
        try { await fn(item); } catch (e) { stopped = true; throw e; }
      }
    };
    const results = await Promise.allSettled(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
    const bad = results.find((r) => r.status === 'rejected');
    if (bad) throw bad.reason;
  }

  function create({ uid, cloud, app, local, now = Date.now }) {
    const rowKey = `laas:${uid}`;
    let box = null;       // den aktuelle nøgle
    let previous = null;  // den forrige, mens der skiftes nøgle
    let account = null;

    const getRow = () => local.get('settings', rowKey);
    const putRow = (row) => local.put('settings', { ...row, key: rowKey, uid });

    /* ---------- Tilstand ----------
     * state: legacy (læsbar sky som før), new (ingen data i skyen endnu), needKey, lost (kontoen
     * mangler i skyen, selv om enheden har en nøgle) eller ready. todo er det, der skal gøres
     * færdigt, før der synkroniseres: wipe, move og change. */
    async function status() {
      let row = await getRow();
      account = await cloud.get('keys/account');
      box = previous = null;
      if (!account) {
        if (row?.registered) return { state: 'lost', todo: [] };
        return { state: await cloud.hasLegacy() ? 'legacy' : 'new', todo: [] };
      }
      // Skyen nåede at skifte til den nye nøgle, men appen blev lukket, før enheden noterede det.
      if (row?.next?.kid === account.kid) {
        row = { secret: row.next.secret, kid: row.next.kid, registered: true, wipe: row.next.mode === 'over' };
        await putRow(row);
      }
      if (row?.kid !== account.kid) return { state: 'needKey', todo: [] };
      if (!row.registered) { row = { ...row, registered: true, code: undefined }; await putRow(row); }
      box = await K.open(row.secret, uid);
      if (account.previous) {
        try { previous = await K.open(await box.unseal('previous', 'account', 0, account.previous), uid); } catch { /* gammel nøgle tabt: posterne kan ikke læses alligevel */ }
      }
      const todo = [row.wipe && 'wipe', account.state === 'moving' && 'move', account.previous && 'change'].filter(Boolean);
      return { state: 'ready', todo };
    }

    const need = () => { if (!box) throw fail('no-key'); return box; };

    async function accountDoc(secret, code, state) {
      const b = await K.open(secret, uid);
      return { v: K.V, state, kid: b.kid, recovery: await K.sealWithCode(code, uid, 'recovery', secret), code: await b.seal('code', 'account', 0, code) };
    }

    /* ---------- Første nøgle ---------- */
    // Laver nøgle og kode på enheden. Intet sendes, før register() kaldes.
    async function begin() {
      let row = await getRow();
      if (row?.registered) throw fail('has-key');
      if (!row?.code) {
        const secret = K.newSecret();
        row = { secret, kid: (await K.open(secret, uid)).kid, code: K.newCode('recovery'), registered: false };
        await putRow(row);
      }
      return K.formatCode(row.code);
    }
    // Har brugeren skrevet kodens sidste gruppe?
    const confirms = (code, typed) => K.parseCode(code.slice(0, -4) + typed).code === K.parseCode(code).code;

    // Opretter kontoen i skyen. false: en anden enhed kom først, og denne skal godkendes.
    async function register() {
      const row = await getRow();
      const state = await cloud.hasLegacy() ? 'moving' : 'active';
      const doc = await accountDoc(row.secret, row.code, state);
      const mine = await cloud.tx(async (t) => {
        const old = await t.get('keys/account');
        if (old) return old.kid === row.kid;
        t.set('keys/account', doc);
        return true;
      });
      if (mine) await putRow({ ...row, registered: true, code: undefined });
      else await local.delete('settings', rowKey);
      return mine;
    }

    // Titlerne på noter, der ikke kan ligge låst i ét dokument. Både enhedens og skyens tæller.
    async function tooLarge() {
      const probe = await K.open(K.newSecret(), uid);
      const found = new Map();
      for (const store of STORES) {
        const all = [...(await cloud.list(store)).map((e) => e.data), ...await app.getAll(store)];
        for (const rec of newest(all).values()) {
          if (JSON.stringify(rec).length * 3 < K.MAX_DOC) continue; // kan ikke være for stor
          if (K.docSize(await probe.lockRecord(store, rec)) > K.MAX_DOC) found.set(rec.id, K.noteHead(rec).title || rec.text || rec.name || rec.id);
        }
      }
      return [...found.values()];
    }

    // Den nyeste udgave af hver post. Er to lige nye, vinder den første.
    function newest(records) {
      const map = new Map();
      for (const r of records) if (!(map.get(r.id)?.updatedAt >= r.updatedAt)) map.set(r.id, r);
      return map;
    }

    /* ---------- Læs og send ---------- */
    async function read(store, doc) {
      need();
      return (previous && doc.kid === previous.kid ? previous : box).unlockRecord(store, doc);
    }

    // Skriver kun, hvis posten i skyen ikke er nyere (en anden enhed kan være nået først).
    async function sendLocked(b, store, rec, lists) {
      const doc = await b.lockRecord(store, rec);
      if (K.docSize(doc) > K.MAX_DOC) throw fail('too-large', { id: rec.id, title: K.noteHead(rec).title || rec.text || rec.name || '' });
      const list = store === 'tasks' && rec.remindAt ? (lists || newest(await app.getAll('lists'))).get(rec.listId) : null;
      const reminder = store === 'tasks' ? await b.lockReminder(rec, list, now()) : null;
      await cloud.tx(async (t) => {
        const old = await t.get(`e_${store}/${rec.id}`);
        if (old && old.updatedAt >= rec.updatedAt) return;
        t.set(`e_${store}/${rec.id}`, doc);
        if (store !== 'tasks') return;
        if (reminder) t.set(`reminders/${rec.id}`, reminder);
        else t.delete(`reminders/${rec.id}`);
      });
    }
    async function send(store, rec) {
      const b = need();
      await sendLocked(b, store, rec);
      if (store === 'lists') await refreshReminders(b, rec);
    }

    // Kommer en liste i papirkurven eller tilbage, følger påmindelserne på dens opgaver med.
    async function refreshReminders(b, list) {
      const tasks = (await app.getAll('tasks')).filter((x) => x.listId === list.id && x.remindAt > now());
      await each(tasks, async (task) => {
        const reminder = await b.lockReminder(task, list, now());
        await cloud.tx(async (t) => {
          const cur = await t.get(`e_tasks/${task.id}`);
          if (cur?.updatedAt !== task.updatedAt) return; // en nyere udgave har selv sat påmindelsen
          if (reminder) t.set(`reminders/${task.id}`, reminder);
          else t.delete(`reminders/${task.id}`);
        });
      });
    }

    /* ---------- Gør færdigt ----------
     * Hvert trin kan afbrydes og køres igen, også af to vinduer på samme tid. */
    async function finish(progress = () => {}) {
      need();
      const row = await getRow();
      if (row.wipe) { await wipe(); await putRow({ ...await getRow(), wipe: false }); }
      if (account.state === 'moving') await move(progress);
      if (account.previous) await relock(progress);
      await status();
    }

    async function move(progress) {
      const b = need();
      for (let round = 0; round < ROUNDS; round++) {
        const old = {};
        for (const s of STORES) old[s] = (await cloud.list(s)).map((e) => e.data);
        if (round && !STORES.some((s) => old[s].length)) break;
        // Den læsbare udgave i skyen først, så den vinder over en lige så ny lokal.
        const wanted = {};
        for (const s of STORES) wanted[s] = newest([...old[s], ...await app.getAll(s)]);
        const jobs = STORES.flatMap((s) => [...wanted[s].values()].map((rec) => [s, rec]));
        let done = 0;
        await each(jobs, async ([s, rec]) => { await sendLocked(b, s, rec, wanted.lists); progress(++done, jobs.length); });

        // Kontrol: alt hentes igen, låses op og sammenlignes, før noget slettes.
        const bad = [];
        for (const s of STORES) {
          const locked = new Map((await cloud.list(`e_${s}`)).map((e) => [e.id, e.data]));
          for (const rec of wanted[s].values()) {
            const doc = locked.get(rec.id);
            let ok = false;
            try {
              const got = doc && await b.unlockRecord(s, doc);
              ok = !!got && (got.updatedAt > rec.updatedAt || same(got, rec));
            } catch { /* kan ikke læses: ikke godkendt */ }
            if (!ok) bad.push(`${s}/${rec.id}`);
          }
        }
        if (bad.length) throw fail('check-failed', { count: bad.length });

        await each(STORES.flatMap((s) => old[s].map((rec) => [s, rec])), async ([s, rec]) => cloud.tx(async (t) => {
          const cur = await t.get(`${s}/${rec.id}`);
          if (cur && cur.updatedAt === rec.updatedAt) t.delete(`${s}/${rec.id}`); // ellers rettet imens: næste runde
        }));
      }
      if (await cloud.hasLegacy()) throw fail('still-changing');
      await setAccount((a) => ({ ...a, state: 'active' }));
    }

    // Retter kontoen, hvis den stadig er låst med vores nøgle.
    const setAccount = (change) => cloud.tx(async (t) => {
      const a = await t.get('keys/account');
      if (a?.kid !== need().kid) throw fail('other-device');
      t.set('keys/account', change(a));
    });

    const LOCKED = [...STORES.map((s) => `e_${s}`), 'reminders'];

    // Efter "Start forfra": alt, der er låst med en anden nøgle, er tabt og fjernes.
    async function wipe() {
      const { kid } = need();
      for (const s of LOCKED) {
        const docs = (await cloud.list(s)).filter((e) => e.data.kid !== kid);
        await each(docs, (e) => cloud.tx(async (t) => {
          const cur = await t.get(`${s}/${e.id}`);
          if (cur && cur.kid !== kid) t.delete(`${s}/${e.id}`);
        }));
      }
    }

    // Efter "Skift nøgle": alt låses om. Den forrige nøgle slettes først, når intet bruger den.
    async function relock(progress) {
      const b = need();
      for (let round = 0; previous && round < ROUNDS; round++) {
        const jobs = [];
        for (const s of LOCKED) for (const e of await cloud.list(s)) if (e.data.kid === previous.kid) jobs.push([s, e.id, e.data]);
        let done = 0, changed = 0;
        await each(jobs, async ([s, id, doc]) => {
          let next;
          try {
            if (s === 'reminders') next = { ...doc, kid: b.kid, ...await b.seal('reminders', id, doc.updatedAt, await previous.unlockReminder(id, doc)) };
            else next = await b.lockRecord(s.slice(2), await previous.unlockRecord(s.slice(2), doc));
          } catch (e) {
            if (e.code === 'newer') throw e; // en nyere version af 9Notes skal gøre det
            return; // kunne heller ikke læses før
          }
          await cloud.tx(async (t) => {
            const cur = await t.get(`${s}/${id}`);
            if (cur && cur.kid === doc.kid && cur.updatedAt === doc.updatedAt) t.set(`${s}/${id}`, next);
          });
          changed++;
          progress(++done, jobs.length);
        });
        if (!changed) break;
      }
      await setAccount(({ previous: _, ...a }) => a);
    }

    /* ---------- Nye enheder ---------- */
    // Teksten er enten gendannelseskoden eller en tilføj-kode; længden viser hvilken.
    async function unlockWith(text) {
      const { type, code, error } = K.parseCode(text);
      if (error) return { error };
      account = await cloud.get('keys/account');
      if (!account) return { error: 'wrong' };
      let secret;
      if (type === 'recovery') {
        try { secret = await K.unsealWithCode(code, uid, 'recovery', account.recovery); } catch { return { error: 'wrong' }; }
      } else {
        const path = `pairing/${await K.pairingId(code, uid)}`;
        let doc = null;
        try {
          doc = await cloud.tx(async (t) => { const d = await t.get(path); if (d) t.delete(path); return d; });
        } catch (e) { if (e.code !== 'permission-denied') throw e; } // reglerne afviser en udløbet kode
        if (!doc) return { error: 'expired' };
        try { secret = await K.unsealWithCode(code, uid, 'pairing', doc); } catch { return { error: 'wrong' }; }
      }
      const { kid } = await K.open(secret, uid);
      if (kid !== account.kid) return { error: 'wrong' };
      await putRow({ secret, kid, registered: true });
      return { ok: true };
    }

    // Koden vises på en godkendt enhed; dokumentet i skyen kan kun åbnes med den.
    async function addDevice() {
      need();
      const row = await getRow();
      // Lukkede appen, før vinduet blev lukket, ligger den forrige endnu (udløbet eller ej).
      if (row.pairing) await cloud.tx(async (t) => t.delete(row.pairing));
      const code = K.newCode('pairing');
      const path = `pairing/${await K.pairingId(code, uid)}`;
      const expiresAt = now() + PAIR_TIME;
      const sealed = await K.sealWithCode(code, uid, 'pairing', row.secret);
      await putRow({ ...row, pairing: path });
      await cloud.tx(async (t) => t.set(path, { v: K.V, ...sealed, expiresAt }));
      return { code: K.formatCode(code), path, expiresAt, close: () => cloud.tx(async (t) => t.delete(path)) };
    }

    async function showCode() {
      const b = need();
      const a = await cloud.get('keys/account');
      return K.formatCode(await b.unseal('code', 'account', 0, a.code));
    }

    /* ---------- Skift nøgle ('change') og start forfra ('over') ---------- */
    async function beginChange(mode) {
      const row = (await getRow()) || {};
      if (mode === 'change') need();
      if (row.next?.mode !== mode) {
        const secret = K.newSecret();
        row.next = { secret, kid: (await K.open(secret, uid)).kid, code: K.newCode('recovery'), mode };
        await putRow(row);
      }
      return K.formatCode(row.next.code);
    }
    async function commitChange() {
      const { next, secret } = await getRow();
      const fresh = await accountDoc(next.secret, next.code, 'active');
      if (next.mode === 'change') fresh.previous = await (await K.open(next.secret, uid)).seal('previous', 'account', 0, secret);
      const kid = box?.kid;
      await cloud.tx(async (t) => {
        const a = await t.get('keys/account');
        if (next.mode === 'change' && (a?.kid !== kid || a.previous || a.state !== 'active')) throw fail('other-device');
        // Et skift, der ikke er gjort færdigt, fortsætter med den nye nøgle: den læsbare kopi er der endnu.
        t.set('keys/account', { ...fresh, state: a?.state === 'moving' ? 'moving' : 'active' });
        t.delete('bridge/key');
      });
      await status(); // gør den nye nøgle til enhedens nøgle
    }

    /* ---------- Claude ---------- */
    // available: broen findes og har den offentlige nøgle, appen kender.
    async function bridge(publicKey) {
      if (!publicKey || !box) return { available: false, on: false };
      const info = await cloud.get('bridge/info');
      if (info?.publicKey !== publicKey) return { available: false, on: false };
      return { available: true, on: (await cloud.get('bridge/key'))?.kid === box.kid };
    }
    async function grantBridge(publicKey) {
      const { kid } = need();
      const doc = await K.sealForBridge(publicKey, uid, (await getRow()).secret);
      await cloud.tx(async (t) => {
        if ((await t.get('keys/account'))?.kid !== kid) throw fail('other-device');
        t.set('bridge/key', doc);
      });
    }
    const revokeBridge = () => cloud.tx(async (t) => t.delete('bridge/key'));

    return {
      status, begin, confirms, register, tooLarge, read, send, finish, unlockWith, addDevice, showCode,
      beginChange, commitChange, bridge, grantBridge, revokeBridge,
      get kid() { return box?.kid ?? null; },
    };
  }

  const Laas = { create, STORES, same, each };
  if (typeof module !== 'undefined' && module.exports) module.exports = Laas;
  else root.Laas = Laas;
})(typeof self !== 'undefined' ? self : this);
