// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Md = require('../md.js');

test('overskrifter, afsnit og linjeskift', () => {
  assert.strictEqual(Md.toHtml('# Titel\n\nLinje et\nLinje to\n\n#### Lille\n'),
    '<h1>Titel</h1><p>Linje et<br>Linje to</p><h4>Lille</h4>');
  assert.strictEqual(Md.toMd('<h1>Titel</h1><p>Linje et<br>Linje to</p><h4>Lille</h4>'),
    '# Titel\n\nLinje et\nLinje to\n\n#### Lille\n');
});

test('fed, kursiv og understreget', () => {
  assert.strictEqual(Md.toHtml('**fed** *kursiv* __også fed__ _også kursiv_ <u>under</u>'),
    '<p><b>fed</b> <i>kursiv</i> <b>også fed</b> <i>også kursiv</i> <u>under</u></p>');
  assert.strictEqual(Md.toMd('<p><b>fed</b> <i>kursiv</i> <u>under</u></p>'), '**fed** *kursiv* <u>under</u>\n');
});

test('indlejret formatering går begge veje', () => {
  for (const html of [
    '<p><b><i>x</i></b></p>', '<p><i><b>x</b></i></p>', '<p><i>a <b>b</b></i></p>', '<p><b>a <i>b</i> c</b></p>',
    '<p><u><b>a</b></u> <b><u>b</u></b></p>', '<p><b>a<br>b</b></p>',
  ]) assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
});

test('en * midt i et ord deler ikke et ** (markdowns 3-regel)', () => {
  for (const html of ['<p><b>a<i>b</i></b></p>', '<p><i>a<b>b</b></i></p>', '<p><i>a<b>b</b>c</i></p>'])
    assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
  // Naboerne samles, før der skrives.
  assert.strictEqual(Md.toHtml(Md.toMd('<p><b>a</b><b><i>b</i></b></p>')), '<p><b>a<i>b</i></b></p>');
  assert.strictEqual(Md.toHtml('*foo**bar**baz*'), '<p><i>foo<b>bar</b>baz</i></p>');
});

test('stjerner og understreger, der ikke er formatering, står som tekst', () => {
  assert.strictEqual(Md.toHtml('2 * 3 * 4 og fil_navn_her **halv'), '<p>2 * 3 * 4 og fil_navn_her **halv</p>');
  assert.strictEqual(Md.toHtml('<u>uden slut **a**'), '<p>&lt;u&gt;uden slut <b>a</b></p>');
  assert.strictEqual(Md.toHtml('**a <u>b** c</u>'), '<p>**a <u>b** c</u></p>');
});

test('mellemrum og linjeskift flyttes uden for fed og kursiv, og ens naboer samles', () => {
  assert.strictEqual(Md.toMd('<p><b>fed </b>tekst<i><br></i></p>'), '**fed** tekst\n<br>\n');
  assert.strictEqual(Md.toMd('<p><b>a</b><b>b</b> <b><b>c</b></b></p>'), '**ab** **c**\n');
});

test('tomme afsnit og tomme linjer går begge veje', () => {
  for (const html of [
    '<h1><br></h1>', '<h1>T</h1><p><br></p><p>a</p><p><br></p>', '<p>a<br><br>b</p>', '<p>a<br></p>',
    '<p><br>a</p>', '<p><br><br></p>', '<h2>a<br>b</h2>',
  ]) assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
});

test('tegn escapes i html og afkodes i md', () => {
  assert.strictEqual(Md.toHtml('a < b & c > d'), '<p>a &lt; b &amp; c &gt; d</p>');
  assert.strictEqual(Md.toMd('<p>a &lt; b &amp; c &gt; d&nbsp;e</p>'), 'a < b & c > d\u00a0e\n');
});

test('normalize fjerner attributter og pakker span, font og a ud', () => {
  assert.strictEqual(
    Md.normalize('<p style="a>b"><span class="x">A</span> <font color="red"><a href="https://x.dk">b</a></font><br/>&nbsp;</p>'),
    '<p>A b<br>\u00a0</p>');
});

test('frontmatter bevares ordret', () => {
  const text = '---\nopdateret: 2026-12-21\ntags: [a, b]\n---\n# Om\n';
  assert.deepStrictEqual(Md.splitFrontmatter(text), { frontmatter: '---\nopdateret: 2026-12-21\ntags: [a, b]\n---\n', body: '# Om\n' });
  assert.strictEqual(Md.noteToFile(Md.fileToNote(text)), text);
});

