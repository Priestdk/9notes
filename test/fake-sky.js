/* En sky i hukommelsen til testene: samme grænseflade som den i sync.js og de samme regler som
 * i firestore.rules. Den kan afbryde efter et bestemt antal skrivninger, som når appen lukkes. */
const OLD = ['notes', 'tasks', 'lists', 'sections'];
const FIELDS = {
  e_notes: ['v', 'id', 'updatedAt', 'kid', 'iv', 'data', 'headIv', 'head'],
  e_tasks: ['v', 'id', 'updatedAt', 'kid', 'iv', 'data'],
  e_lists: ['v', 'id', 'updatedAt', 'kid', 'iv', 'data'],
  e_sections: ['v', 'id', 'updatedAt', 'kid', 'iv', 'data'],
  reminders: ['v', 'remindAt', 'updatedAt', 'kid', 'iv', 'data'],
  keys: ['v', 'state', 'kid', 'recovery', 'code', 'previous'],
  pairing: ['v', 'iv', 'data', 'expiresAt'],
  bridge: ['v', 'kid', 'epk', 'iv', 'data'],
};
const denied = (why) => Object.assign(new Error(`permission-denied: ${why}`), { code: 'permission-denied' });
const tick = () => new Promise((r) => setImmediate(r));

class Sky {
  constructor() { this.docs = new Map(); this.versions = new Map(); this.now = () => Date.now(); this.log = []; }
  read(path) { return this.docs.has(path) ? structuredClone(this.docs.get(path)) : null; }
  entries(store) {
    return [...this.docs].filter(([p]) => p.startsWith(`${store}/`)).map(([p, d]) => ({ id: p.slice(store.length + 1), data: structuredClone(d) }));
  }
  // Uden om reglerne, som serveren.
  put(path, data) { this.docs.set(path, structuredClone(data)); this.versions.set(path, (this.versions.get(path) || 0) + 1); }
  drop(path) { this.docs.delete(path); this.versions.set(path, (this.versions.get(path) || 0) + 1); }

  check(path, data) {
    const [store, id] = path.split('/');
    const account = this.docs.get('keys/account');
    if (OLD.includes(store)) { if (data && account) throw denied(`${path}: de gamle samlinger er lukket`); return; }
    if (!FIELDS[store]) throw denied(path);
    if (!data) { if (store === 'keys') throw denied('nøglen kan ikke slettes'); return; }
    const extra = Object.keys(data).filter((k) => !FIELDS[store].includes(k));
    if (extra.length) throw denied(`${path}: ${extra}`);
    if ((store.startsWith('e_') || store === 'reminders') && data.kid !== account?.kid) throw denied(`${path}: forkert kid`);
    if (store.startsWith('e_') && data.id !== id) throw denied(`${path}: forkert id`);
    if (path === 'bridge/info') throw denied(path);
  }

  // En enheds adgang. writes: så mange skrivninger lykkes, før forbindelsen ryger.
  device({ writes = Infinity } = {}) {
    const sky = this;
    const dev = {
      left: writes,
      offline: false,
      async get(path) {
        await tick();
        if (dev.offline) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        const d = sky.read(path);
        if (path.startsWith('pairing/') && d && d.expiresAt <= sky.now()) throw denied('udløbet');
        return d;
      },
      async list(store) {
        await tick();
        if (dev.offline) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        return sky.entries(store);
      },
      async hasLegacy() { await tick(); return OLD.some((s) => sky.entries(s).length); },
      // Som Firestore: læs først, skriv til sidst, og prøv igen, hvis noget læst er ændret imens.
      async tx(fn) {
        for (let attempt = 0; attempt < 20; attempt++) {
          const seen = new Map(), out = new Map();
          const result = await fn({
            async get(path) {
              if (out.size) throw new Error('En transaktion skal læse, før den skriver');
              seen.set(path, sky.versions.get(path) || 0);
              return dev.get(path);
            },
            set: (path, data) => { out.set(path, structuredClone(data)); },
            delete: (path) => { out.set(path, null); },
          });
          await tick();
          if ([...seen].some(([p, v]) => (sky.versions.get(p) || 0) !== v)) continue;
          if (!out.size) return result;
          if (dev.offline || dev.left <= 0) { dev.offline = true; throw Object.assign(new Error('afbrudt'), { code: 'unavailable' }); }
          for (const [p, d] of out) sky.check(p, d);
          dev.left--;
          for (const [p, d] of out) { if (d) sky.put(p, d); else sky.drop(p); sky.log.push([d ? 'set' : 'delete', p]); }
          return result;
        }
        throw new Error('for mange forsøg');
      },
    };
    return dev;
  }
}

// En enheds egne data: samme regler som applyRemote og nineApp.local i app.js.
class Enhed {
  constructor(records = {}) {
    this.data = Object.fromEntries(OLD.map((s) => [s, new Map((records[s] || []).map((r) => [r.id, structuredClone(r)]))]));
    this.settings = new Map();
    this.app = { getAll: async (s) => [...this.data[s].values()].map((r) => structuredClone(r)) };
    this.local = {
      get: async (_, k) => structuredClone(this.settings.get(k)),
      put: async (_, o) => { this.settings.set(o.key, structuredClone(o)); },
      delete: async (_, k) => { this.settings.delete(k); },
    };
  }
}

module.exports = { Sky, Enhed, OLD };
