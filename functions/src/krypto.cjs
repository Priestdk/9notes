/* Kryptering: låser og åbner poster, laver nøgler og koder. Rene funktioner på WebCrypto uden
 * lager og net, så de kan bruges i appen, i sw.js, på serveren og i testene.
 * Designet står i docs/superpowers/specs/2026-12-22-kryptering-design.md.
 * functions/src/krypto.cjs er en kopi; en test fejler, hvis de to ikke er ens. */
(function (root) {
  const V = 1;                    // formatets version
  const MAX_DOC = 1_047_000;      // Firestore tillader 1 MiB pr. dokument, inkl. navn og felter
  const REMIND_CHARS = 500;         // tegn i en påmindelse
  const PUSH_BYTES = 2400;        // påmindelsens JSON; som base64 er den under grænsen på 4 KB for push

  const { subtle } = globalThis.crypto;
  const utf8 = (s) => new TextEncoder().encode(s);
  const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
  const fail = (code, message) => Object.assign(new Error(message || code), { code });

  function toB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  }
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

  /* ---------- Byggesten ---------- */
  async function derive(ikm, salt, info, bytes) {
    const base = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: utf8(salt), info: utf8(`9notes ${info}`) }, base, bytes * 8));
  }
  const aesKey = async (ikm, salt, info) => subtle.importKey('raw', await derive(ikm, salt, info, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);

  // Alt, der står læsbart ved siden af det låste, indgår i kontrollen (AAD), så det ikke kan byttes om.
  const aad = (parts) => utf8(JSON.stringify(['9notes', V, ...parts]));

  async function encrypt(key, parts, value) {
    const iv = random(12);
    const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(parts) }, key, utf8(JSON.stringify(value))));
    return { iv, data };
  }
  async function decrypt(key, parts, { iv, data }) {
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(parts) }, key, data);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  /* ---------- Kontoens nøgle ----------
   * open(secret, uid) giver en "boks", der kan låse og åbne. kid er udledt af nøglen og
   * afslører den ikke; den siger kun, hvilken nøgle et dokument er låst med. */
  const newSecret = () => toB64(random(32));

  async function open(secret, uid) {
    const raw = fromB64(secret);
    if (raw.length !== 32) throw fail('bad-key');
    const [key, kidBytes] = await Promise.all([aesKey(raw, uid, 'data'), derive(raw, uid, 'kid', 8)]);
    const kid = toHex(kidBytes);
    const seal = (kind, id, updatedAt, value) => encrypt(key, [uid, kind, id, updatedAt], value);
    const unseal = (kind, id, updatedAt, box) => decrypt(key, [uid, kind, id, updatedAt], box);
    const check = (doc) => {
      if (doc.v !== V) throw fail('newer');
      if (doc.kid !== kid) throw fail('other-key');
    };
    return {
      kid,
      seal,
      unseal,
      async lockRecord(store, rec) {
        const doc = { v: V, id: rec.id, updatedAt: rec.updatedAt, kid, ...await seal(store, rec.id, rec.updatedAt, rec) };
        if (store !== 'notes') return doc;
        const head = await seal('notes/head', rec.id, rec.updatedAt, noteHead(rec));
        return { ...doc, headIv: head.iv, head: head.data };
      },
      async unlockRecord(store, doc) {
        check(doc);
        const rec = await unseal(store, doc.id, doc.updatedAt, doc);
        if (rec.id !== doc.id || rec.updatedAt !== doc.updatedAt) throw fail('mismatch');
        return rec;
      },
      async unlockHead(doc) {
        check(doc);
        return unseal('notes/head', doc.id, doc.updatedAt, { iv: doc.headIv, data: doc.head });
      },
      // null, når opgaven ikke skal have en påmindelse (så skal dokumentet slettes).
      async lockReminder(task, list, now) {
        if (!wantsReminder(task, list, now)) return null;
        const value = { text: reminderText(task.text), listId: String(task.listId || '') };
        return { v: V, remindAt: task.remindAt, updatedAt: task.updatedAt, kid, ...await seal('reminders', task.id, task.updatedAt, value) };
      },
      async unlockReminder(id, doc) {
        check(doc);
        return unseal('reminders', id, doc.updatedAt, doc);
      },
    };
  }

  const gone = (r) => !!(r.deleted || r.trashedAt);
  // Serveren sender en påmindelse op til en time for sent (STALE i paamindelser.js), fx når enheden var
  // uden net, eller opgaven rettes, lige før den bliver sendt. 'sent' sørger for, at den kun sendes én gang.
  const LATE = 60 * 60_000;
  const wantsReminder = (task, list, now) => !gone(task) && !task.done && !!task.remindAt && task.remindAt > now - LATE && !(list && gone(list));

  function reminderText(text) {
    const chars = [...String(text || '')]; // hele tegn, så en emoji ikke skæres over
    let out = '';
    let bytes = 0;
    for (const c of chars) {
      bytes += utf8(JSON.stringify(c)).length - 2;
      if (out.length + c.length > REMIND_CHARS || bytes > PUSH_BYTES - 200) return `${out}…`;
      out += c;
    }
    return out;
  }

  /* ---------- Notens hoved ----------
   * Titel, uddrag og tilstand, så broen kan vise en liste uden at hente hele noterne.
   * Linjerne findes på samme måde som i textLines i app.js og htmlTilLinjer i functions. */
  function lines(html) {
    return String(html ?? '')
      .replace(/<(ul|ol|tr)\b/gi, '\n$&')
      .replace(/<\/(p|h[1-6]|li|div)>|<br\s*\/?>/gi, '$&\n')
      .replace(/<\/td>/gi, '$& ')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
      .split('\n').map((s) => s.trim()).filter(Boolean);
  }
  function noteHead(note) {
    const [title = '', ...rest] = lines(note.html);
    const text = rest.join(' ');
    const head = { title: title.slice(0, 1000), text: text.length > 160 ? `${text.slice(0, 159)}…` : text };
    for (const k of ['id', 'createdAt', 'updatedAt', 'sectionId', 'archivedAt', 'trashedAt', 'deleted', 'pinned', 'order']) {
      if (note[k] !== undefined) head[k] = note[k];
    }
    return head;
  }

  /* ---------- Koder ----------
   * Crockford Base32: ingen I, L, O og U. Gendannelseskoden er 27 tilfældige tegn (135 bit) og et
   * kontroltegn; tilføj-koden er 20 tilfældige tegn (100 bit). De kendes fra hinanden på længden. */
  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

  // Luhn med 32 tegn: fanger enhver enkelt fejl og næsten alle ombyttede nabotegn.
  function checkChar(s) {
    let sum = 0;
    for (let i = s.length - 1, f = 2; i >= 0; i--, f = 3 - f) {
      const n = f * ALPHABET.indexOf(s[i]);
      sum += Math.floor(n / 32) + (n % 32);
    }
    return ALPHABET[(32 - (sum % 32)) % 32];
  }
  function newCode(type) {
    const chars = [...random(type === 'recovery' ? 27 : 20)].map((b) => ALPHABET[b & 31]).join('');
    return type === 'recovery' ? chars + checkChar(chars) : chars;
  }
  const formatCode = (code) => code.match(/.{1,4}/g).join('-');
  function parseCode(text) {
    const code = String(text || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
    if (code.length !== 28 && code.length !== 20) return { error: 'length' };
    if ([...code].some((c) => !ALPHABET.includes(c))) return { error: 'typo' };
    if (code.length === 28 && checkChar(code.slice(0, 27)) !== code[27]) return { error: 'typo' };
    return { type: code.length === 28 ? 'recovery' : 'pairing', code };
  }

  const sealWithCode = async (code, uid, purpose, value) => encrypt(await aesKey(utf8(code), uid, `kode ${purpose}`), [uid, 'code', purpose], value);
  const unsealWithCode = async (code, uid, purpose, box) => decrypt(await aesKey(utf8(code), uid, `kode ${purpose}`), [uid, 'code', purpose], box);
  // Navnet på dokumentet i pairing: den nye enhed kan finde det med koden, men navnet afslører den ikke.
  const pairingId = async (code, uid) => toHex(await derive(utf8(code), uid, 'pairing-id', 16));

  /* ---------- Claudes adgang ----------
   * Kontoens nøgle låses til broens offentlige nøgle (ECDH P-256 med en ny engangsnøgle hver gang). */
  const EC = { name: 'ECDH', namedCurve: 'P-256' };
  const bridgeKey = async (priv, pub, uid, epk) => aesKey(new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256)), uid, `bro ${epk}`);

  async function newBridgePair() {
    const pair = await subtle.generateKey(EC, true, ['deriveBits']);
    return {
      publicKey: toB64(new Uint8Array(await subtle.exportKey('raw', pair.publicKey))),
      privateKey: toB64(new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey))),
    };
  }
  async function sealForBridge(publicKey, uid, secret) {
    const pub = await subtle.importKey('raw', fromB64(publicKey), EC, false, []);
    const pair = await subtle.generateKey(EC, true, ['deriveBits']);
    const epk = toB64(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
    const { kid } = await open(secret, uid);
    return { v: V, kid, epk, ...await encrypt(await bridgeKey(pair.privateKey, pub, uid, epk), [uid, 'bridge', kid], secret) };
  }
  async function unsealForBridge(privateKey, uid, doc) {
    if (doc.v !== V) throw fail('newer');
    const priv = await subtle.importKey('pkcs8', fromB64(privateKey), EC, false, ['deriveBits']);
    const pub = await subtle.importKey('raw', fromB64(doc.epk), EC, false, []);
    return decrypt(await bridgeKey(priv, pub, uid, doc.epk), [uid, 'bridge', doc.kid], doc);
  }

  // Omtrentlig størrelse i Firestore: felternes navne og indhold plus dokumentets navn.
  function docSize(doc) {
    let n = 200;
    for (const [k, v] of Object.entries(doc)) n += k.length + 1 + (typeof v === 'string' ? utf8(v).length + 1 : v?.byteLength ?? 8);
    return n;
  }

  const Krypto = {
    V, MAX_DOC, ALPHABET, newSecret, open, noteHead, lines, reminderText, wantsReminder, newCode, formatCode, parseCode,
    sealWithCode, unsealWithCode, pairingId, newBridgePair, sealForBridge, unsealForBridge, docSize, toB64, fromB64,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Krypto;
  else root.Krypto = Krypto;
})(typeof self !== 'undefined' ? self : this);
