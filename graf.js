/* Grafen over noter og linkene mellem dem. Øverst rene funktioner: hvem der er med, og hvor de
 * ligger. Nederst tegning på et canvas med zoom og træk. Intet gemmes. */
(function (root) {
  const radius = (mentions) => Math.min(18, 5 + 2.2 * Math.sqrt(mentions));

  // notes: noter uden slettede. net: oversigten fra Net.build. Arkiverede noter er ikke med.
  // En streg er [fra, til, begge veje]. missing(titel): { key, title }, når links til noter, der ikke
  // findes, også skal være prikker.
  function graph(notes, net, { missing = null } = {}) {
    const live = notes.filter((n) => !n.archivedAt);
    const at = new Map(live.map((n, i) => [n.id, i]));
    const nodes = live.map((n) => ({ id: n.id, title: net.title(n.id), sectionId: n.sectionId || '', mentions: 0 }));
    const edges = [], seen = new Map(), gone = new Map();
    live.forEach((n, from) => {
      const targets = new Set(net.links(n.id).flatMap((t) => {
        const found = net.ids(t);
        if (found.length || !missing) return found.map((id) => at.get(id));
        const gap = missing(t);
        if (!gap) return [];
        const { key, title } = gap;
        if (!key) return [];
        if (!gone.has(key)) gone.set(key, nodes.push({ id: `?${key}`, title, sectionId: '', mentions: 0, missing: true }) - 1);
        return [gone.get(key)];
      }));
      for (const to of targets) {
        if (to === undefined || to === from) continue;
        nodes[to].mentions++;
        const pair = from < to ? `${from} ${to}` : `${to} ${from}`;
        const edge = seen.get(pair);
        if (edge) edge[2] = true;
        else { seen.set(pair, [from, to, false]); edges.push(seen.get(pair)); }
      }
    });
    return { nodes, edges };
  }

  // Samme noter og streger? Så kan billedet blive stående, selv om en titel er ny.
  const same = (a, b) => !!a && a.nodes.length === b.nodes.length && a.edges.length === b.edges.length
    && a.nodes.every((n, i) => n.id === b.nodes[i].id)
    && a.edges.every((e, i) => e.every((v, k) => v === b.edges[i][k]));

  function neighbours({ nodes, edges }) {
    const out = nodes.map(() => []);
    for (const [a, b] of edges) { out[a].push(b); out[b].push(a); }
    return out;
  }

  // center: vis kun noten og dens naboer i depth led. off: sektioner, der er slået fra ('' = uden
  // sektion). lonely: vis også noter uden links.
  function view(g, { center = null, depth = 1, off = new Set(), lonely = false }) {
    const near = neighbours(g), mid = g.nodes.findIndex((n) => n.id === center);
    let keep = g.nodes.map((n, i) => i === mid || (!off.has(n.sectionId) && (mid >= 0 || lonely || near[i].length > 0)));
    if (mid >= 0) {
      const found = new Set([mid]);
      let edge = [mid];
      for (let d = 0; d < depth; d++) {
        edge = edge.flatMap((i) => near[i]).filter((i) => keep[i] && !found.has(i) && found.add(i));
      }
      keep = keep.map((_, i) => found.has(i));
    }
    const to = new Map();
    const nodes = g.nodes.filter((_, i) => keep[i] && to.set(i, to.size));
    return { nodes, edges: g.edges.filter(([a, b]) => keep[a] && keep[b]).map(([a, b, both]) => [to.get(a), to.get(b), both]) };
  }

  /* Placering: prikker skubber til hinanden, streger trækker sammen, og alt trækkes let mod midten.
   * Starten er en spiral, så resultatet er ens hver gang. old: pladser fra før, { id → [x, y] }. */
  function place({ nodes, edges }, old = new Map()) {
    const n = nodes.length;
    const s = { nodes, edges, near: neighbours({ nodes, edges }), x: new Float64Array(n), y: new Float64Array(n),
      vx: new Float64Array(n), vy: new Float64Array(n), alpha: 1, pinned: -1 };
    const order = nodes.map((_, i) => i).sort((a, b) => s.near[b].length - s.near[a].length || a - b);
    order.forEach((i, k) => {
      const r = 18 * Math.sqrt(k + 0.5), v = k * 2.399963;
      [s.x[i], s.y[i]] = old.get(nodes[i].id) || [r * Math.cos(v), r * Math.sin(v)];
    });
    return s;
  }

  const PUSH = 260, SPAN = 62, PULL = 0.075;
  // Ét skridt. Giver false, når prikkerne er faldet til ro.
  function tick(s) {
    const { x, y, vx, vy, near, edges } = s, n = x.length;
    if (!n || s.alpha < 0.004) return false;
    s.alpha *= 0.975;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i];
      if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i];
    }
    // Et gitter: naboruderne regnes prik for prik, resten som ét tyngdepunkt pr. rude.
    const side = Math.max(1, Math.min(16, Math.floor(Math.sqrt(n) / 3)));
    const w = (Math.max(x1 - x0, y1 - y0) || 1) / side * 1.0001;
    const cells = Array.from({ length: side * side }, () => ({ list: [], x: 0, y: 0 }));
    const cx = new Int32Array(n), cy = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      cx[i] = Math.min(side - 1, (x[i] - x0) / w); cy[i] = Math.min(side - 1, (y[i] - y0) / w);
      const c = cells[cy[i] * side + cx[i]];
      c.list.push(i); c.x += x[i]; c.y += y[i];
    }
    const push = (i, px, py, mass) => {
      const dx = x[i] - px || (i % 2 ? 0.5 : -0.5), dy = y[i] - py || 0.3;
      const f = PUSH * mass * s.alpha / Math.max(60, dx * dx + dy * dy);
      vx[i] += dx * f; vy[i] += dy * f;
    };
    for (let i = 0; i < n; i++) {
      for (let r = 0, k = 0; r < side; r++) {
        for (let q = 0; q < side; q++, k++) {
          const c = cells[k], m = c.list.length;
          if (!m) continue;
          if (Math.abs(r - cy[i]) > 1 || Math.abs(q - cx[i]) > 1) push(i, c.x / m, c.y / m, m);
          else for (const j of c.list) if (j !== i) push(i, x[j], y[j], 1);
        }
      }
      vx[i] -= x[i] * PULL * s.alpha; vy[i] -= y[i] * PULL * s.alpha;
    }
    for (const [a, b] of edges) {
      const dx = x[b] - x[a] || 0.1, dy = y[b] - y[a] || 0.1, d = Math.hypot(dx, dy);
      const la = near[a].length, lb = near[b].length;
      const f = (d - SPAN) / d * s.alpha / Math.min(la, lb);
      const share = la / (la + lb);
      vx[b] -= dx * f * share; vy[b] -= dy * f * share;
      vx[a] += dx * f * (1 - share); vy[a] += dy * f * (1 - share);
    }
    for (let i = 0; i < n; i++) {
      if (i === s.pinned) { vx[i] = vy[i] = 0; continue; }
      vx[i] *= 0.6; vy[i] *= 0.6;
      x[i] += vx[i]; y[i] += vy[i];
    }
    return true;
  }

  // Zoom og plads, så alle prikker kan ses: skærm = punkt * k + (x, y).
  function fit(s, width, height, edge = 48) {
    if (!s.x.length) return { k: 1, x: width / 2, y: height / 2 };
    const x0 = Math.min(...s.x), x1 = Math.max(...s.x), y0 = Math.min(...s.y), y1 = Math.max(...s.y);
    const room = (a) => Math.max(40, a - 2 * edge);
    const k = Math.min(1.6, room(width) / (x1 - x0 || 1), room(height) / (y1 - y0 || 1));
    return { k, x: width / 2 - k * (x0 + x1) / 2, y: height / 2 - k * (y0 + y1) / 2 };
  }

  // Den nærmeste prik højst reach fra stedet, ellers -1.
  function hit(s, px, py, reach) {
    let best = -1, near = reach;
    for (let i = 0; i < s.x.length; i++) {
      const d = Math.hypot(s.x[i] - px, s.y[i] - py);
      if (d <= near) { near = d; best = i; }
    }
    return best;
  }

  /* Tegningen. styleOf(node): { color, ring, dash }. arrows(): vis pile. onSelect(node | null), onOpen(node).
   * direct(): true, når ét klik skal åbne noten med det samme. calm(): true, når
   * enheden har slået "reducer bevægelse" til. */
  function canvas(el, { styleOf, nameOf, onSelect, onOpen, calm, direct = () => false, arrows = () => false }) {
    const ctx = el.getContext('2d');
    let s = place({ nodes: [], edges: [] }), cam = { k: 1, x: 0, y: 0 }, w = 0, h = 0;
    let center = null, selected = null, hover = -1, follow = true, frame = 0, dirty = false, still = true, look = {}, widths = new Map();

    const at = (id) => s.nodes.findIndex((n) => n.id === id);
    const toWorld = (px, py) => [(px - cam.x) / cam.k, (py - cam.y) / cam.k];
    const size = (i) => radius(s.nodes[i].mentions) * Math.min(1.5, Math.max(0.45, Math.sqrt(cam.k)));

    function theme() {
      const css = getComputedStyle(el), v = (name) => css.getPropertyValue(name).trim();
      look = { surface: v('--surface'), ink: v('--ink'), muted: v('--ink-muted'), line: v('--secondary-grey'), brown: v('--secondary-brown'), font: css.fontFamily };
      widths = new Map();
      paint();
    }
    function resize() {
      const box = el.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
      if (!box.width || !box.height) return;
      w = box.width; h = box.height;
      el.width = Math.round(w * dpr); el.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (follow) cam = fit(s, w, h);
      draw();
    }
    const run = () => { if (!frame) frame = requestAnimationFrame(step); };
    const paint = () => { dirty = true; run(); };

    // Højst 8 ms regning pr. billede, så zoom og træk ikke hakker. Uden bevægelse vises kun slutningen.
    function step() {
      frame = 0;
      if (!el.isConnected || !el.getClientRects().length) return;
      const stop = performance.now() + 8;
      const quiet = calm() && drag?.i === undefined;
      let moving = false;
      if (!still) do moving = tick(s); while (moving && performance.now() < stop);
      const ended = !still && !moving;
      if (!moving) still = true;
      if ((moving && !quiet) || ended || dirty) {
        if (follow && (moving || ended)) cam = fit(s, w, h);
        if (!(quiet && moving)) draw();
        dirty = false;
      }
      if (moving) run();
    }

    function label(i) {
      const t = nameOf(s.nodes[i]);
      return t.length > 32 ? `${t.slice(0, 31).trimEnd()}…` : t;
    }
    function draw() {
      ctx.clearRect(0, 0, w, h);
      const n = s.nodes.length, focus = hover >= 0 ? hover : at(selected);
      const lit = focus >= 0 ? new Set([focus, ...s.near[focus]]) : null;
      const X = (i) => s.x[i] * cam.k + cam.x, Y = (i) => s.y[i] * cam.k + cam.y;
      const lines = (test, color, width, alpha) => {
        ctx.beginPath();
        for (const [a, b] of s.edges) if (test(a, b)) { ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); }
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha; ctx.stroke();
      };
      const mine = (a, b) => a === focus || b === focus;
      lines((a, b) => !mine(a, b), look.line, 1, lit ? 0.2 : 0.55);
      if (lit) lines(mine, look.brown, 1.5, 1);
      // Pilen peger på den note, linket fører til, og står ved kanten af prikken. Langt ude er der ikke plads.
      const low = new Map(); // hvor langt ned en pil når under prikken, så titlen kan stå lige under den
      const heads = (test, color, alpha) => {
        ctx.beginPath();
        const head = (a, b) => {
          const dx = X(b) - X(a), dy = Y(b) - Y(a), d = Math.hypot(dx, dy), long = 8;
          const gap = size(b) + (s.nodes[b].id === selected || s.nodes[b].id === center ? 6.5 : 3);
          if (d < gap + size(a) + long + 4) return;
          const ux = dx / d, uy = dy / d, x = X(b) - ux * gap, y = Y(b) - uy * gap;
          low.set(b, Math.max(low.get(b) || 0, 3.5 * Math.abs(ux) - uy * (gap + long)));
          ctx.moveTo(x, y);
          ctx.lineTo(x - ux * long - uy * 3.5, y - uy * long + ux * 3.5);
          ctx.lineTo(x - ux * long + uy * 3.5, y - uy * long - ux * 3.5);
          ctx.closePath();
        };
        for (const [a, b, both] of s.edges) if (test(a, b)) { head(a, b); if (both) head(b, a); }
        ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.fill();
      };
      if (arrows() && cam.k > 0.4) {
        heads((a, b) => !mine(a, b), look.line, lit ? 0.3 : 1);
        if (lit) heads(mine, look.brown, 1);
      }
      const seen = (i, m = 40) => X(i) > -m && X(i) < w + m && Y(i) > -m && Y(i) < h + m;
      for (let i = 0; i < n; i++) {
        if (!seen(i)) continue;
        const { color, ring, dash } = styleOf(s.nodes[i]), r = size(i);
        ctx.globalAlpha = lit && !lit.has(i) ? 0.25 : 1;
        ctx.beginPath(); ctx.arc(X(i), Y(i), r + 1.5, 0, 7); ctx.fillStyle = look.surface; ctx.fill();
        ctx.beginPath(); ctx.arc(X(i), Y(i), ring ? Math.max(1, r - 1.25) : r, 0, 7);
        if (dash) { ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([3, 2.5]); ctx.stroke(); ctx.setLineDash([]); }
        else if (ring) { ctx.strokeStyle = color; ctx.lineWidth = 2.5; ctx.stroke(); } else { ctx.fillStyle = color; ctx.fill(); }
        if (s.nodes[i].id === selected || s.nodes[i].id === center) {
          ctx.beginPath(); ctx.arc(X(i), Y(i), r + 4, 0, 7); ctx.strokeStyle = look.brown; ctx.lineWidth = 2; ctx.stroke();
        }
      }
      // Titler: den valgte og dens naboer først, så dem med flest links, og kun hvor der er plads.
      const first = (i) => (i === focus ? 3 : s.nodes[i].id === center ? 2 : lit?.has(i) ? 1 : 0);
      const order = s.nodes.map((_, i) => i).filter((i) => seen(i, 0) && (!lit || lit.has(i)) && (still || n < 60 || first(i) > 1))
        .sort((a, b) => first(b) - first(a) || s.near[b].length - s.near[a].length);
      // Titlerne må heller ikke dække prikker. Den valgte og midten vises altid.
      const taken = [], dots = order.length > 400 ? [] : s.nodes.map((_, i) => i).filter((i) => seen(i) && (!lit || lit.has(i)))
        .map((i) => { const r = size(i); return [X(i) - r, Y(i) - r, X(i) + r, Y(i) + r]; });
      const covers = (box) => (t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1];
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
      for (const i of order) {
        if (taken.length >= 120) break;
        const strong = first(i) > 1, text = label(i), key = `${strong} ${text}`;
        ctx.font = `${strong ? 600 : 400} 13px ${look.font}`;
        if (!widths.has(key)) widths.set(key, ctx.measureText(text).width);
        const half = widths.get(key) / 2 + 3, y = Y(i) + Math.max(size(i) + 5, (low.get(i) || 0) + 3);
        const x = strong ? Math.min(w - half, Math.max(half, X(i))) : X(i);
        const box = [x - half, y - 1, x + half, y + 16];
        if (!strong && (taken.some(covers(box)) || dots.some(covers(box)))) continue;
        taken.push(box);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = look.surface; ctx.lineWidth = 4; ctx.strokeText(text, x, y);
        ctx.fillStyle = strong ? look.ink : look.muted; ctx.fillText(text, x, y);
      }
      ctx.globalAlpha = 1;
    }

    function zoom(factor, px = w / 2, py = h / 2) {
      const k = Math.min(5, Math.max(0.05, cam.k * factor)), f = k / cam.k;
      cam = { k, x: px - (px - cam.x) * f, y: py - (py - cam.y) * f };
      follow = false;
      paint();
    }
    function select(id) { selected = id; onSelect(id === null ? null : s.nodes[at(id)]); paint(); }

    const points = new Map();
    let drag = null, tapped = null;
    const pos = (e) => { const b = el.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    const under = (px, py, touch) => {
      const [x, y] = toWorld(px, py);
      return hit(s, x, y, (touch ? 24 : 14) / cam.k);
    };
    const letGo = () => { s.pinned = -1; drag = null; };
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      el.setPointerCapture(e.pointerId);
      const p = pos(e);
      points.set(e.pointerId, p);
      if (points.size > 1) { letGo(); return; }
      const i = under(...p, e.pointerType !== 'mouse');
      drag = { from: p, last: p, moved: false, ...(i >= 0 && { i }) };
    });
    el.addEventListener('pointermove', (e) => {
      const p = pos(e);
      if (!points.has(e.pointerId)) {
        const i = e.pointerType === 'mouse' ? under(...p, false) : -1;
        el.style.cursor = i >= 0 ? 'pointer' : '';
        if (i !== hover) { hover = i; paint(); }
        return;
      }
      if (points.size === 2) {
        const [a, b] = [...points.keys()], other = points.get(e.pointerId === a ? b : a), was = points.get(e.pointerId);
        const gap = (q) => Math.max(1, Math.hypot(q[0] - other[0], q[1] - other[1]));
        cam.x += (p[0] - was[0]) / 2; cam.y += (p[1] - was[1]) / 2;
        points.set(e.pointerId, p);
        zoom(gap(p) / gap(was), (p[0] + other[0]) / 2, (p[1] + other[1]) / 2);
        return;
      }
      points.set(e.pointerId, p);
      if (!drag) return;
      if (!drag.moved && Math.hypot(p[0] - drag.from[0], p[1] - drag.from[1]) < 6) return;
      drag.moved = true; follow = false;
      if (drag.i === undefined) { cam.x += p[0] - drag.last[0]; cam.y += p[1] - drag.last[1]; }
      else {
        s.pinned = drag.i;
        [s.x[drag.i], s.y[drag.i]] = toWorld(...p);
        if (!calm()) { s.alpha = Math.max(s.alpha, s.nodes.length > 600 ? 0.05 : 0.25); still = false; }
      }
      drag.last = p;
      paint();
    });
    const up = (e) => {
      const d = drag, clicked = points.delete(e.pointerId) && d && !d.moved && e.type === 'pointerup';
      letGo();
      // Slipper man den ene af to fingre, fortsætter den anden med at flytte billedet.
      if (points.size === 1) { const p = [...points.values()][0]; drag = { from: p, last: p, moved: true }; }
      tapped = clicked ? { node: d.i === undefined ? null : s.nodes[d.i] } : null;
    };
    // Først ved click: lukkede grafen allerede ved pointerup, ville trykket ramme det, der ligger under.
    el.addEventListener('click', () => {
      if (!tapped) return;
      const { node } = tapped;
      tapped = null;
      if (node && (direct() || node.id === selected)) onOpen(node); else select(node ? node.id : null);
    });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', () => { if (hover >= 0) { hover = -1; paint(); } });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoom(Math.exp(-Math.max(-120, Math.min(120, step)) * (e.ctrlKey ? 0.01 : 0.002)), ...pos(e));
    }, { passive: false });
    new ResizeObserver(resize).observe(el);

    return {
      // g fra view(). De prikker, der var der før, bliver, hvor de var.
      show(g, mid = null) {
        const old = new Map(s.nodes.map((n, i) => [n.id, [s.x[i], s.y[i]]]));
        s = place(g, old); center = mid; follow = true; still = false; hover = -1; points.clear(); letGo();
        if (at(selected) < 0) select(null);
        theme(); resize(); run();
      },
      // Samme noter og streger (se same): kun titler, farver og midten er nye, og intet flytter sig.
      update(g, mid = null) { s.nodes = g.nodes; center = mid; theme(); },
      clear() { s = place({ nodes: [], edges: [] }); selected = null; onSelect(null); },
      zoom, theme, select,
      all() { follow = true; cam = fit(s, w, h); paint(); },
      // Til test: hvor prikken er på skærmen, og om alt er faldet til ro.
      where: (id) => { const i = at(id); return i < 0 ? null : [s.x[i] * cam.k + cam.x, s.y[i] * cam.k + cam.y]; },
      state: () => ({ still, k: cam.k, nodes: s.nodes.map((n) => n.id), selected }),
    };
  }

  const Graf = { graph, view, same, place, tick, fit, hit, radius, canvas };
  if (typeof module !== 'undefined' && module.exports) module.exports = Graf;
  else root.Graf = Graf;
})(typeof self !== 'undefined' ? self : this);
