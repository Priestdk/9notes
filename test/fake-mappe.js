/* En mappe i hukommelsen med samme grænseflade som den rigtige (Folder i mappe.js), til testene.
 * files: Map<sti, { text, mtime, size?, undecodable? }> med alle filer, også dem, 9Notes
 * ignorerer. Testene retter i den direkte for at efterligne ændringer udefra. size overskriver
 * tekstens længde (til store filer). undecodable: filen er ikke UTF-8, så read kaster code
 * 'undecodable' som den rigtige mappe. Mapper huskes for sig, så en mappe, som brugeren har tømt udefra, bliver
 * stående som på et rigtigt filsystem. Navne, der kun afviger i store og små bogstaver eller
 * Unicode-form, regnes som ens, som på macOS: at skrive eller flytte oven i sådan et navn er en
 * fejl her, så testene opdager det.
 * write, move og remove tjekker expect lige før de handler, som Folder-kontrakten i mappe.js
 * kræver, og kaster en fejl med code 'changed', hvis filen ikke er, som sync forventer.
 * during(op, sti) kaldes, før tjekket, i write, move og remove: testene kan dér ændre filer
 * eller noter, som om nogen gjorde det i samme øjeblik. */
const Mappe = require('../mappe.js');

const RESERVED_FILES = ['CLAUDE.md', 'AGENTS.md'];
const bytes = (text) => Buffer.byteLength(text);
const parentsOf = (path) => {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
};

// Det, list() springer over: skjulte navne, filer, der ikke er md, og CLAUDE.md og AGENTS.md øverst.
// Opgavemappen kender mappen ikke; den sorterer planen fra.
function ignored(path) {
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.')) || !/\.md$/i.test(path)) return true;
  return parts.length === 1 && RESERVED_FILES.some((f) => Mappe.nameKey(f) === Mappe.nameKey(path));
}

function createFakeFolder(initial = {}, clock = () => 0) {
  const files = new Map();
  const dirs = new Set();
  let failList = false;

  const sameName = (path) => [...files.keys()].find((p) => Mappe.nameKey(p) === Mappe.nameKey(path));
  const makeDirs = (path) => parentsOf(path).forEach((d) => dirs.add(d));
  // Fjerner mapperne over stien, der er blevet tomme, men aldrig roden.
  function pruneDirs(path) {
    for (const dir of parentsOf(path).reverse()) {
      const prefix = `${dir}/`;
      const inUse = [...files.keys(), ...dirs].some((p) => p.startsWith(prefix));
      if (inUse) return;
      dirs.delete(dir);
    }
  }
  // expect: { mtime, size } (filen skal være sådan), null (filen må ikke findes) eller undefined.
  function check(path, expect) {
    if (expect === undefined) return;
    const other = sameName(path);
    const ok = expect === null ? other === undefined
      : other === path && stat(path).mtime === expect.mtime && stat(path).size === expect.size;
    if (!ok) {
      const err = new Error(`Filen er ændret: ${path}`);
      err.code = 'changed';
      throw err;
    }
  }
  const stat = (path) => {
    const f = files.get(path);
    return { mtime: f.mtime, size: f.size ?? bytes(f.text) };
  };

  for (const [path, text] of Object.entries(initial)) {
    files.set(path, { text, mtime: clock() });
    makeDirs(path);
  }

  const folder = {
    files,
    during: null,
    failNextList() {
      failList = true;
    },
    async list() {
      if (failList) {
        failList = false;
        throw new Error('Mappen kan ikke læses');
      }
      const all = [...files.keys()];
      const tops = [...dirs, ...all.flatMap(parentsOf)].filter((d) => !d.includes('/') && !d.startsWith('.'));
      return {
        files: all.filter((p) => !ignored(p)).map((path) => ({ path, ...stat(path) })),
        dirs: [...new Set(tops)],
      };
    },
    // Filerne direkte i opgavemappen (se Folder i mappe.js).
    async listTasks(name) {
      const all = await folder.list();
      const dir = all.dirs.find((d) => Mappe.nameKey(d) === Mappe.nameKey(name)) ?? null;
      return { dir, files: all.files.filter((f) => dir && f.path.startsWith(`${dir}/`) && f.path.split('/').length === 2) };
    },
    async read(path) {
      if (!files.has(path)) throw new Error(`Findes ikke: ${path}`);
      if (files.get(path).undecodable) throw Object.assign(new Error(`Ikke UTF-8: ${path}`), { code: 'undecodable' });
      return files.get(path).text;
    },
    async write(path, text, expect) {
      if (folder.during) await folder.during('write', path);
      check(path, expect);
      const other = sameName(path);
      if (other !== undefined && other !== path) throw new Error(`Navnet er optaget: ${path} (${other})`);
      files.set(path, { text, mtime: clock() });
      makeDirs(path);
      return stat(path);
    },
    async move(from, to, expect) {
      if (folder.during) await folder.during('move', from);
      check(from, expect);
      if (!files.has(from)) throw new Error(`Findes ikke: ${from}`);
      const other = sameName(to);
      if (other !== undefined && other !== from) throw new Error(`Navnet er optaget: ${to} (${other})`);
      const f = files.get(from);
      files.delete(from);
      files.set(to, f); // en flytning beholder filens tidspunkt
      makeDirs(to);
      pruneDirs(from);
      return stat(to);
    },
    async remove(path, expect) {
      if (folder.during) await folder.during('remove', path);
      check(path, expect);
      if (!files.has(path)) throw new Error(`Findes ikke: ${path}`);
      files.delete(path);
      pruneDirs(path);
    },
  };
  return folder;
}

module.exports = { createFakeFolder };
