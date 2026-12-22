// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Qr = require('../qr.js');

/* En lille læser, skrevet for sig selv ud fra standarden: læser formatet, fjerner masken,
 * samler bittene i zigzag og tjekker rettelseskoden (alle syndromer skal være 0). */
const MASKS = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2,
  (r, c) => ((r * c) % 2) + ((r * c) % 3), (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2];
function read(m) {
  const cells = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const copy = [[20, 8], [19, 8], [18, 8], [17, 8], [16, 8], [15, 8], [14, 8], [8, 13], [8, 14], [8, 15], [8, 16], [8, 17], [8, 18], [8, 19], [8, 20]];
  const bitsOf = (list) => list.reduce((n, [r, c]) => (n << 1) | (m[r][c] ? 1 : 0), 0);
  assert.strictEqual(bitsOf(cells), bitsOf(copy), 'de to formatfelter er ens');
  const format = bitsOf(cells) ^ 0b101010000010010;
  let rem = format;
  for (let i = 14; i >= 10; i--) if (rem >> i & 1) rem ^= 0b10100110111 << (i - 10);
  assert.strictEqual(rem, 0, 'formatets kontrol');
  assert.strictEqual(format >> 13, 0b00, 'niveau M');
  const mask = MASKS[(format >> 10) & 7];
  const reserved = (r, c) => (r < 9 && c < 9) || (r < 9 && c > 12) || (r > 12 && c < 9) || r === 6 || c === 6;
  const bits = [];
  let up = true;
  for (let col = 20; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < 21; i++) for (const c of [col, col - 1]) {
      const r = up ? 20 - i : i;
      if (!reserved(r, c)) bits.push((m[r][c] ? 1 : 0) ^ (mask(r, c) === 0 ? 1 : 0));
    }
    up = !up;
  }
  assert.strictEqual(bits.length, 208);
  const bytes = Array.from({ length: 26 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
  const mul = (a, b) => { let p = 0; for (; b; b >>= 1) { if (b & 1) p ^= a; a = a & 128 ? (a << 1) ^ 285 : a << 1; } return p; };
  for (let i = 0, x = 1; i < 10; i++, x = mul(x, 2)) assert.strictEqual(bytes.reduce((s, b) => mul(s, x) ^ b, 0), 0, `syndrom ${i}`);
  const num = (at, n) => parseInt(bits.slice(at, at + n).join(''), 2);
  assert.strictEqual(num(0, 4), 2);
  const AL = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
  const n = num(4, 9);
  let out = '';
  for (let i = 0, at = 13; i < n; i += 2) {
    if (i + 1 < n) { const v = num(at, 11); out += AL[Math.floor(v / 45)] + AL[v % 45]; at += 11; } else out += AL[num(at, 6)];
  }
  return out;
}

test('koden kan læses igen', () => {
  for (const s of ['0123456789ABCDEFGHJK', 'ZZZZZZZZZZZZZZZZZZZZ', '00000000000000000000', '7KQMP2XD9HTN4BWCJ6RV', 'ABC']) {
    const m = Qr.matrix(s);
    assert.strictEqual(m.length, 21);
    assert.strictEqual(read(m), s);
  }
});

test('hjørnemønstre, tidslinjer og den faste mørke prik er på plads', () => {
  const m = Qr.matrix('7KQMP2XD9HTN4BWCJ6RV');
  for (const [r, c] of [[0, 0], [0, 14], [14, 0]]) {
    const rows = [0, 1, 2, 3, 4, 5, 6].map((i) => m[r + i].slice(c, c + 7).map((x) => (x ? 1 : 0)).join(''));
    assert.deepStrictEqual(rows, ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']);
  }
  for (let i = 8; i < 13; i++) { assert.strictEqual(m[6][i], i % 2 === 0); assert.strictEqual(m[i][6], i % 2 === 0); }
  assert.strictEqual(m[13][8], true);
});

test('for lang tekst eller tegn, koden ikke kan rumme, afvises', () => {
  assert.throws(() => Qr.matrix('A'.repeat(21)));
  assert.throws(() => Qr.matrix('abc'));
});

test('tegningen har en lys kant og ingen adresser', () => {
  const svg = Qr.svg('7KQMP2XD9HTN4BWCJ6RV');
  assert.match(svg, /viewBox="0 0 29 29"/);
  assert.doesNotMatch(svg.replace('http://www.w3.org/2000/svg', ''), /http/);
});