test('frontmatter uden slutlinje er almindelig tekst, og uden indhold tilføjes intet', () => {
  assert.deepStrictEqual(Md.splitFrontmatter('---\na: 1\n'), { frontmatter: null, body: '---\na: 1\n' });
  assert.strictEqual(Md.noteToFile(Md.fileToNote('---\na: 1\n---\n')), '---\na: 1\n---\n');
  assert.strictEqual(Md.noteToFile({ html: '<p>x</p>', frontmatter: '---\na: 1\n---' }), '---\na: 1\n---\nx\n');
});

test('titel er første tekstlinje', () => {
  assert.strictEqual(Md.title('<h1><br></h1><p>Første <b>linje</b></p>'), 'Første linje');
  assert.strictEqual(Md.title('<table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></tbody></table>'), 'a b');
  assert.strictEqual(Md.title('<h1><br></h1>'), '');
});

test('CRLF og BOM fjernes ved læsning', () => {
  assert.strictEqual(Md.fileToNote('\uFEFF# A\r\n\r\nB\r\n').html, '<h1>A</h1><p>B</p>');
});

test('indrykkede lister begge veje', () => {
  const md = '- a\n    - b\n1. c\n2. d\n';
  const html = '<ul><li>a<ul><li>b</li></ul></li></ul><ol><li>c</li><li>d</li></ol>';
  assert.strictEqual(Md.toHtml(md), html);
  assert.strictEqual(Md.toHtml(Md.toMd(html)), html);
  assert.strictEqual(Md.toHtml('* a\n+ b\n'), '<ul><li>a</li><li>b</li></ul>');
});

test('tabel med fed første række', () => {
  const html = '<table><tbody><tr><td><b>Navn</b></td><td><b>Antal</b></td></tr><tr><td>Æg</td><td>6<br>store</td></tr></tbody></table>';
  assert.strictEqual(Md.toMd(html), '| Navn | Antal |\n| --- | --- |\n| Æg | 6<br>store |\n');
  assert.strictEqual(Md.toHtml(Md.toMd(html)), html);
});

test('tabel uden fed første række får tom overskrift, som fjernes igen', () => {
  const html = '<table><tbody><tr><td>a</td><td>b</td></tr></tbody></table>';
  assert.strictEqual(Md.toHtml(Md.toMd(html)), html);
});

test('kodeblok, citat, links og overskrift 5 står som tekst og skrives tilbage tegn for tegn', () => {
  const md = '```js\nconst a = **1**;\n\nx\n```\n\n> citat\n> linje 2\n\nSe [[Om mig]] og [tekst](https://x.dk/a_b_c).\n\n##### Lille\n';
  assert.strictEqual(Md.toMd(Md.toHtml(md)), md);
});

test('almindelig tekst med md-tegn overlever', () => {
  for (const html of ['<p>- ikke en liste</p>', '<p>2 * 3 * 4</p>', '<p># ikke overskrift</p>', '<p>a | b</p>',
    '<p>&lt;u&gt;ikke understreget&lt;/u&gt;</p>', '<p>C:\\mappe\\*</p>', '<p>a<br><br>b</p>', '<p>_x_</p>'])
    assert.strictEqual(Md.normalize(Md.toHtml(Md.toMd(html))), Md.normalize(html), html);
});

// Al indlejring af fed, kursiv og understreget op til en vis størrelse prøves igennem.
function formatted(maxSize, atoms, tags) {
  const trees = [[]];
  const forests = [['']];
  for (let n = 1; n <= maxSize; n++) {
    trees[n] = n === 1 ? atoms : tags.flatMap((t) => forests[n - 1].map((f) => `<${t}>${f}</${t}>`));
    forests[n] = [];
    for (let k = 1; k <= n; k++) for (const a of trees[k]) for (const b of forests[n - k]) forests[n].push(a + b);
  }
  return forests.slice(1).flat();
}

