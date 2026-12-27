const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('ingen to funktioner i app.js har samme navn', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const names = [...src.matchAll(/^(?:async )?function (\w+)/gm)].map((m) => m[1]);
  assert.ok(names.length > 100);
  assert.deepStrictEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});
