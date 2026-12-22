/* MCP-serveren: værktøjerne, Claude ser, og HTTP-delen med nøgletjek.
 * Stateless: hver forespørgsel får sin egen server og transport, så funktionen
 * kan køre på flere instanser uden sessioner. Svar sendes som JSON. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { aabnLager, OpgaveFejl } from './lager.js';
import { opretOpgave, visOpgaver, markerFaerdig } from './opgaver.js';
import { opretNote, visNoter, laesNote, tilfoejTilNote } from './noter.js';

const INSTRUKTIONER = `9Notes er Dennis' egen app til noter og opgaver.
Opgaver er korte gøremål i opgavelister, som kan markeres som færdige. Angives ingen liste, havner en ny opgave i listen "Opgaver", hvis den findes, og ellers i den øverste liste i appen.
En opgave har kun en tekst, valgfri detaljer og en liste. Der er ingen frist eller dato, så skriv en frist ind i teksten.
Brug vis_opgaver for at se listernes navne og opgavernes id'er, før en opgave markeres som færdig.
Noter er længere tekster til at læse og skrive i, fx referater, idéer og opskrifter. De kan ikke markeres som færdige. Brug opret_note til noget, der skal gemmes og læses, og opret_opgave til noget, der skal gøres.
En note har intet titelfelt: appen viser notens første linje som titel. Brug vis_noter for at se, hvilke noter der allerede findes.
Brug laes_note for at læse en hel note. Brug tilfoej_til_note for at skrive videre i en eksisterende note, fx en logbog eller en indkøbsliste, i stedet for at oprette en ny. Den tilføjer kun: det, der står i noten i forvejen, ændres ikke. Som standard kommer det nye lige under titlen; med placering "bund" kommer det sidst.
Broen kan ikke rette eller slette tekst i en note. Arkiverede noter og noter i papirkurven kan hverken læses eller ændres.`;

// aabn() åbner lageret forfra ved hvert kald, så en fjernet adgang virker med det samme.
export function buildServer(aabn) {
  const kald = (fn) => (args) => svar(async () => fn(await aabn(), args));
  const server = new McpServer({ name: '9notes', version: '1.0.0' }, { instructions: INSTRUKTIONER });

  server.registerTool('opret_opgave', {
    title: 'Opret opgave i 9Notes',
    description: 'Opretter en ny opgave i 9Notes. Den dukker op på alle Dennis\' enheder inden for få sekunder. '
      + 'Der er intet frist-felt, så en frist eller dag skrives ind i teksten, fx "Ring til revisoren fredag".',
    inputSchema: {
      tekst: z.string().max(1000).describe('Selve opgaven, kort og præcis.'),
      detaljer: z.string().max(10000).optional().describe('Valgfri ekstra tekst, der vises under opgaven.'),
      liste: z.string().max(200).optional().describe('Navnet på listen. Udelades den, havner opgaven i listen "Opgaver", hvis den findes, og ellers i den øverste liste i appen. Svaret fortæller, hvilken liste det blev.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, kald(opretOpgave));

  server.registerTool('vis_opgaver', {
    title: 'Vis opgaver i 9Notes',
    description: 'Viser de åbne opgaver i 9Notes med id, tekst og detaljer, grupperet efter liste. '
      + 'Uden liste vises alle lister, også de tomme, så du kan se listernes navne.',
    inputSchema: {
      liste: z.string().max(200).optional().describe('Vis kun denne liste.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, kald(visOpgaver));

  server.registerTool('marker_faerdig', {
    title: 'Markér opgave som færdig',
    description: 'Markerer en opgave i 9Notes som færdig. Find id\'et med vis_opgaver først.',
    inputSchema: {
      id: z.string().max(128).describe('Opgavens id fra vis_opgaver.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, kald(markerFaerdig));

  server.registerTool('opret_note', {
    title: 'Opret note i 9Notes',
    description: 'Opretter en ny note i 9Notes til tekst, der skal gemmes og læses, fx et referat eller en idé. '
      + 'Den dukker op øverst i noterne på alle Dennis\' enheder inden for få sekunder. Brug opret_opgave til gøremål.',
    inputSchema: {
      titel: z.string().max(200).optional().describe('Valgfri titel. Den bliver notens første linje som Overskrift 1.'),
      indhold: z.string().max(20000).describe('Notens tekst. Hver linje bliver et afsnit; linjer, der starter med "- ", bliver punkter.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, kald(opretNote));

  server.registerTool('vis_noter', {
    title: 'Vis noter i 9Notes',
    description: 'Viser de senest ændrede noter i 9Notes med id, titel og et kort uddrag. '
      + 'Arkiverede noter og noter i papirkurven vises ikke. '
      + 'Brug den for at se, hvad der allerede findes, før du opretter en ny note.',
    inputSchema: {
      antal: z.number().int().min(1).max(50).optional().describe('Hvor mange noter der vises (standard 10).'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, kald(visNoter));

  server.registerTool('laes_note', {
    title: 'Læs note i 9Notes',
    description: 'Viser hele teksten i én note i 9Notes. Hver linje er et afsnit, og punkter starter med "- ". '
      + 'Formatering, tabeller og billeder vises som ren tekst eller udelades. Find id\'et med vis_noter først.',
    inputSchema: {
      id: z.string().max(128).describe('Notens id fra vis_noter.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, kald(laesNote));

  server.registerTool('tilfoej_til_note', {
    title: 'Tilføj til note i 9Notes',
    description: 'Tilføjer tekst til en eksisterende note i 9Notes uden at ændre det, der står i forvejen. '
      + 'Som standard kommer teksten lige under notens titel (første linje); med placering "bund" kommer den sidst. '
      + 'Ændringen dukker op på alle Dennis\' enheder inden for få sekunder. Find id\'et med vis_noter først.',
    inputSchema: {
      id: z.string().max(128).describe('Notens id fra vis_noter.'),
      indhold: z.string().max(20000).describe('Teksten, der tilføjes. Hver linje bliver et afsnit; linjer, der starter med "- ", bliver punkter.'),
      placering: z.enum(['top', 'bund']).optional().describe('"top" (standard) lige under titlen eller "bund" sidst i noten.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, kald(tilfoejTilNote));

  return server;
}

// Kun fejlens art og sted, aldrig dens tekst: den kunne rumme noget fra en note.
const fejlType = (e) => ({ navn: e?.name, kode: e?.code, sted: String(e?.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 4) });

// Resultatet sendes som JSON-tekst. En OpgaveFejl vises for Claude; andre fejl logges.
async function svar(fn) {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await fn(), null, 2) }] };
  } catch (e) {
    if (e instanceof OpgaveFejl) return { content: [{ type: 'text', text: e.message }], isError: true };
    console.error('9Notes-broen fejlede', fejlType(e));
    return { content: [{ type: 'text', text: 'Der skete en fejl i 9Notes-broen. Prøv igen om lidt.' }], isError: true };
  }
}

/* ---------- Adgang ----------
 * Nøglen kan stå i adressen (…/ninemcp/<nøgle>/mcp) eller i headeren
 * Authorization: Bearer <nøgle>. Begge sammenlignes i konstant tid. */
const digest = (s) => createHash('sha256').update(String(s)).digest();

export function keyMatches(given, expected) {
  if (!given || !expected) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

export function keysFromRequest(req) {
  const keys = [];
  const auth = /^Bearer\s+(\S+)\s*$/i.exec(req.headers?.authorization || '');
  if (auth) keys.push(auth[1]);
  const parts = String(req.path || '').split('/').filter(Boolean);
  if (parts[0] === 'ninemcp') parts.shift(); // når adressen er …cloudfunctions.net/ninemcp/…
  if (parts.at(-1) === 'mcp') parts.pop();
  if (parts.length === 1) keys.push(parts[0]);
  return keys;
}

export function createHandler({ db, uid, key, privateKey = () => null }) {
  return async (req, res) => {
    const expected = key();
    // Uden den rigtige nøgle afslører serveren ikke, at den findes.
    if (!expected || !keysFromRequest(req).some((k) => keyMatches(k, expected))) {
      res.status(404).send('Not found');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).set('Allow', 'POST')
        .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
      return;
    }
    const server = buildServer(() => aabnLager({ db: db(), uid: uid(), privateKey: privateKey() }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('9Notes-broen: forespørgslen fejlede', fejlType(e));
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      }
    }
  };
}
