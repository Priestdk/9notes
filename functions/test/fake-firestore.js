/* En lille Firestore i hukommelsen med de dele af firebase-admin, broen bruger:
 * collection/doc/collection, get, where('felt', '==', '<=' eller '>', værdi), set, create, update, delete
 * select, og runTransaction med get, create, set, update og delete.
 * api.test.js tjekker, at de samme metoder findes i den rigtige firebase-admin. */

class DocSnap {
  constructor(id, data) { this.id = id; this._data = data; }
  get exists() { return this._data !== undefined; }
  data() { return this._data === undefined ? undefined : structuredClone(this._data); }
}

class DocRef {
  constructor(store, path) { this.store = store; this.path = path; this.id = path.split('/').at(-1); }
  collection(name) { return new CollectionRef(this.store, `${this.path}/${name}`); }
  async get() { return new DocSnap(this.id, this.store.get(this.path)); }
  async set(data) { this.store.set(this.path, structuredClone(data)); }
  async create(data) {
    if (this.store.has(this.path)) throw new Error(`ALREADY_EXISTS: ${this.path}`);
    this.store.set(this.path, structuredClone(data));
  }
  async delete() { this.store.delete(this.path); }
  async update(changes) {
    if (!this.store.has(this.path)) throw new Error(`NOT_FOUND: ${this.path}`);
    this.store.set(this.path, { ...this.store.get(this.path), ...structuredClone(changes) });
  }
}

class Query {
  constructor(store, path, filters = []) { this.store = store; this.path = path; this.filters = filters; }
  where(field, op, value) {
    if (!['==', '<=', '>'].includes(op)) throw new Error(`Den falske Firestore kan kun '==', '<=' og '>', ikke '${op}'`);
    return new Query(this.store, this.path, [...this.filters, [field, op, value]]);
  }
  select(...fields) { const q = new Query(this.store, this.path, this.filters); q.fields = fields; return q; }
  async get() {
    const prefix = `${this.path}/`;
    const docs = [...this.store]
      .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .filter(([, d]) => this.filters.every(([f, op, v]) => (op === '==' ? d[f] === v : d[f] != null && (op === '<=' ? d[f] <= v : d[f] > v))))
      .map(([p, d]) => new DocSnap(p.slice(prefix.length), this.fields ? Object.fromEntries(this.fields.filter((f) => f in d).map((f) => [f, d[f]])) : d));
    return { docs, empty: docs.length === 0, size: docs.length };
  }
}

class CollectionRef extends Query {
  doc(id) {
    if (!id || String(id).includes('/')) throw new Error(`Ugyldigt dokument-id: ${id}`);
    return new DocRef(this.store, `${this.path}/${id}`);
  }
}

/* En transaktion læser først og skriver til sidst, som i Firestore. Testene kan se,
 * hvor mange transaktioner der er kørt, og hvilke felter der blev skrevet. */
class Transaction {
  constructor() { this.writes = []; }
  async get(ref) {
    if (this.writes.length) throw new Error('En transaktion skal læse, før den skriver');
    return ref.get();
  }
  update(ref, changes) { this.writes.push([ref, changes, 'update']); return this; }
  create(ref, data) { this.writes.push([ref, data, 'create']); return this; }
  set(ref, data) { this.writes.push([ref, data, 'set']); return this; }
  delete(ref) { this.writes.push([ref, {}, 'delete']); return this; }
}

export class FakeFirestore {
  constructor() { this.store = new Map(); this.transactions = []; }
  collection(name) { return new CollectionRef(this.store, name); }
  async runTransaction(fn) {
    const tx = new Transaction();
    const result = await fn(tx);
    for (const [ref, changes, how] of tx.writes) await ref[how](changes);
    this.transactions.push(tx.writes.map(([ref, changes]) => [ref.path, Object.keys(changes).sort()]));
    return result;
  }
  // Hjælpere til testene
  put(path, data) { this.store.set(path, structuredClone(data)); }
  read(path) { return this.store.has(path) ? structuredClone(this.store.get(path)) : undefined; }
}
