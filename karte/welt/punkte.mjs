// Welt: Kartenstücke (Hütten, Alpen, Täler, Gebirge, Flurnamen, Wegweiser, Waldnamen, Sportplätze) als Vektor-Ebene „r“ fürs Kartenpaket,
// damit sie mit der Karte in EINER Kachel kommen (wie bei Wegen). Jedes Objekt wird mit GENAU der App-Funktion elToFeat (index.html) umgewandelt,
// Mindestzoom wie RTDEF[k].minz in der App, doppelte Objekte (Zellgrenzen) nur einmal, Alp-Gebäude neben gleichnamigem Alp-Punkt weg (wie pushData).
// Hütten im bisherigen Gebiet (Österreich + Südtirol, Abdeckung aus karte/aktuell.json) NICHT – dort lädt die App sie weiter mit den geprüften
// Öffnungszeiten (gb_huetten). Parkplätze (Auswahl am Gerät) bleiben ebenfalls einzeln.
// Aufruf: node punkte.mjs <index.html> <zp-Ordner mit zellen-*.pmtiles> <aus.geojsonl> [aktuell.json]
import fs from "node:fs";
import zlib from "node:zlib";
import vm from "node:vm";
import { PmLeser, idZuZxy } from "../pmtiles_node.mjs";

const [, , HTML, ZP, AUS, AKT] = process.argv;
const html = fs.readFileSync(HTML, "utf8");
function grab(start) {
  const i = html.indexOf(start); if (i < 0) throw new Error("nicht gefunden: " + start);
  let j = html.indexOf("{", i), d = 0, q = null;
  for (; j < html.length; j++) {
    const c = html[j];
    if (q) { if (c === "\\") { j++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") { q = c; continue; }
    if (c === "/" && html[j + 1] === "/") { j = html.indexOf("\n", j); continue; }
    if (c === "/" && /[(,=:[!&|?{};]\s*$/.test(html.slice(Math.max(0, j - 20), j))) {
      for (j++; j < html.length && html[j] !== "/"; j++) { if (html[j] === "\\") j++; else if (html[j] === "[") { while (html[++j] !== "]") if (html[j] === "\\") j++; } }
      continue;
    }
    if (c === "{") d++; else if (c === "}") { d--; if (d === 0) return html.slice(i, j + 1); }
  }
  throw new Error("Ende nicht gefunden: " + start);
}
const code = [grab("function hav("), grab("const SACT="), grab("function axisLine("), grab("function vfGrade("), grab("function elToFeat(")].join(";\n");
const ctx = {}; vm.createContext(ctx); vm.runInContext(code + ";\nthis.elToFeat=elToFeat;this.hav=hav;", ctx);
const { elToFeat, hav } = ctx;

// Mindestzoom je Art wie in der App (RTDEF)
const KEYS = ["valley", "range", "area", "guide", "hut", "forest", "spt"];
const rt = grab("const RTDEF=");
const MINZ = {}; for (const k of KEYS) { const m = rt.match(new RegExp(`\\b${k}:\\{minz:([\\d.]+)`)); if (!m) throw new Error("minz fehlt " + k); MINZ[k] = +m[1]; }
console.log("Mindestzoom", JSON.stringify(MINZ));

// Abdeckung des bisherigen Gebiets (wie zelleAbgedeckt im Worker)
const A = AKT && fs.existsSync(AKT) ? JSON.parse(fs.readFileSync(AKT, "utf8")) : null;
const abgedeckt = (size, ix, iy) => { const r = A && A.zellen && A.zellen[String(size)] && A.zellen[String(size)][iy]; return !!r && r.some(([v, b]) => ix >= v && ix <= b); };
const idx = JSON.parse(fs.readFileSync(`${ZP}/zellen-index.json`, "utf8"));

const out = fs.openSync(AUS, "w"); let n = 0; const zahl = {};
const alpPt = new Map(); const bld = [];   // Alp-Punkte nach Name, Alp-Gebäude zum späteren Prüfen
const schreibe = (f, k) => { const mz = Math.max(8, Math.floor(MINZ[k])); fs.writeSync(out, JSON.stringify({ type: "Feature", properties: f.properties, geometry: f.geometry, tippecanoe: { minzoom: mz } }) + "\n"); n++; zahl[k] = (zahl[k] || 0) + 1; };
for (const k of KEYS) {
  const datei = `${ZP}/zellen-${k}.pmtiles`; if (!fs.existsSync(datei)) { console.log("fehlt", datei); continue; }
  const pk = idx.pack[k], size = idx.cell[k]; const L = new PmLeser(datei); const seen = new Set(); let ohneAT = 0;
  for (const id of L.ids()) {
    const [, x, y] = idZuZxy(id); const ix = x - pk.ox, iy = y - pk.oy;
    const atZelle = k === "hut" && abgedeckt(size, ix, iy);
    const j = JSON.parse(zlib.gunzipSync(L.kachel(pk.z, x, y)).toString("utf8"));
    for (const el of j.elements || []) {
      const key = el.type + el.id; if (seen.has(key)) continue; seen.add(key);
      if (atZelle) { ohneAT++; continue; }
      const r = elToFeat(k, el); if (!r) continue;
      for (const x of (Array.isArray(r) ? r : [r])) {
        const f = x.f, p = f.properties;
        if (p.k === "alp" && p.bld) { bld.push(f); continue; }
        if (p.k === "alp" && f.geometry.type === "Point") { const a = alpPt.get(p.name) || []; a.push(f.geometry.coordinates); alpPt.set(p.name, a); }
        schreibe(f, k);
      }
    }
  }
  if (ohneAT) console.log(`${k}: ${ohneAT} Objekte im bisherigen Gebiet ausgelassen (App lädt sie mit Öffnungszeiten)`);
}
// Alp-Gebäude nur, wenn kein gleichnamiger Alp-Punkt in 400 m liegt (wie pushData in der App)
for (const f of bld) { const c = f.geometry.coordinates, a = alpPt.get(f.properties.name) || [];
  if (a.some(q => hav({ lng: c[0], lat: c[1] }, { lng: q[0], lat: q[1] }) < 400)) continue; schreibe(f, "hut"); }
fs.closeSync(out);
console.log(`Punkte: ${n} Objekte`, JSON.stringify(zahl));
