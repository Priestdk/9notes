/* Md: oversætter mellem editorens html og markdown, så noter kan ligge som md-filer.
 * Editoren laver kun p, h1–h4, b, i, u, br, ul, ol, li, table, tbody, tr og td.
 * Der bruges ingen DOM, så modulet også kører i Node (se testene).
 *
 * Tomme linjer: blokke skilles af en tom linje i md. En tom linje, der hører til selve
 * noten (et tomt afsnit eller Shift+Enter to gange), skrives som en linje med "<br>". */
(function (root) {
  /* ---------- Html ---------- */

  const TAG_RE = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*\s*\/?>/g;
  const VOID_TAGS = /^(br|hr|img|input|meta)$/;
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== '#') return ENTITIES[e] ?? all;
    return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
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

  function normalize(html) {
    const write = (n) => {
      if (typeof n === 'string') return escape(n);
      const inner = n.kids.map(write).join('');
      if (/^(span|font|a)$/.test(n.tag)) return inner;
      return VOID_TAGS.test(n.tag) ? `<${n.tag}>` : `<${n.tag}>${inner}</${n.tag}>`;
    };
    return parse(String(html || '')).map(write).join('');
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

  /* ---------- Md til html ---------- */

  const HEADING_RE = /^(#{1,4})(?:[ \t](.*))?$/;
  const INLINE_RE = /<\/?u>|<br>|\*+|_+/g;
  const PUNCT_RE = /[\p{P}\p{S}]/u;

  // Teksten deles i { text } og formateringstegn { mark }.
  function tokenize(md) {
    const tokens = [];
    let pos = 0;
    for (const m of md.matchAll(INLINE_RE)) {
      if (m.index > pos) tokens.push({ text: md.slice(pos, m.index) });
      pos = m.index + m[0].length;
      if (m[0] === '<br>') tokens.push({ text: '\n' });
      else if (m[0][0] === '<') tokens.push({ mark: m[0], text: m[0] });
      else tokens.push(delimiter(m[0], md[m.index - 1] || ' ', md[pos] || ' '));
    }
    if (pos < md.length) tokens.push({ text: md.slice(pos) });
    return tokens;
  }

  // Markdowns regler for, om * og _ kan åbne eller lukke: "2 * 3" og "fil_navn" er tekst.
  function delimiter(run, before, after) {
    const space = (c) => /\s/.test(c);
    const left = !space(after) && (!PUNCT_RE.test(after) || space(before) || PUNCT_RE.test(before));
    const right = !space(before) && (!PUNCT_RE.test(before) || space(after) || PUNCT_RE.test(after));
    const under = run[0] === '_';
    return {
      mark: run[0], count: run.length, size: run.length, open: '', close: '',
      canOpen: left && (!under || !right || PUNCT_RE.test(before)),
      canClose: right && (!under || !left || PUNCT_RE.test(after)),
    };
  }

  // Finder sammenhørende <u> og </u>. Tags uden makker bliver stående som tekst.
  function pairUnderline(tokens) {
    const open = [];
    for (const t of tokens) {
      if (t.mark === '<u>') open.push(t);
      else if (t.mark === '</u>' && open.length) {
        const start = open.pop();
        start.pair = 'open';
        t.pair = 'close';
      }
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
    pairUnderline(tokens);
    const openers = [];
    for (const t of tokens) {
      // Fed og kursiv må ikke gå på tværs af <u>: <u> spærrer, indtil </u> kommer.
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
      if (t.pair) return t.mark;
      if (t.count !== undefined) return t.close + t.mark.repeat(t.count) + t.open;
      return escape(t.text).replace(/\n/g, '<br>');
    }).join('');
  }

  const element = (tag, content) => `<${tag}>${content || '<br>'}</${tag}>`;

  function toHtml(body) {
    let html = '';
    let para = [];
    const flush = () => {
      // Formatering kan gå hen over et linjeskift, så afsnittets linjer læses samlet.
      if (para.length) html += element('p', inline(para.map((l) => (l === '<br>' ? '' : l)).join('\n')));
      para = [];
    };
    for (const line of String(body || '').split('\n')) {
      const heading = HEADING_RE.exec(line);
      if (heading) {
        flush();
        html += element('h' + heading[1].length, inline(heading[2] || ''));
      } else if (/^[ \t]*$/.test(line)) flush();
      else para.push(line);
    }
    flush();
    return html;
  }

  /* ---------- Html til md ---------- */

  const MARKS = { b: '**', i: '*', u: '' };

  // Naboer med samme formatering samles: <b>a</b><b>b</b> må ikke blive til **a****b**.
  function merge(nodes) {
    const out = [];
    for (const n of nodes) {
      const prev = out[out.length - 1];
      if (n.tag in MARKS && prev?.tag === n.tag) out[out.length - 1] = { tag: n.tag, kids: [...prev.kids, ...n.kids] };
      else out.push(n);
    }
    return out;
  }

  // Indholdet i en blok som md. Linjeskift (<br>) står som "\n".
  function inlineMd(nodes, active = new Set()) {
    return merge(nodes).map((n) => {
      if (typeof n === 'string') return n.replace(/\r?\n/g, ' ');
      if (n.tag === 'br') return '\n';
      if (!(n.tag in MARKS) || active.has(n.tag)) return inlineMd(n.kids, active);
      const inner = inlineMd(n.kids, new Set(active).add(n.tag));
      if (n.tag === 'u') return inner && `<u>${inner}</u>`;
      // Mellemrum og linjeskift i kanten flyttes udenfor, ellers læses tegnene som tekst.
      const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
      if (!core) return inner;
      // Kursiv uden om fed skrives _**x**_, så den ikke forveksles med fed uden om kursiv.
      const mark = n.tag === 'i' && n.kids.length === 1 && n.kids[0].tag === 'b' ? '_' : MARKS[n.tag];
      return before + mark + core + mark + after;
    }).join('');
  }

  const isSoleBreak = (kids) => kids.length === 1 && kids[0].tag === 'br';

  const headingMd = (level) => (kids) => {
    const text = isSoleBreak(kids) ? '' : inlineMd(kids).replace(/\n/g, '<br>');
    return '#'.repeat(level) + (text && ' ' + text);
  };

  function paragraphMd(kids) {
    if (isSoleBreak(kids)) return '<br>';
    return inlineMd(kids).split('\n').map((l) => l || '<br>').join('\n');
  }

  // En funktion pr. slags blok: (børnene) => md.
  const BLOCKS = {
    p: paragraphMd, div: paragraphMd,
    h1: headingMd(1), h2: headingMd(2), h3: headingMd(3), h4: headingMd(4),
  };

  function toMd(html) {
    const blocks = [];
    let loose = []; // tekst uden for en blok samles til et afsnit
    const flush = () => {
      if (loose.length) blocks.push(paragraphMd(loose));
      loose = [];
    };
    for (const n of parse(String(html || ''))) {
      const write = BLOCKS[n.tag];
      if (!write) { loose.push(n); continue; }
      flush();
      if (n.kids.length) blocks.push(write(n.kids));
    }
    flush();
    return blocks.join('\n\n') + '\n';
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
