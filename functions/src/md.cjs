/* Md: oversætter mellem editorens html og markdown, så noter kan ligge som md-filer.
 * Editoren laver kun p, h1–h4, b, i, u, br, ul, ol, li, table, tbody, tr og td.
 * Der bruges ingen DOM, så modulet også kører i Node (se testene).
 *
 * Tomme linjer: blokke skilles af en tom linje i md. En tom linje, der hører til selve
 * noten (et tomt afsnit eller Shift+Enter to gange), skrives som en linje med "<br>".
 *
 * Md, som editoren ikke kan vise (kodeblokke, citater, ---, html, overskrift 5–6, lister med
 * [ ], links og kode), står som almindelig tekst i noten og skrives tilbage tegn for tegn.
 *
 * toMd skriver hver blok på den pæneste måde, der kommer uændret tilbage gennem toHtml:
 * først ordret, så med \ foran de md-tegn, der skal stå som tekst, og til sidst med fed og
 * kursiv som <b> og <i>, hvor ** og * ikke kan bruges. */
(function (root) {
  /* ---------- Html ---------- */

  const TAG_RE = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*\s*\/?>/g;
  const VOID_TAGS = /^(br|hr|img|input|meta)$/;
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

  // En entitet, der ikke findes (fx &constructor;), eller et tal uden for Unicode bliver stående
  // som tekst. Ellers ville en enkelt note få planen til at fejle ved hver afstemning.
  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== '#') return Object.hasOwn(ENTITIES, e) ? ENTITIES[e] : all;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Html til et træ af { tag, kids } og tekster. Attributter gemmes ikke.
  function parse(html) {
    const top = { tag: '', kids: [] };
    const stack = [top];
    let pos = 0;
    const text = (end) => {
      if (end > pos) stack[stack.length - 1].kids.push(decode(html.slice(pos, end)));
    };
    for (const m of html.matchAll(TAG_RE)) {
      text(m.index);
      pos = m.index + m[0].length;
      if (!m[2]) continue; // kommentar
      const tag = m[2].toLowerCase();
      if (m[1]) {
        const i = stack.map((n) => n.tag).lastIndexOf(tag);
        if (i > 0) stack.length = i;
        continue;
      }
      const node = { tag, kids: [] };
      stack[stack.length - 1].kids.push(node);
      if (!VOID_TAGS.test(tag)) stack.push(node);
    }
    text(html.length);
    return top.kids;
  }

  // Samme linjedeling som textLines() i app.js.
  function title(html) {
    const read = (n) => {
      if (typeof n === 'string') return n;
      if (n.tag === 'br') return '\n';
      const inner = n.kids.map(read).join('');
      if (/^(p|h[1-4]|li|div)$/.test(n.tag)) return inner + '\n';
      if (/^(ul|ol|tr)$/.test(n.tag)) return '\n' + inner;
      return n.tag === 'td' ? inner + ' ' : inner;
    };
    return parse(String(html || '')).map(read).join('').split('\n').map((s) => s.trim()).find(Boolean) || '';
  }

  /* ---------- Ensretning ----------
   * Html, der ser ens ud i editoren, får samme form, både før toMd skriver, og i normalize:
   * blokkene er p, h1–h4, ul, ol og table, og inde i dem kun tekst, br, b, i og u.
   * Mellemrum, som browseren ikke viser, fjernes. Mellemrum og linjeskift i kanten af fed og
   * kursiv flyttes udenfor. Tomme og dobbelte b, i og u fjernes, og ens naboer samles. */

  const BR = { tag: 'br', kids: [] };
  const MARK_TAGS = /^(b|i|u)$/;
  const LIST_TAGS = /^(ul|ol)$/;
  const BLOCK_TAGS = /^(p|div|h[1-6]|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|blockquote|pre|section|article|header|footer)$/;
  const isBlock = (n) => typeof n !== 'string' && BLOCK_TAGS.test(n.tag);
  const isSoleBreak = (kids) => kids.length === 1 && kids[0].tag === 'br';

  // Kun tekst, br, b, i og u bliver tilbage. Andre tags pakkes ud.
  function flattenInline(nodes) {
    return nodes.flatMap((n) => {
      if (typeof n === 'string') return [n.replace(/\r\n?|\n/g, ' ')];
      if (n.tag === 'br') return [BR];
      const kids = flattenInline(n.kids);
      return MARK_TAGS.test(n.tag) ? [{ tag: n.tag, kids }] : kids;
    });
  }

  // Som browseren: flere mellemrum i træk bliver til ét, og mellemrum og tabulatorer i starten
  // og slutningen af en linje vises ikke. Hårde mellemrum (&nbsp;) bliver stående.
  function collapseSpaces(nodes) {
    const texts = []; // tekststeder i rækkefølge; null er et linjeskift
    const walk = (list) => list.forEach((n, i) => {
      if (typeof n === 'string') texts.push({ list, i });
      else if (n.tag === 'br') texts.push(null);
      else walk(n.kids);
    });
    walk(nodes);
    let afterSpace = true;
    let lineStart = true;
    for (const t of texts) {
      if (!t) { afterSpace = lineStart = true; continue; }
      let s = '';
      for (const c of t.list[t.i]) {
        if ((c === ' ' && afterSpace) || (c === '\t' && lineStart)) continue;
        s += c;
        afterSpace = c === ' ';
        lineStart = false;
      }
      t.list[t.i] = s;
    }
    let atLineEnd = true;
    for (let k = texts.length - 1; k >= 0; k--) {
      const t = texts[k];
      if (!t) { atLineEnd = true; continue; }
      if (!atLineEnd) continue;
      t.list[t.i] = t.list[t.i].replace(/[ \t]+$/, '');
      if (t.list[t.i]) atLineEnd = false;
    }
  }

  function tidy(nodes, active = new Set()) {
    const out = [];
    const push = (n) => {
      const prev = out[out.length - 1];
      if (typeof n === 'string') {
        if (!n) return;
        if (typeof prev === 'string') out[out.length - 1] = prev + n;
        else out.push(n);
      } else if (n.tag !== 'br' && prev?.tag === n.tag) {
        // <b>a</b><b>b</b> må ikke blive til **a****b**.
        out[out.length - 1] = { tag: n.tag, kids: tidy([...prev.kids, ...n.kids], new Set(active).add(n.tag)) };
      } else out.push(n);
    };
    for (const n of nodes) {
      if (typeof n === 'string' || n.tag === 'br') { push(n); continue; }
      if (active.has(n.tag)) { tidy(n.kids, active).forEach(push); continue; }
      const kids = tidy(n.kids, new Set(active).add(n.tag));
      if (n.tag === 'u') { if (kids.length) push({ tag: 'u', kids }); continue; }
      // Mellemrum og linjeskift i kanten af fed og kursiv flyttes udenfor, ellers læses ** som tekst.
      const before = [];
      const after = [];
      while (kids.length && (kids[0].tag === 'br' || /^\s/.test(kids[0]))) {
        const [, space, rest] = kids[0].tag === 'br' ? [, BR, ''] : /^(\s+)([\s\S]*)$/.exec(kids[0]);
        before.push(space);
        if (rest) kids[0] = rest; else kids.shift();
      }
      while (kids.length && (kids[kids.length - 1].tag === 'br' || /\s$/.test(kids[kids.length - 1]))) {
        const last = kids[kids.length - 1];
        const [, rest, space] = last.tag === 'br' ? [, '', BR] : /^([\s\S]*?)(\s+)$/.exec(last);
        after.unshift(space);
        if (rest) kids[kids.length - 1] = rest; else kids.pop();
      }
      before.forEach(push);
      if (kids.length) push({ tag: n.tag, kids });
      after.forEach(push);
    }
    return out;
  }

  function inlineKids(nodes) {
    const kids = flattenInline(nodes);
    collapseSpaces(kids);
    return tidy(kids);
  }

  // Blokkene øverst. Løs tekst samles i afsnit, og div og lignende pakkes ud.
  function canonBlocks(nodes) {
    const out = [];
    let run = [];
    const flush = () => {
      const kids = inlineKids(run);
      if (kids.length) out.push({ tag: 'p', kids });
      run = [];
    };
    for (const n of nodes) {
      if (!isBlock(n)) { run.push(n); continue; }
      flush();
      const simple = !n.kids.some(isBlock);
      if (LIST_TAGS.test(n.tag) || n.tag === 'li') {
        const list = canonList(n.tag === 'li' ? { tag: 'ul', kids: [n] } : n);
        if (list) out.push(list);
      } else if (n.tag === 'table') {
        const table = canonTable(n);
        if (table) out.push(table);
      } else if (simple && /^(p|h[1-6])$/.test(n.tag)) {
        const kids = inlineKids(n.kids);
        if (kids.length) out.push({ tag: /^h[56]$/.test(n.tag) ? 'h4' : n.tag, kids });
      } else out.push(...canonBlocks(n.kids));
    }
    flush();
    return out;
  }

  // Ens lister lige efter hinanden i et punkt samles til én.
  function addList(parts, list) {
    if (!list) return;
    const last = parts[parts.length - 1];
    if (last?.tag === list.tag) last.items.push(...list.items);
    else parts.push(list);
  }

  // Et punkt er en række dele: tekst ({ kids }) og underlister ({ tag, items }).
  function canonItem(nodes) {
    const parts = [];
    let run = [];
    const flush = () => {
      const kids = inlineKids(run);
      if (kids.length) parts.push({ kids });
      run = [];
    };
    for (const n of nodes) {
      if (typeof n !== 'string' && LIST_TAGS.test(n.tag)) { flush(); addList(parts, canonList(n)); }
      else if (isBlock(n)) { if (run.length) run.push(BR); run.push(...n.kids); }
      else run.push(n);
    }
    flush();
    return parts.length ? parts : [{ kids: [BR] }];
  }

  function canonList(n) {
    const items = [];
    for (const k of n.kids) {
      if (typeof k === 'string' && /^[ \t\r\n]*$/.test(k)) continue;
      if (k.tag === 'li') items.push(canonItem(k.kids));
      else if (LIST_TAGS.test(k.tag)) {
        // En liste direkte i en liste hører til punktet før.
        if (!items.length) items.push([]);
        addList(items[items.length - 1], canonList(k));
      } else items.push(canonItem([k]));
    }
    return items.length ? { tag: n.tag, items } : null;
  }

  function canonTable(n) {
    const rows = [];
    const walk = (nodes) => nodes.forEach((k) => {
      if (typeof k === 'string') return;
      if (/^(thead|tbody|tfoot)$/.test(k.tag)) walk(k.kids);
      else if (k.tag === 'tr') {
        const cells = k.kids.filter((c) => c.tag === 'td' || c.tag === 'th').map((c) => {
          const kids = inlineKids(c.kids);
          return kids.length ? kids : [BR];
        });
        if (cells.length) rows.push(cells);
      }
    });
    walk(n.kids);
    return rows.length ? { tag: 'table', rows } : null;
  }

  const inlineHtml = (nodes) => nodes.map((n) => {
    if (typeof n === 'string') return escape(n);
    return n.tag === 'br' ? '<br>' : `<${n.tag}>${inlineHtml(n.kids)}</${n.tag}>`;
  }).join('');

  function blockHtml(b) {
    if (b.items) {
      const item = (parts) => `<li>${parts.map((p) => (p.items ? blockHtml(p) : inlineHtml(p.kids))).join('')}</li>`;
      return `<${b.tag}>${b.items.map(item).join('')}</${b.tag}>`;
    }
    if (b.rows) {
      const row = (cells) => `<tr>${cells.map((c) => `<td>${inlineHtml(c)}</td>`).join('')}</tr>`;
      return `<table><tbody>${b.rows.map(row).join('')}</tbody></table>`;
    }
    return `<${b.tag}>${inlineHtml(b.kids)}</${b.tag}>`;
  }

  function normalize(html) {
    return canonBlocks(parse(String(html || ''))).map(blockHtml).join('');
  }

  /* ---------- Md til html ---------- */

  const BLANK_RE = /^[ \t]*$/;
  const HEADING_RE = /^ {0,3}(#{1,4})(?:[ \t](.*))?$/;
  const SMALL_HEADING_RE = /^ {0,3}#{5,6}(?:[ \t]|$)/;
  const ITEM_RE = /^( *)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
  const TASK_RE = /^\[[ xX]\](?:[ \t]|$)/;
  const FENCE_RE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
  const QUOTE_RE = /^ {0,3}>/;
  const BREAK_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const HTML_RE = /^ {0,3}<(?!\/?(?:u|b|i|br)>)[a-zA-Z!?\/]/;
  const INDENT_RE = /^ {4}/;
  const DELIMITER_RE = /^:?-+:?$/;
  const PUNCT_RE = /[\p{P}\p{S}]/u;
  // Entiteter i en fil, der vises som tegn. < og > (også som tal) og &amp; foran det, der ligner en
  // entitet, bliver stående: skrevet tilbage som tegn ville de betyde noget andet i filen.
  const ENTITY = '&(?:amp;(?!#?\\w+;)|(?:nbsp|quot|apos);|#(?!0*(?:60|62);)\\d+;|#[xX](?!0*3[cCeE];)[0-9a-fA-F]+;)';
  const URL_START = '\\b(?:[hH][tT][tT][pP][sS]?:\\/\\/|[wW][wW][wW]\\.)';
  const TOKEN_RE = new RegExp(`\\\\[!-\\/:-@\\[-\`{-~]|\`+|\\[|<\\/?[ubi]>|<br>|<[a-zA-Z][a-zA-Z0-9+.-]*:|${URL_START}|${ENTITY}|\\*+|_+`, 'g');
  const LINK_RE = /\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\s]*\)|<[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]*>/y;
  const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"\\]+/iy;

  const expandTabs = (line) => line.replace(/^[ \t]+/, (s) => s.replace(/\t/g, '    '));

  // Linjen fra kolonne col (en tabulator i indrykningen tæller 4), med de oprindelige tegn.
  function fromColumn(line, col) {
    let k = 0;
    let at = 0;
    while (k < line.length && at < col && (line[k] === ' ' || line[k] === '\t')) at += line[k++] === '\t' ? 4 : 1;
    return ' '.repeat(at - Math.min(at, col)) + line.slice(k);
  }

  // Linjen, der lukker en kodeblok, som starter med fence (fx ``` eller ~~~~).
  const fenceClose = (fence) => new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);

  // Kode (`x`), links ([x](y), [[x]] og <https://x>) og webadresser står som tekst: tegnene inden
  // i betyder intet. Giver slutningen, hvis der begynder kode eller et link ved i, ellers -1.
  function opaqueEnd(s, i) {
    if (/[hHwW]/.test(s[i])) return urlEnd(s, i);
    if (s[i] === '`') {
      const n = /^`+/.exec(s.slice(i))[0].length;
      const re = /`+/g;
      re.lastIndex = i + n;
      for (let m; (m = re.exec(s));) if (m[0].length === n) return m.index + n;
      return -1;
    }
    LINK_RE.lastIndex = i;
    const m = LINK_RE.exec(s);
    return m ? i + m[0].length : -1;
  }

  // En webadresse slutter som i links.js: tegnsætning og ")" uden "(" hører til sætningen.
  // Det gør * og _ også, så **https://x.dk** stadig er fed.
  function urlEnd(s, i) {
    if (i > 0 && /\w/.test(s[i - 1])) return -1;
    URL_RE.lastIndex = i;
    const m = URL_RE.exec(s);
    if (!m) return -1;
    let url = m[0];
    for (;;) {
      const last = url.slice(-1);
      if (/[.,;:!?'»*_]/.test(last)) url = url.slice(0, -1);
      else if (last === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) url = url.slice(0, -1);
      else break;
    }
    return /^(?:https?:\/\/|www\.)[^\s.\/]+\.[^\s]+/i.test(url) ? i + url.length : -1;
  }

  // Teksten deles i { text }, html-tags { tag } og formateringstegn (se delimiter).
  function tokenize(md) {
    const tokens = [];
    const re = new RegExp(TOKEN_RE);
    let pos = 0;
    for (let m; (m = re.exec(md));) {
      const s = m[0];
      if (m.index > pos) tokens.push({ text: md.slice(pos, m.index) });
      pos = m.index + s.length;
      if (s[0] === '\\') tokens.push({ text: s[1] });
      else if (s[0] === '&') {
        const c = decode(s);
        tokens.push({ text: /[\p{Cc}\p{Cs} ]/u.test(c) ? s : c });
      }
      else if (s[0] === '`' || s === '[' || /^(<[a-zA-Z].*:|[hHwW])/.test(s)) {
        const end = opaqueEnd(md, m.index);
        if (end > 0) pos = end;
        tokens.push({ text: md.slice(m.index, pos) });
      } else if (s === '<br>') tokens.push({ text: '\n' });
      else if (s[0] === '<') tokens.push({ tag: s.replace(/[<\/>]/g, ''), close: s[1] === '/', text: s });
      else tokens.push(delimiter(s, md[m.index - 1] || ' ', md[pos] || ' ', m.index));
      re.lastIndex = pos;
    }
    if (pos < md.length) tokens.push({ text: md.slice(pos) });
    return tokens;
  }

  // Markdowns regler for, om * og _ kan åbne eller lukke: "2 * 3" og "fil_navn" er tekst.
  function delimiter(run, before, after, at) {
    const space = (c) => /\s/.test(c);
    const left = !space(after) && (!PUNCT_RE.test(after) || space(before) || PUNCT_RE.test(before));
    const right = !space(before) && (!PUNCT_RE.test(before) || space(after) || PUNCT_RE.test(after));
    const under = run[0] === '_';
    return {
      mark: run[0], count: run.length, size: run.length, at, open: '', close: '',
      canOpen: left && (!under || !right || PUNCT_RE.test(before)),
      canClose: right && (!under || !left || PUNCT_RE.test(after)),
    };
  }

  // Finder sammenhørende <u>…</u>, <b>…</b> og <i>…</i>. Tags uden makker står som tekst.
  function pairTags(tokens) {
    const open = [];
    for (const t of tokens) {
      if (!t.tag) continue;
      if (!t.close) { open.push(t); continue; }
      const i = open.map((o) => o.tag).lastIndexOf(t.tag);
      if (i < 0) continue;
      open[i].pair = 'open';
      t.pair = 'close';
      open.length = i;
    }
  }

  // Markdowns 3-regel: kan et af tegnene både åbne og lukke, passer de ikke sammen, hvis
  // længderne tilsammen går op i 3, men ikke hver for sig. Så deler "*" i "**a*b***" ikke "**".
  function ruleOfThree(o, c) {
    const both = (d) => d.canOpen && d.canClose;
    return (both(o) || both(c)) && (o.size + c.size) % 3 === 0 && !(o.size % 3 === 0 && c.size % 3 === 0);
  }

  function inline(md) {
    const tokens = tokenize(md);
    pairTags(tokens);
    const openers = [];
    for (const t of tokens) {
      // Fed og kursiv må ikke gå på tværs af html-tags: <u> spærrer, indtil </u> kommer.
      if (t.pair === 'open') { openers.push(t); continue; }
      if (t.pair === 'close') {
        openers.length = openers.map((o) => o.pair).lastIndexOf('open');
        continue;
      }
      if (t.count === undefined) continue;
      while (t.canClose && t.count) {
        let i = openers.length - 1;
        while (i >= 0 && !openers[i].pair && (openers[i].mark !== t.mark || ruleOfThree(openers[i], t))) i--;
        const o = openers[i];
        if (!o || o.pair) break;
        // *** om det samme ord giver <b><i>: kursiv tages først og havner inderst.
        const n = o.count >= 2 && t.count >= 2 && !(o.size === 3 && t.size === 3 && t.count === 3) ? 2 : 1;
        const tag = n === 2 ? 'b' : 'i';
        o.count -= n;
        t.count -= n;
        o.open = `<${tag}>` + o.open;
        t.close += `</${tag}>`;
        openers.length = o.count ? i + 1 : i;
      }
      if (t.canOpen && t.count) openers.push(t);
    }
    return tokens.map((t) => {
      if (t.pair) return t.pair === 'open' ? `<${t.tag}>` : `</${t.tag}>`;
      if (t.count !== undefined) return t.close + t.mark.repeat(t.count) + t.open;
      return escape(t.text).replace(/\n/g, '<br>');
    }).join('');
  }

  // Linjer, der læses samlet som tekst med formatering. En linje med "<br>" er en tom linje.
  const linesHtml = (lines) => inline(lines.map((l) => (l === '<br>' ? '' : l)).join('\n'));

  // En linje, der står som tekst præcis som i filen. Mellemrum, som browseren ellers ville
  // skjule, bliver hårde, så fx indrykning i kode kan ses. En tabulator i kanten står mellem to
  // hårde mellemrum (RAW_TAB), så den kan skrives tilbage som tabulator.
  const RAW_TAB = '\u00a0\t\u00a0';
  const rawHtml = (line) => escape(line).replace(/^[ \t]+|[ \t]+$| {2,}/g,
    (s) => s.replace(/ /g, '\u00a0').replace(/\t/g, RAW_TAB));

  const element = (tag, content) => `<${tag}>${content || '<br>'}</${tag}>`;

  // Deler en tabelrække ved | uden \ foran. Giver null, hvis der ikke er nogen.
  function splitRow(line) {
    const s = line.replace(/^[ \t]+|[ \t]+$/g, '');
    const cells = [];
    let cell = '';
    let pipes = 0;
    let lastPipe = -1;
    for (let k = 0; k < s.length; k++) {
      if (s[k] === '\\' && k + 1 < s.length) { cell += s[k] + s[k + 1]; k++; }
      else if (s[k] === '|') { cells.push(cell); cell = ''; pipes++; lastPipe = k; }
      else cell += s[k];
    }
    cells.push(cell);
    if (!pipes) return null;
    if (s[0] === '|') cells.shift();
    if (lastPipe === s.length - 1 && s.length > 1) cells.pop();
    return cells.map((c) => c.replace(/^[ \t]+|[ \t]+$/g, ''));
  }

  function tableAt(lines, i) {
    if (i + 1 >= lines.length) return false;
    const head = splitRow(lines[i]);
    const delimiter = splitRow(lines[i + 1]);
    return !!head && !!delimiter && head.length === delimiter.length && delimiter.every((c) => DELIMITER_RE.test(c));
  }

  function readTable(lines, i) {
    const head = splitRow(lines[i]);
    const rows = [];
    let k = i + 2;
    for (; k < lines.length && !BLANK_RE.test(lines[k]); k++) {
      const row = splitRow(lines[k]);
      if (!row) break;
      rows.push(row);
    }
    const cell = (c) => inline(c.replace(/\\\|/g, '|'));
    const tr = (cells) => `<tr>${cells.map((c) => element('td', c)).join('')}</tr>`;
    // Første række er fed. En tom første række er kun md's krav om en overskrift og fjernes.
    let html = '';
    if (head.some(Boolean) || !rows.length) html += tr(head.map((c) => (c ? `<b>${cell(c)}</b>` : '')));
    html += rows.map((r) => tr(r.map(cell))).join('');
    return { html: `<table><tbody>${html}</tbody></table>`, next: k };
  }

  // Hvad en linje er. inPara: linjen står lige efter tekst i et afsnit.
  function lineKind(lines, i, inPara) {
    const line = lines[i];
    if (BLANK_RE.test(line)) return 'blank';
    if (HEADING_RE.test(line)) return 'heading';
    if (tableAt(lines, i)) return 'table';
    if (BREAK_RE.test(line)) return 'raw';
    const item = ITEM_RE.exec(expandTabs(line));
    if (item && item[1].length < 4) {
      if (TASK_RE.test(item[4] || '')) return 'task';
      // Som i markdown kan kun et punkt med tekst afbryde et afsnit.
      if (startsAtOne(item[2]) && (!inPara || item[4])) return 'list';
    }
    if (FENCE_RE.test(line)) return 'fence';
    if (HTML_RE.test(line)) return 'html';
    if (QUOTE_RE.test(line) || SMALL_HEADING_RE.test(line) || INDENT_RE.test(line)) return 'raw';
    return 'text';
  }

  // Et nummer, en liste kan starte med. Editoren kan ikke vise et andet startnummer, så en
  // liste, der starter med fx 2024. eller 5., står som tekst.
  const startsAtOne = (marker) => !/\d/.test(marker) || /^0*1[.)]$/.test(marker);

  // Hvordan en linje i et punkt læses: som tekst eller ordret (kode, citat, html, tabel,
  // overskrift). rawEnd: en kodeblok går til den lukkende ```, html og tabeller til en tom linje.
  function itemLine(text, next) {
    const kind = lineKind([text, next], 0, true);
    if (kind === 'text' || kind === 'list' || kind === 'task') return { line: { raw: false, text: text.replace(/^ +/, '') } };
    const rawEnd = kind === 'fence' ? fenceClose(FENCE_RE.exec(text)[1]) : kind === 'html' || kind === 'table' ? 'blank' : null;
    return { line: { raw: true, text }, rawEnd };
  }

  // En liste med indrykkede underlister. Et punkt er en række dele: linjer ({ raw, text }) og
  // underlister. Tomme linjer inde i listen (en "løs" liste) hører til det inderste punkt.
  // Kode o.l. i et punkt står ordret med den indrykning, der er ud over punktets tekst.
  function readList(lines, start) {
    const levels = []; // { list, item, content, mark, rawEnd }: content er kolonnen, punktets tekst starter i
    const place = (line) => {
      const indent = /^ */.exec(line)[0].length;
      let k = levels.length - 1;
      while (k >= 0 && indent < levels[k].content) k--;
      const item = !BREAK_RE.test(line) && ITEM_RE.exec(line);
      const tag = item && (/\d/.test(item[2]) ? 'ol' : 'ul');
      return { indent, k, item, tag, mark: item && item[2].slice(-1) };
    };
    // Efter tomme linjer fortsætter listen kun med et punkt af samme slags og med samme tegn
    // eller med tekst, der er rykket ind til et punkts tekst.
    const continues = (line) => {
      const p = place(line);
      if (p.k >= 0) return true;
      return !!p.item && p.tag === levels[0].list.tag && p.mark === levels[0].mark;
    };
    const addLines = (k, texts) => {
      const parts = levels[k].item.parts;
      if (Array.isArray(parts[parts.length - 1])) parts[parts.length - 1].push(...texts);
      else parts.push(texts);
    };
    let i = start;
    for (; i < lines.length; i++) {
      const line = expandTabs(lines[i]);
      const top = levels[levels.length - 1];
      if (top?.rawEnd && !BLANK_RE.test(line) && /^ */.exec(line)[0].length >= top.content) {
        // Inde i en kodeblok o.l. i punktet.
        const text = fromColumn(lines[i], top.content);
        addLines(levels.length - 1, [{ raw: true, text }]);
        if (top.rawEnd instanceof RegExp && top.rawEnd.test(text)) top.rawEnd = null;
        continue;
      }
      if (BLANK_RE.test(line)) {
        let j = i;
        while (j < lines.length && BLANK_RE.test(lines[j])) j++;
        if (j >= lines.length || !continues(expandTabs(lines[j]))) break;
        const raw = top.rawEnd instanceof RegExp; // tomme linjer i en kodeblok
        if (!raw) top.rawEnd = null;
        addLines(levels.length - 1, Array.from({ length: j - i }, () => ({ raw, text: '' })));
        i = j - 1;
        continue;
      }
      const { indent, k: found, item, tag, mark } = place(line);
      let k = found;
      if (item) {
        const space = item[3] && item[3].length <= 4 ? item[3].length : 1;
        let level;
        if (k < 0) {
          if (levels.length && levels[0].list.tag !== tag) break; // en ny liste
          levels.length = Math.min(levels.length, 1);
          level = levels[0] || (levels[0] = { list: { tag, items: [] }, mark });
        } else {
          level = levels[k + 1];
          if (!level || level.list.tag !== tag) level = null;
          // En underliste, der starter med et andet nummer end 1, er tekst i punktet.
          if (level || startsAtOne(item[2])) {
            levels.length = k + 1;
            if (!level) {
              level = { list: { tag, items: [] }, mark };
              levels[k].item.parts.push(level.list);
            }
            levels.push(level);
          }
        }
        if (level) {
          level.content = indent + item[2].length + space;
          // Næste linje er med, så en tabel kan kendes på linjen under overskriften.
          const under = i + 1 < lines.length ? fromColumn(lines[i + 1], level.content) : '';
          const first = item[4] ? itemLine(item[4], under) : { rawEnd: null };
          level.rawEnd = first.rawEnd;
          level.item = { parts: first.line ? [[first.line]] : [] };
          level.list.items.push(level.item);
          continue;
        }
      }
      if (k < 0) {
        // Uindrykket tekst hører med til punktet, som i markdown, men en overskrift o.l. gør ikke.
        if (lineKind(lines, i, true) !== 'text') break;
        k = levels.length - 1;
        levels.length = k + 1;
        addLines(k, [{ raw: false, text: line.slice(indent) }]);
        continue;
      }
      levels.length = k + 1;
      const content = levels[k].content;
      const next = i + 1 < lines.length ? fromColumn(lines[i + 1], content) : '';
      const { line: l, rawEnd } = itemLine(fromColumn(lines[i], content), next);
      levels[k].rawEnd = rawEnd;
      addLines(k, [l]);
    }
    return { html: listHtml(levels[0].list), next: i };
  }

  // Linjer ({ raw, text }) i et afsnit eller et punkt. Tekstlinjer i træk læses samlet, fordi
  // formatering kan gå hen over et linjeskift.
  function partHtml(lines) {
    const parts = [];
    let run = [];
    const flushRun = () => { if (run.length) parts.push(linesHtml(run)); run = []; };
    for (const l of lines) {
      if (l.raw) { flushRun(); parts.push(rawHtml(l.text)); } else run.push(l.text);
    }
    flushRun();
    return parts.join('<br>');
  }

  function listHtml(list) {
    const part = (p) => (Array.isArray(p) ? partHtml(p) || '<br>' : listHtml(p));
    return `<${list.tag}>${list.items.map((item) => element('li', item.parts.map(part).join(''))).join('')}</${list.tag}>`;
  }

  function toHtml(body) {
    const lines = String(body || '').split('\n');
    while (lines.length && BLANK_RE.test(lines[lines.length - 1])) lines.pop();
    let html = '';
    let para = []; // afsnittets linjer: { raw, text }
    const flush = () => {
      if (para.length) html += element('p', partHtml(para));
      para = [];
    };
    const raw = (text) => para.push({ raw: true, text });
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const kind = lineKind(lines, i, para.length > 0);
      if (kind === 'blank') { flush(); i++; }
      else if (kind === 'heading') {
        flush();
        const m = HEADING_RE.exec(line);
        html += element('h' + m[1].length, inline(m[2] || ''));
        i++;
      } else if (kind === 'table') { flush(); const t = readTable(lines, i); html += t.html; i = t.next; }
      else if (kind === 'list') { flush(); const l = readList(lines, i); html += l.html; i = l.next; }
      else if (kind === 'fence') {
        // Kodeblokken går til den lukkende ``` eller til slutningen, også hen over tomme linjer.
        const close = fenceClose(FENCE_RE.exec(line)[1]);
        raw(line);
        i++;
        while (i < lines.length) {
          raw(lines[i]);
          if (close.test(lines[i++])) break;
        }
      } else if (kind === 'html' || kind === 'task') {
        while (i < lines.length && !BLANK_RE.test(lines[i])) raw(lines[i++]);
      } else if (kind === 'raw') { raw(line); i++; }
      else { para.push({ raw: false, text: line }); i++; }
    }
    flush();
    return html;
  }

  /* ---------- Html til md ---------- */

  // Tegn, der kan betyde noget i md, og som skal have \ foran for at stå som tekst.
  const ESCAPE_SOURCE = `]|\\\\(?=[!-\\/:-@[-\`{-~]|$)|<(?=\\/?(?:u|b|i|br)>)|(?=${ENTITY})&`;
  const ESCAPE_RE = new RegExp('[*_`[|' + ESCAPE_SOURCE, 'g');
  const CELL_ESCAPE_RE = new RegExp('[*_`[' + ESCAPE_SOURCE, 'g');
  const LINE_ESCAPE_RE = /^(?:#{1,6}(?=[ \t]|$)|[-+*](?=[ \t]|$)|>|~{3}|<(?!\/?(?:u|b|i|br)>)[a-zA-Z!?\/]|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
  const NONE = new Set();

  // level 1: kode og links i teksten bliver stående. level 2: alt escapes.
  function escapeText(s, level, cell) {
    const re = cell ? CELL_ESCAPE_RE : ESCAPE_RE;
    const esc = (part) => part.replace(re, '\\$&');
    if (level >= 2) return esc(s);
    let out = '';
    let pos = 0;
    for (let i = 0; i < s.length; i++) {
      if (!/[`[<hHwW]/.test(s[i])) continue;
      const end = opaqueEnd(s, i);
      if (end < 0) { if (s[i] === '`') while (s[i + 1] === '`') i++; continue; }
      out += esc(s.slice(pos, i)) + s.slice(i, end);
      pos = end;
      i = end - 1;
    }
    return out + esc(s.slice(pos));
  }

  // En linje, der ellers ville blive læst som overskrift, punkt, citat osv.
  function escapeLine(line) {
    const number = /^\d{1,9}(?=[.)](?:[ \t]|$))/.exec(line);
    if (number) return number[0] + '\\' + line.slice(number[0].length);
    return LINE_ESCAPE_RE.test(line) ? '\\' + line : line;
  }

  // Fed og kursiv, hvis ** og * ikke bliver læst, som de skal (se writeBlock).
  function flagMarks(md, marks, flags) {
    const runs = tokenize(md).filter((t) => t.size);
    for (const r of marks) {
      const t = runs.find((d) => d.at <= r.at && r.at < d.at + d.size);
      const ok = t && t.at === r.at && t.size === r.len && (r.open ? t.canOpen : t.canClose);
      if (!ok) flags.add(r.node);
    }
  }

  /* Indholdet i en blok som md. Linjeskift (<br>) står som "\n".
   * style: esc (0, 1 eller 2, se escapeText), html (de b og i, der skrives som tags, eller true
   * for alle), cell (inde i en tabelcelle) og flags (samler fed og kursiv, der ikke holder). */
  function inlineMd(nodes, style) {
    let out = '';
    const marks = [];
    const asTag = (n) => n.tag === 'u' || style.html === true || style.html.has(n);
    const text = (s) => {
      const t = style.esc ? escapeText(s, style.esc, style.cell) : s;
      return style.cell ? t.replace(/\|/g, '\\|') : t;
    };
    const walk = (list) => list.forEach((n) => {
      if (typeof n === 'string') { out += text(n); return; }
      if (n.tag === 'br') { out += '\n'; return; }
      if (asTag(n)) { out += `<${n.tag}>`; walk(n.kids); out += `</${n.tag}>`; return; }
      // Kursiv, der starter eller slutter med fed, skrives _**x**_, så tegnene ikke løber sammen.
      const bold = (k) => k?.tag === 'b' && !asTag(k);
      const mark = n.tag === 'b' ? '**' : bold(n.kids[0]) || bold(n.kids[n.kids.length - 1]) ? '_' : '*';
      marks.push({ node: n, at: out.length, len: mark.length, open: true });
      out += mark;
      walk(n.kids);
      marks.push({ node: n, at: out.length, len: mark.length, open: false });
      out += mark;
    });
    walk(nodes);
    if (style.flags) flagMarks(out, marks, style.flags);
    return out;
  }

  // Teksten i hver linje (adskilt af br), og om linjen er helt uden formatering.
  function plainLines(kids) {
    const lines = [{ text: '', plain: true }];
    const walk = (list, formatted) => list.forEach((n) => {
      const line = lines[lines.length - 1];
      if (typeof n === 'string') line.text += n;
      else if (n.tag === 'br') lines.push({ text: '', plain: !formatted });
      else { line.plain = false; walk(n.kids, true); }
      if (formatted) lines[lines.length - 1].plain = false;
    });
    walk(kids, false);
    return lines;
  }

  // Den linje i filen, som rawHtml viser som text, eller null, hvis der ikke er nogen.
  function rawLine(text) {
    const line = text.split(RAW_TAB).join('\t')
      .replace(/^[\u00a0\t]+|[\u00a0\t]+$|\u00a0{2,}/g, (m) => m.replace(/\u00a0/g, ' '));
    return rawHtml(line) === escape(text) ? line : null;
  }

  /* Blokkens linjer: { text, raw }. En linje, som læseren vil læse ordret (kode, citat, html …),
   * skrives ordret og escapes aldrig, uanset hvordan resten af blokken skal skrives.
   * kind(linje, næste, nr) giver { raw, rawEnd } for en linje uden for en ordret blok.
   * En ordret blok (fx en kodeblok) skrives kun ordret, hvis alle dens linjer kan. Ellers escapes
   * dens første linje og, for en kodeblok, den lukkende linje, og linjerne imellem vurderes hver
   * for sig. Blokkens grænser findes ud fra den synlige tekst, også på linjer med formatering.
   * style.noRaw: de ordrette blokke, der alligevel skal escapes (se writeBlock), som
   * Map(kids → Set(linjenr.)). style.runs samler starten på de ordrette blokke: [kids, nr.]. */
  function mdLines(kids, style, kind) {
    const md = inlineMd(kids, style).split('\n');
    const info = plainLines(kids);
    const seen = info.map((l) => rawLine(l.text)); // linjen, som den ser ud
    // noDashes: første linje må ikke stå ordret, hvis den er "---" (se toMd).
    const file = seen.map((r, idx) => (info[idx].plain && !(style.noDashes && idx === 0) ? r : null));
    const off = style.noRaw?.get(kids);
    const out = md.map((l) => ({ text: l && style.esc ? escapeLine(l) : l, raw: false }));
    const noStart = new Set(); // lukkende linjer fra kodeblokke, der ikke kunne stå ordret
    for (let idx = 0; idx < md.length; idx++) {
      const r = seen[idx];
      if (r === null || r === '' || off?.has(idx) || noStart.has(idx)) continue;
      const { raw, rawEnd } = kind(r, seen[idx + 1] ?? '', idx);
      if (!raw) continue;
      // Den ordrette blok går til rawEnd: en linje, der lukker kodeblokken, eller en tom linje
      // (som ikke selv står ordret). Uden rawEnd er den kun denne linje.
      let formatted = file[idx] === null;
      let end = idx;
      let last = idx; // sidste ordrette linje
      if (rawEnd) {
        for (end = idx + 1; end < md.length; end++) {
          if (file[end] === null) formatted = true;
          if (seen[end] !== null && (rawEnd instanceof RegExp ? rawEnd.test(seen[end]) : seen[end] === '')) break;
        }
        last = rawEnd === 'blank' || end === md.length ? end - 1 : end;
      }
      if (formatted) {
        // Den lukkende linje escapes også, så den ikke starter en ny kodeblok.
        if (rawEnd instanceof RegExp) noStart.add(end);
        continue;
      }
      style.runs?.push([kids, idx]);
      for (let j = idx; j <= last; j++) out[j] = { text: file[j], raw: true };
      idx = end;
    }
    return out;
  }

  function paragraphKind(text, next, idx) {
    const kind = lineKind([text, next], 0, idx > 0);
    if (!/^(fence|html|task|raw)$/.test(kind)) return { raw: false };
    return { raw: true, rawEnd: kind === 'fence' ? fenceClose(FENCE_RE.exec(text)[1]) : kind === 'raw' ? null : 'blank' };
  }

  function itemKind(text, next) {
    const { line, rawEnd } = itemLine(text, next);
    return { raw: line.raw, rawEnd };
  }

  function linesMd(kids, style) {
    if (isSoleBreak(kids)) return ['<br>'];
    // En tom linje inde i en kodeblok er en rigtig tom linje, ellers "<br>".
    return mdLines(kids, style, paragraphKind).map((l) => l.text || (l.raw ? '' : '<br>'));
  }

  // Listens linjer. En tom linje i et punkt er { blank } og bliver en rigtig tom linje, hvis der
  // kommer mere i listen bagefter (se readList), ellers "<br>".
  function listLines(list, indent, style) {
    return list.items.flatMap((parts, n) => {
      // To lister af samme slags lige efter hinanden skilles ad med et andet tegn (style.alt).
      const alt = style.alt && indent === 0;
      const marker = list.tag === 'ol' ? `${n + 1}${alt ? ')' : '.'}` : alt ? '*' : '-';
      const pad = ' '.repeat(indent);
      const more = ' '.repeat(indent + marker.length + 1); // følgende linjer i punktet
      const sub = indent + Math.max(4, marker.length + 1); // underlister
      if (parts.length === 1 && parts[0].kids && isSoleBreak(parts[0].kids)) return [pad + marker];
      const out = [];
      for (const part of parts) {
        if (part.items) {
          if (!out.length) out.push(pad + marker);
          out.push(...listLines(part, sub, style));
          continue;
        }
        const lines = isSoleBreak(part.kids) ? ['<br>'] : mdLines(part.kids, style, itemKind).map((l) => l.text || null);
        // En tom linje lige efter en underliste ville høre til underlistens sidste punkt.
        if (out.length && lines[0] === null) lines[0] = '<br>';
        for (const l of lines) {
          if (out.length) { out.push(l === null ? { blank: more } : more + l); continue; }
          // "- --" ville blive læst som en vandret streg.
          const line = `${pad}${marker} ${l ?? '<br>'}`;
          out.push(style.esc && BREAK_RE.test(line) ? `${pad}${marker} \\${l}` : line);
        }
      }
      return out;
    });
  }

  function listMd(list, style) {
    const lines = listLines(list, 0, style);
    let rest = false; // kommer der tekst efter linjen?
    for (let k = lines.length - 1; k >= 0; k--) {
      if (typeof lines[k] === 'string') rest = true;
      else lines[k] = rest ? '' : lines[k].blank + '<br>';
    }
    return lines.join('\n');
  }

  // En første række, hvor alle celler er fede eller tomme, bliver tabellens overskrift.
  const boldFirstRow = (rows) => rows[0].some((c) => !isSoleBreak(c)) &&
    rows[0].every((c) => isSoleBreak(c) || (c.length === 1 && c[0].tag === 'b'));

  function tableMd(rows, style) {
    const cellStyle = { ...style, cell: true };
    const cell = (kids) => (isSoleBreak(kids) ? '' : inlineMd(kids, cellStyle).replace(/\n/g, '<br>'));
    const row = (cells) => `| ${cells.join(' | ')} |`;
    const head = style.header
      ? rows[0].map((c) => (isSoleBreak(c) ? '' : cell(c[0].kids)))
      : Array(Math.max(...rows.map((r) => r.length))).fill('');
    const body = style.header ? rows.slice(1) : rows;
    return [row(head), row(head.map(() => '---')), ...body.map((r) => row(r.map(cell)))].join('\n');
  }

  function writeMd(b, style) {
    if (b.items) return listMd(b, style);
    if (b.rows) return tableMd(b.rows, style);
    if (b.tag === 'p') return linesMd(b.kids, style).join('\n');
    const text = isSoleBreak(b.kids) ? '' : inlineMd(b.kids, style).replace(/\n/g, '<br>');
    return '#'.repeat(Number(b.tag[1])) + (text && ' ' + text);
  }

  // Hver blok skrives på den pæneste måde, der kommer uændret tilbage gennem toHtml. Et "X"
  // bagefter afslører, hvis blokken ville sluge den næste (fx en kodeblok uden slutning), og
  // blokken før (prev: { md, html }) afslører, hvis blokken ville blive slugt af den (fx to
  // lister i træk eller indrykket tekst efter en liste).
  // last: blokken er den sidste. noDashes: den må ikke starte med en linje "---" (se toMd).
  function writeBlock(block, last, noDashes, prev) {
    const before = prev ? prev.md + '\n\n' : '';
    const after = last ? '' : '\n\nX';
    const expected = (prev ? prev.html : '') + blockHtml(block) + (last ? '' : '<p>X</p>');
    const ok = (md) => !(noDashes && /^---(\n|$)/.test(md)) && normalize(toHtml(before + md + after)) === expected;
    if (block.tag === 'p' && block.kids.every((n) => typeof n === 'string' || n.tag === 'br')) {
      // Ordret, så fx en kodeblok bliver ved med at være en kodeblok.
      const raw = block.kids.map((n) => (typeof n === 'string' ? n.split(RAW_TAB).join('\t').replace(/\u00a0/g, ' ') : '\n')).join('');
      if (ok(raw)) return raw;
    }
    let variants = [{}];
    if (block.rows && boldFirstRow(block.rows)) variants = [{ header: true }, { header: false }];
    if (block.items) variants = [{ alt: false }, { alt: true }];
    // Alle måder at skrive blokken på, med de ordrette blokke i noRaw escapet (se mdLines).
    // runs samler starten på de ordrette blokke, der står ordret.
    const attempt = (noRaw, runs) => {
      const blockMd = (b, style) => writeMd(b, { ...style, noDashes, noRaw, runs });
      let md;
      for (const variant of variants) {
        md = blockMd(block, { ...variant, esc: 0, html: NONE });
        if (ok(md)) return { md, ok: true };
        const flags = new Set();
        md = blockMd(block, { ...variant, esc: 1, html: NONE, flags });
        if (ok(md)) return { md, ok: true };
        // Kun den fed og kursiv, hvis tegn ikke bliver læst rigtigt, skrives som <b> og <i>.
        for (let round = 0; round < 3 && flags.size; round++) {
          const html = new Set(flags);
          md = blockMd(block, { ...variant, esc: 1, html, flags });
          if (ok(md)) return { md, ok: true };
          if (flags.size === html.size) break;
        }
        md = blockMd(block, { ...variant, esc: 1, html: true });
        if (ok(md)) return { md, ok: true };
        md = blockMd(block, { ...variant, esc: 2, html: true });
        if (ok(md)) return { md, ok: true };
      }
      return { md, ok: false };
    };
    const escaping = (noRaw, [kids, idx]) => new Map(noRaw).set(kids, new Set(noRaw.get(kids)).add(idx));
    // Ordrette linjer escapes ikke. Kan blokken ikke skrives sådan (fx en kodeblok uden slutning
    // midt i noten), escapes én ordret blok ad gangen, så resten bliver stående ordret: først
    // den ene, der er nok, og ellers den sidste, hvorefter der prøves igen.
    let noRaw = new Map();
    for (;;) {
      const runs = [];
      const res = attempt(noRaw, runs);
      if (res.ok) return res.md;
      const starts = runs.filter((r, n) => runs.findIndex((q) => q[0] === r[0] && q[1] === r[1]) === n);
      if (!starts.length) return res.md;
      for (const run of starts) {
        const one = attempt(escaping(noRaw, run));
        if (one.ok) return one.md;
      }
      noRaw = escaping(noRaw, starts[starts.length - 1]);
    }
  }

  function toMd(html) {
    const blocks = canonBlocks(parse(String(html || '')));
    const out = [];
    blocks.forEach((b, k) => {
      const prev = k ? { md: out[k - 1], html: blockHtml(blocks[k - 1]) } : null;
      out.push(writeBlock(b, k === blocks.length - 1, false, prev));
    });
    // En note, der starter med "---" og senere har en linje "---", må ikke blive læst som frontmatter.
    if (FRONTMATTER_RE.test(out.join('\n\n') + '\n')) out[0] = writeBlock(blocks[0], blocks.length === 1, true, null);
    return out.join('\n\n') + '\n';
  }

  /* ---------- Filer ---------- */

  const FRONTMATTER_RE = /^---\n(?:[\s\S]*?\n)??---(?:\n|$)/;

  function splitFrontmatter(text) {
    const frontmatter = FRONTMATTER_RE.exec(text)?.[0] ?? null;
    return { frontmatter, body: text.slice(frontmatter?.length ?? 0) };
  }

  function fileToNote(text) {
    const { frontmatter, body } = splitFrontmatter(String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
    return { html: toHtml(body), frontmatter };
  }

  function noteToFile({ html, frontmatter }) {
    const body = toMd(html);
    if (!frontmatter) return body;
    const head = frontmatter.endsWith('\n') ? frontmatter : frontmatter + '\n';
    return body === '\n' ? head : head + body;
  }

  const Md = { splitFrontmatter, toHtml, toMd, normalize, title, fileToNote, noteToFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = Md;
  else root.Md = Md;
})(typeof self !== 'undefined' ? self : this);