test('alt, hvad editoren kan lave, kommer uændret tilbage (fed, kursiv og understreget i alle kombinationer)', () => {
  const roundTrip = (html) => Md.normalize(Md.toHtml(Md.toMd(html)));
  const failures = [];
  const check = (html) => { if (roundTrip(html) !== Md.normalize(html)) failures.push(html); };
  for (const f of formatted(4, ['a', ' ', '.', '*', '_'], ['b', 'i', 'u'])) check(`<p>${f}</p>`);
  for (const f of formatted(5, ['a', ' ', '*'], ['b', 'i', 'u'])) check(`<p>${f}</p>`);
  for (const f of formatted(6, ['a', '*'], ['b', 'i'])) check(`<p>${f}</p>`);
  for (const f of formatted(4, ['a', ' ', '*', '<br>'], ['b', 'i', 'u'])) check(`<p>${f}</p>`);
  for (const f of formatted(3, ['a', ' ', '.', '*', '_', '#', '-', '|', '\\', '&lt;u&gt;'], ['b', 'i'])) {
    check(`<h2>${f}</h2>`);
    check(`<ul><li>${f}<ul><li>${f}</li></ul></li></ul>`);
    check(`<table><tbody><tr><td>${f}</td></tr><tr><td>${f}</td></tr></tbody></table>`);
  }
  assert.deepStrictEqual(failures.slice(0, 10), [], `${failures.length} fejl`);
});

test('lister: tomme punkter, linjeskift, tekst efter en underliste og lister i træk', () => {
  for (const html of [
    '<ul><li><br></li><li>a<br>b</li><li>a<br></li></ul>',
    '<ul><li>a<ul><li>b</li></ul>c</li></ul>',
    '<ul><li><ul><li>b</li></ul></li></ul>',
    '<ul><li>a</li></ul><ul><li>b</li></ul><ol><li>c</li></ol><ol><li>d</li></ol>',
    '<ol><li>a<ol><li>b<ul><li>c</li></ul></li></ol></li><li>d</li></ol>',
    '<ul><li>- a</li><li>[ ] b</li><li>1. c</li></ul>',
  ]) assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
});

test('tabeller: tomme celler, | i teksten og rækker af forskellig længde', () => {
  for (const html of [
    '<table><tbody><tr><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td></tr></tbody></table>',
    '<table><tbody><tr><td><b>a</b></td><td><br></td></tr><tr><td>x | y</td><td>`a|b`</td></tr></tbody></table>',
    '<table><tbody><tr><td>a</td></tr><tr><td>b</td><td>c</td></tr></tbody></table>',
  ]) assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
});

test('md, 9Notes ikke kan vise, skrives tilbage tegn for tegn', () => {
  for (const md of [
    '---\n\na\n',
    '---\na: 1\n',
    '- [ ] opgave\n- [x] færdig\n    detaljer\n',
    '<div>\n**ikke fed**\n</div>\n',
    'Tekst\n```\nkode  med   mellemrum\n    indrykket\n```\nmere\n',
    '```go\nfunc f() {\n\treturn\t1 \t\n}\n```\n',
    '```\nikke lukket\n\n*x*\n',
    '`<br>` og `**` og ~~slettet~~ og ![billede](a_b_.png)\n',
    '###### Seks\n\n> **citat**\n',
  ]) assert.strictEqual(Md.toMd(Md.toHtml(md)), md, md);
});

test('en note, der starter med ---, bliver ikke til frontmatter', () => {
  const html = '<p>---</p><p>a</p><p>---</p>';
  const file = Md.noteToFile({ html, frontmatter: null });
  assert.strictEqual(Md.normalize(Md.fileToNote(file).html), html);
});

test('normalize ensretter kun det, der ser ens ud', () => {
  assert.strictEqual(Md.normalize('a<div>b</div>'), '<p>a</p><p>b</p>');
  assert.strictEqual(Md.normalize('<p><b>a </b><b></b><i>  b</i></p>'), '<p><b>a</b> <i>b</i></p>');
  assert.notStrictEqual(Md.normalize('<p>a*</p>'), Md.normalize('<p>a</p>'));
  assert.notStrictEqual(Md.normalize('<p><u>a </u>b</p>'), Md.normalize('<p><u>a</u> b</p>'));
});

test('webadresser og <links> står som tekst, også med _ og *', () => {
  for (const md of [
    'Se <https://x.dk/_a_/b>\n',
    'https://x.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=_x_&file=a\n',
    '**https://x.dk/a_b** og www.x.dk/_a_. og <mailto:a_b_@x.dk>\n',
  ]) assert.strictEqual(Md.toMd(Md.toHtml(md)), md, md);
});

