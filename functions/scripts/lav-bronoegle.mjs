/* Laver broens nøglepar til låste noter. Den private nøgle skrives i en fil, som kun du kan læse,
 * og som slettes, når den er lagt i Secret Manager (se README.md). Den vises aldrig på skærmen.
 * Brug: node scripts/lav-bronoegle.mjs <fil uden for repoet> */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Krypto from '../src/krypto.cjs';

const out = process.argv[2] && resolve(process.argv[2]);
const repo = fileURLToPath(new URL('../..', import.meta.url));
if (!out || `${out}/`.startsWith(repo)) {
  console.error('Angiv en fil uden for repoet, fx node scripts/lav-bronoegle.mjs "$TMPDIR/bronoegle"');
  process.exit(1);
}
const pair = await Krypto.newBridgePair();
writeFileSync(out, pair.privateKey, { mode: 0o600, flag: 'wx' });
console.log(`Den offentlige nøgle (bridgeKey i firebase-config.js):\n${pair.publicKey}`);
