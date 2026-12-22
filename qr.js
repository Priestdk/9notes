/* Tegner en QR-kode med koden til en ny enhed. Kun den mindste størrelse (version 1, 21×21,
 * niveau M) med store bogstaver og tal: den har plads til netop de 20 tegn, koden fylder. */
(function (root) {
  const N = 21;
  const DATA = 16; // databytes; de sidste 10 af de 26 er rettelseskode
  const EC = 10;
  const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
  const MASKS = [
    (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
    (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  // Tekst → 16 databytes: type, antal, to tegn ad gangen i 11 bit og fyld til sidst.
  function encode(text) {
    if (text.length > 20 || [...text].some((c) => !CHARS.includes(c))) throw new Error('Teksten kan ikke være i QR-koden');
    let bits = '';
    const add = (n, len) => { bits += n.toString(2).padStart(len, '0'); };
    add(2, 4);
    add(text.length, 9);
    for (let i = 0; i < text.length; i += 2) {
      const a = CHARS.indexOf(text[i]);
      if (i + 1 < text.length) add(a * 45 + CHARS.indexOf(text[i + 1]), 11);
      else add(a, 6);
    }
    bits += '0'.repeat(Math.min(4, DATA * 8 - bits.length));
    bits += '0'.repeat((8 - (bits.length % 8)) % 8);
    const bytes = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
    for (let i = 0; bytes.length < DATA; i++) bytes.push(i % 2 ? 17 : 236);
    return bytes;
  }

  // Reed-Solomon over GF(256) med polynomiet 285.
  function mul(a, b) {
    let p = 0;
    for (; b; b >>= 1) {
      if (b & 1) p ^= a;
      a = a & 128 ? (a << 1) ^ 285 : a << 1;
    }
    return p;
  }
  function correction(data) {
    let gen = [1];
    for (let i = 0, x = 1; i < EC; i++, x = mul(x, 2)) {
      gen = [...gen, 0].map((g, j) => g ^ (j ? mul(gen[j - 1], x) : 0));
    }
    const rest = [...data, ...new Array(EC).fill(0)];
    for (let i = 0; i < data.length; i++) {
      const f = rest[i];
      gen.forEach((g, j) => { rest[i + j] ^= mul(g, f); });
    }
    return rest.slice(data.length);
  }

  // De faste mønstre. null = plads til data.
  function frame() {
    const m = Array.from({ length: N }, () => new Array(N).fill(null));
    for (const [r0, c0] of [[0, 0], [0, N - 7], [N - 7, 0]]) {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        if (m[r0 + r]?.[c0 + c] === undefined) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        m[r0 + r][c0 + c] = ring !== 2 && ring !== 4;
      }
    }
    for (let i = 8; i < N - 8; i++) m[6][i] = m[i][6] = i % 2 === 0;
    for (let i = 0; i < 9; i++) { m[8][i] ??= false; m[i][8] ??= false; }
    for (let i = N - 8; i < N; i++) { m[8][i] ??= false; m[i][8] ??= false; }
    m[N - 8][8] = true;
    return m;
  }

  function setFormat(m, mask) {
    let rest = mask << 10; // niveau M er 00
    for (let i = 14; i >= 10; i--) if ((rest >> i) & 1) rest ^= 0b10100110111 << (i - 10);
    const bits = ((mask << 10) | rest) ^ 0b101010000010010;
    for (let i = 0; i < 15; i++) {
      const on = ((bits >> (14 - i)) & 1) === 1;
      if (i < 8) m[8][i < 6 ? i : i + 1] = on; else m[i === 8 ? 7 : 14 - i][8] = on;
      if (i < 7) m[N - 1 - i][8] = on; else m[8][N - 15 + i] = on;
    }
  }

  // Standardens straffepoint: lange streger, firkanter, falske hjørner og skæv fordeling.
  function penalty(m) {
    const row = (r) => m[r].map((x) => (x ? 1 : 0)).join('');
    const col = (c) => m.map((x) => (x[c] ? 1 : 0)).join('');
    let sum = 0, dark = 0;
    for (let i = 0; i < N; i++) for (const s of [row(i), col(i)]) {
      for (const run of s.match(/0{5,}|1{5,}/g) || []) sum += run.length - 2;
      for (let j = 0; j + 11 <= N; j++) if (/^(10111010000|00001011101)$/.test(s.slice(j, j + 11))) sum += 40;
    }
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      if (m[r][c]) dark++;
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) sum += 3;
    }
    return sum + 10 * Math.floor(Math.abs((dark * 100) / (N * N) - 50) / 5);
  }

  function matrix(text) {
    const data = encode(String(text));
    const bits = [...data, ...correction(data)].map((b) => b.toString(2).padStart(8, '0')).join('');
    let best = null;
    MASKS.forEach((mask, i) => {
      const m = frame();
      let at = 0;
      for (let right = N - 1, up = true; right > 0; right -= 2, up = !up) {
        if (right === 6) right--;
        for (let k = 0; k < N; k++) for (const c of [right, right - 1]) {
          const r = up ? N - 1 - k : k;
          if (m[r][c] === null) m[r][c] = (bits[at++] === '1') !== mask(r, c);
        }
      }
      setFormat(m, i);
      const p = penalty(m);
      if (!best || p < best.p) best = { m, p };
    });
    return best.m;
  }

  // Altid sort på hvidt med en lys kant på 4 felter, også i mørkt tema, så kameraet kan læse den.
  function svg(text) {
    const path = matrix(text).flatMap((row, r) => row.map((on, c) => (on ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N + 8} ${N + 8}" shape-rendering="crispEdges" aria-hidden="true"><path fill="#fff" d="M0 0h${N + 8}v${N + 8}H0z"/><path fill="#000" d="${path}"/></svg>`;
  }

  const Qr = { matrix, svg };
  if (typeof module !== 'undefined' && module.exports) module.exports = Qr;
  else root.Qr = Qr;
})(typeof self !== 'undefined' ? self : this);