test('nummererede lister, der ikke starter med 1, står som tekst', () => {
  for (const md of ['2024. tekst\n', '5. a\n6. b\n'])
    assert.strictEqual(Md.toMd(Md.toHtml(md)), md, md);
  assert.strictEqual(Md.toHtml('5. a\n'), '<p>5. a</p>');
});

test('løse lister med afsnit i punkterne bliver ved med at være én liste', () => {
  const md = '1. **Første skridt**\n\n   Forklaring her.\n\n2. **Andet skridt**\n\n   Mere forklaring.\n';
  assert.strictEqual(Md.toHtml(md),
    '<ol><li><b>Første skridt</b><br><br>Forklaring her.<br></li><li><b>Andet skridt</b><br><br>Mere forklaring.</li></ol>');
  assert.strictEqual(Md.toMd(Md.toHtml(md)), md);
  for (const m of ['- a\n\n- b\n', '- a\n    - b\n\n  mere\n- c\n', '- a\n\n\n- b\n'])
    assert.strictEqual(Md.toMd(Md.toHtml(m)), m, m);
  // To lister i træk skilles ad med et andet tegn.
  for (const html of ['<ul><li>a</li></ul><ul><li>b</li></ul>', '<ol><li>a</li></ol><ol><li>b</li></ol>',
    '<ul><li>a<br></li><li>b<br><br></li></ul><p>c</p>', '<ul><li>a<ul><li>b</li></ul><br>c</li></ul>', '<ul><li>a</li></ul><p>&nbsp; &nbsp; b</p>'])
    assert.strictEqual(Md.normalize(Md.toHtml(Md.toMd(html))), Md.normalize(html), html);
});

test('kode, citater og html inde i et punkt skrives tilbage tegn for tegn', () => {
  for (const md of [
    '1. a\n\n   ~~~\n   x = _a_ + __b__\n   ~~~\n',
    '- a\n\n  ~~~\n  _x_\n  ~~~\n',
    '- a\n\n      kode _x_ her\n',
    '- a\n\n      y = 1\n',
    '1. a\n\n   ```\n   x = _a_\n\n       y\n   ```\n',
    '- a\n\n  > citat _x_\n',
    '- a\n  ```\n  - ikke et punkt *x*\n  ```\n- b\n',
    '- a\n\n  <div>\n  *x*\n  </div>\n\n- b\n',
    '- a\n\n  | x | _y_ |\n  | --- | --- |\n',
    '1. **Trin**\n\n   ```sh\n   npm i\n   ```\n\n2. Færdig\n',
  ]) assert.strictEqual(Md.toMd(Md.toHtml(md)), md, md);
});

test('ordret indhold i et punkt escapes aldrig, heller ikke når teksten omkring skal', () => {
  const fence = '  ~~~\n  x = _a_ + __b__\n  ~~~\n';
  const indented = '      _x_ *y*\n';
  for (const md of [`- \\*stjerne\\*\n\n${fence}`, `- \\*stjerne\\*\n\n${indented}`])
    assert.strictEqual(Md.toMd(Md.toHtml(md)), md, md);
  // Efter en rettelse i 9Notes, hvor punktets tekst får stjerner, står koden stadig ordret.
  for (const [md, code] of [[`- a\n\n${fence}`, fence], [`- a\n\n${indented}`, indented], [`a\n~~~\n_x_\n~~~\n`, '~~~\n_x_\n~~~\n']]) {
    const edited = Md.toHtml(md).replace('a', 'a *nyt*');
    const out = Md.toMd(edited);
    assert.ok(out.includes(code), out);
    assert.strictEqual(Md.normalize(Md.toHtml(out)), Md.normalize(edited));
  }
});

test('tabulatorer i kode i et punkt bevares', () => {
  for (const md of ['- a\n\n  ```make\n  all:\n  \tgcc x\n  ```\n', '- a\n\n  ~~~\n  \tx\n  ~~~\n'])
    assert.strictEqual(Md.toMd(Md.toHtml(md)), md, JSON.stringify(md));
});

