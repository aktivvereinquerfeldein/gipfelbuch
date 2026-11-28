// Welt, Weitermachen: prüfen, ob von einem früheren Lauf geholte Dateien vollständig sind (sonst wird neu gerechnet).
// Aufruf: node pm_pruefen.mjs <datei.pmtiles> …            PMTiles: Kopf lesbar, Dateigröße = Datenanfang + Datenlänge, Verzeichnis lesbar,
//         node pm_pruefen.mjs --zellen <ordner>              Kartenstücke: zellen-index.json da, zu jeder Ebene mit Zellen die Datei da und heil.
// Ende mit Code 0 = alles heil, 1 = etwas fehlt oder ist kaputt.
import fs from "node:fs";
import path from "node:path";
import { PmLeser } from "../pmtiles_node.mjs";

function heil(f) {
  try {
    const L = new PmLeser(f); const gr = fs.statSync(f).size;
    // Teile dürfen in beliebiger Reihenfolge liegen (Planetiler schreibt z. B. die Beschreibung ans Ende): Datei endet mit dem letzten Teil
    const ende = Math.max(L.rootOff + L.rootLen, L.metaOff + L.metaLen, L.leafOff + L.leafLen, L.dataOff + L.dataLen);
    if (gr !== ende) return `${f}: Größe ${gr}, erwartet ${ende}`;
    if (L.metaLen) L.meta();   // Beschreibung lesbar
    if (!L.root.length) return `${f}: leeres Verzeichnis`;
    const erste = L.root[0]; if (erste.run === 0) L.dir(L.leafOff + erste.off, erste.len);   // erstes Blatt lesbar
    const letzte = L.root[L.root.length - 1]; if (letzte.run === 0) L.dir(L.leafOff + letzte.off, letzte.len);
    return null;
  } catch (e) { return `${f}: ${e.message}`; }
}

const arg = process.argv.slice(2); const fehler = [];
if (arg[0] === "--zellen") {
  const d = arg[1]; const ix = path.join(d, "zellen-index.json");
  if (!fs.existsSync(ix)) fehler.push(`${ix} fehlt`);
  else {
    const z = JSON.parse(fs.readFileSync(ix, "utf8")); const keys = Object.keys(z.pack || {});
    if (!keys.length) fehler.push(`${ix}: keine Ebenen`);
    for (const k of keys) {
      if (!Object.keys(z.zellen?.[k] || {}).length) continue;
      const f = path.join(d, `zellen-${k}.pmtiles`);
      if (!fs.existsSync(f)) fehler.push(`${f} fehlt`); else { const h = heil(f); if (h) fehler.push(h); }
    }
    if (!fehler.length) console.log(`Kartenstücke heil: ${keys.length} Ebenen`);
  }
} else {
  if (!arg.length) fehler.push("keine Datei angegeben");
  for (const f of arg) { const h = heil(f); if (h) fehler.push(h); else console.log(`${f}: heil (${(fs.statSync(f).size / 1e9).toFixed(1)} GB)`); }
}
for (const f of fehler) console.log("KAPUTT " + f);
process.exit(fehler.length ? 1 : 0);