// Tilfældige lister og afsnit, der blander ordret indhold (kode, citater, html, overskrift 5)
// med tekst, der skal escapes. Uændret skal de komme tilbage byte for byte. Efter fed, kursiv
// eller understregning på et ord i én ordret linje skal alle andre ordrette dele stå ordret.
test('lister med kode og tekst, der skal escapes, i tilfældige blandinger', () => {
  let seed = 7;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const pick = (a) => a[rnd(a.length)];
  // w er et ord, der kun står ét sted, så det kan få formatering i html'en. I en kodeblok kan
  // formateringen også ramme den første eller den lukkende linje (se fence).
  const raw = [
    (p, w) => [`${p}~~~`, `${p}x = _a_ + __b__ * 2 ${w}`, `${p}~~~`],
    (p, w) => [`${p}\`\`\`make`, `${p}all: ${w}`, '', `${p}\tgcc *.c # _x_ ${w}`, `${p}\`\`\``],
    (p, w) => [`${p}    kode _x_ *y* ${w}`],
    (p, w) => [`${p}> citat _x_ \\* ${w}`],
    (p, w) => [`${p}<div>`, `${p}*x* ${w}`, `${p}</div>`],
    (p, w) => [`${p}##### Lille _x_ ${w}`],
  ];
  const text = ['a', '**b**', '\\*stjerne\\*', 'x \\_y\\_ z', 'c <u>d</u>'];
  for (let k = 0; k < 1500; k++) {
    const segments = []; // ordrette dele: [ord, linjer, rettelser i html'en]
    const block = (p) => {
      if (!rnd(4)) return [p + pick(text)];
      const w = `q${segments.length}z`;
      const lines = pick(raw)(p, w);
      const t = pick(['b', 'i', 'u']);
      const tag = (s) => `<${t}>${s}</${t}>`;
      const edits = [[w, tag(w)]];
      const fence = /^ *(~~~|```)/.exec(lines[0])?.[1];
      if (fence) {
        const open = lines[0].trim();
        const second = lines[1].trim(); // indeholder w, så rettelsen rammer denne kodeblok
        edits.push([`${open}<br>${second}`, `${tag(open)}<br>${second}`],
          [`${w}<br>${fence}`, `${w}<br>${tag(fence)}`], [`${w}<br>${fence}`, tag(`${w}<br>${fence}`)]);
      }
      segments.push([w, lines.join('\n') + '\n', edits]);
      return lines;
    };
    const out = [];
    if (rnd(4)) {
      const ol = rnd(2);
      for (let n = 1, items = 1 + rnd(3); n <= items; n++) {
        const marker = ol ? `${n}.` : '-';
        const pad = ' '.repeat(marker.length + 1);
        out.push(`${marker} ${pick(text)}`);
        for (let b = 0, nb = rnd(3); b < nb; b++) out.push('', ...block(pad));
        if (n < items && rnd(2)) out.push('');
      }
    } else {
      for (let b = 0, nb = 1 + rnd(4); b < nb; b++) out.push(...(b ? [''] : []), ...block(''));
    }
    const md = out.join('\n') + '\n';
    const html = Md.toHtml(md);
    assert.strictEqual(Md.toMd(html), md, JSON.stringify(md));
    if (!segments.length) continue;
    const [w, , edits] = pick(segments);
    const [from, to] = pick(edits);
    const edited = html.replace(from, to);
    assert.notStrictEqual(edited, html, from);
    const written = Md.toMd(edited);
    const msg = JSON.stringify({ md, edited, written });
    assert.strictEqual(Md.normalize(Md.toHtml(written)), Md.normalize(edited), msg);
    for (const [v, lines] of segments) if (v !== w) assert.ok(written.includes(lines), msg);
  }
});

// Formatering på én ordret linje (fx fed i et citat eller i en kodeblok) må ikke få andre,
// urørte ordrette linjer til at blive escapet, hverken i samme liste eller øverst i noten.
test('fed og kursiv på én ordret linje ændrer ikke anden ordret tekst', () => {
  const code = (p) => `${p}~~~\n${p}x = _a_ + __b__\n${p}~~~\n`;
  for (const [md, from, to, untouched] of [
    [`- a\n\n  > hej\n- b\n\n${code('  ')}`, 'hej', '<b>hej</b>', code('  ')],
    [`- a\n\n  ## Hoved\n- b\n\n${code('  ')}`, 'Hoved', '<i>Hoved</i>', code('  ')],
    [`- a\n\n  ~~~\n  y = 1\n  ~~~\n- b\n\n${code('  ')}`, 'y = 1', '<b>y</b> = 1', code('  ')],
    [`> hej\n\n${code('')}`, 'hej', '<b>hej</b>', code('')],
    [`## Hoved\n\n${code('')}`, 'Hoved', '<i>Hoved</i>', code('')],
    [`~~~\ny = 1\n~~~\n\n${code('')}`, 'y = 1', '<b>y</b> = 1', code('')],
    [`~~~\ny = 1\n~~~\n${code('')}`, 'y = 1', '<b>y</b> = 1', code('')],
    // Fed på den lukkende linje i en kodeblok, med en urørt kodeblok lige efter.
    [`- a\n\n  ~~~\n  y = 1\n  ~~~\n\n${code('  ')}`, 'y = 1<br>~~~', 'y = 1<br><b>~~~</b>', code('  ')],
    [`~~~\ny = 1\n~~~\n${code('')}`, 'y = 1<br>~~~', 'y = 1<br><b>~~~</b>', code('')],
  ]) {
    const edited = Md.toHtml(md).replace(from, to);
    assert.notStrictEqual(edited, Md.toHtml(md), md);
    const out = Md.toMd(edited);
    assert.ok(out.includes(untouched), JSON.stringify(out));
    assert.strictEqual(Md.normalize(Md.toHtml(out)), Md.normalize(edited), JSON.stringify(out));
  }
});

test('ugyldige html-entiteter bliver stående som tekst', () => {
  // Et tal uden for Unicode og et navn fra Object.prototype må ikke give en fejl eller en funktion.
  assert.strictEqual(Md.toMd('<p>a &#99999999; b</p>'), 'a &#99999999; b\n');
  assert.strictEqual(Md.normalize('<p>a &#99999999; b</p>'), '<p>a &amp;#99999999; b</p>');
  assert.strictEqual(Md.toMd('<p>a &#x110000; b</p>'), 'a &#x110000; b\n');
  assert.strictEqual(Md.toMd('<p>a &constructor; b</p>'), 'a &constructor; b\n');
  assert.strictEqual(Md.normalize('<p>a &constructor; &toString; b</p>'), '<p>a &amp;constructor; &amp;toString; b</p>');
});

test('html-entiteter i en fil vises som tegn', () => {
  assert.strictEqual(Md.toHtml('A &amp; B &quot;c&quot; &#42;x&#x2a;\n'), '<p>A &amp; B "c" *x*</p>');
  assert.strictEqual(Md.toHtml('a&nbsp;b\n'), '<p>a\u00a0b</p>');
  assert.strictEqual(Md.toHtml('# Q&amp;A\n'), '<h1>Q&amp;A</h1>');
  // Kode, webadresser og det, der ville ændre betydning i filen, står, som det er skrevet.
  for (const s of ['`&amp;`', 'https://x.dk/?a=1&amp;b=2', '&lt;div&gt;', '&amp;lt;', '&#60;b&#62;', '&#10;', '&ukendt;']) {
    const html = Md.toHtml(`x ${s}\n`);
    assert.strictEqual(html, `<p>x ${s.replace(/&/g, '&amp;')}</p>`);
    assert.strictEqual(Md.toMd(html), `x ${s}\n`);
  }
  // Skriver man selv &amp; i en note, bliver det ved med at stå sådan.
  for (const html of ['<p>skriv &amp;amp; her</p>', '<p><b>&amp;#42;</b> x</p>', '<table><tbody><tr><td>&amp;nbsp;</td></tr></tbody></table>']) {
    assert.strictEqual(Md.normalize(Md.toHtml(Md.toMd(html))), Md.normalize(html), Md.toMd(html));
  }
  assert.strictEqual(Md.toMd('<p>skriv &amp;amp; her</p>'), 'skriv \\&amp; her\n');
});

test('en tabel, der starter på punktets første linje, står ordret', () => {
  const md = '- | x | _y_ |\n  | - | - |\n  | __1__ | 2 |\n- b\n';
  assert.match(Md.toHtml(md), /\| x \| _y_ \|<br>\| - \| - \|<br>\| __1__ \| 2 \|/);
  assert.strictEqual(Md.toMd(Md.toHtml(md)), md);
});
