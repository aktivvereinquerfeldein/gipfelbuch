/* Gipfelbuch – eigener Kartenserver (Prompt 0)
   Alle Kartendaten liegen im R2-Speicher (Binding FOTOS, Ordner karte/). Fehlt etwas oder liegt ein Gebiet
   außerhalb des eigenen Bereichs (vorerst Österreich + Südtirol), gibt es den bisherigen Weg als Ersatz:
   Grundkarte von OpenFreeMap, Schriften von fonts.openmaptiles.org; bei Zellen/Hangneigung/Höhenlinien
   antwortet der Server mit 404 und die App holt die Daten wie bisher (Overpass bzw. selbst berechnet).

   Wege:
   /karte/status                      – ist der eigene Kartenserver bereit? (Version, Gebiet)
   /karte/tiles.json                  – TileJSON der Grundkarte (OpenMapTiles-Schema, wie OpenFreeMap)
   /karte/tiles/z/x/y.pbf             – Grundkarte: eigene Kachel (PMTiles in R2) oder OpenFreeMap als Ersatz
   /karte/zellen/<ebene>/<ix>_<iy>.json – Wege, Hütten, Parkplätze … je Zelle (gleiches Format wie Overpass)
   /karte/hoehenlinien/z/x/y.pbf      – vorab berechnete Höhenlinien (PMTiles)
   /karte/hang/z/x/y.png              – vorab berechnete Hangneigung
   /fonts/<schrift>/<bereich>.pbf     – Schriften (einmal geholt, dann aus R2) */

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Quelle" };
const OFM_TILEJSON = "https://tiles.openfreemap.org/planet";
const LEER_PNG = () => Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAABFUlEQVR42u3BMQEAAADCoPVP7WsIoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAeAMBPAAB2ClDBAAAAABJRU5ErkJggg=="), c => c.charCodeAt(0)); // 256×256 durchsichtig
const MAXAGE_TILE = "public, max-age=86400, stale-while-revalidate=604800";

// ---------- kleine Helfer ----------
const mem = { akt: null, aktT: 0, ofm: null, ofmT: 0, pm: new Map() };

// Zusatz-Kacheln mit eigenem Stand: karte/<name>/aktuell.json {pfad, stand} – fels (Ablauf „Gipfel“), relief (Ablauf „Relief“)
async function zusatzAktuell(env, name) {
  const k = "z_" + name;
  if (mem[k] !== undefined && Date.now() - mem[k + "T"] < 300000) return mem[k];
  let a = null;
  try { const o = await env.FOTOS.get(`karte/${name}/aktuell.json`); if (o) a = await o.json(); } catch (e) { return mem[k] ?? null; } // v2125: Aussetzer nicht merken
  mem[k] = a; mem[k + "T"] = Date.now();
  return a;
}
// v2129: Welt-Relief (Ablauf „Welt Server“, Stand 2026-11-26-2058): Liste der Teile (teile/teil wie karte/relief1m/aktuell.json) und reliefw.
// Pfad steht in karte/welt/aktuell.json unter relief, sonst der erste Weltlauf.
const WELT_RELIEF = "karte/welt/2026-11-26-2058/relief1m/";
async function weltRelief(env) {
  if (mem.wrel !== undefined && Date.now() - mem.wrelT < 300000) return mem.wrel;
  let r = null;
  try {
    const w = await zusatzAktuell(env, "welt"); const pfad = (w && w.relief) || WELT_RELIEF;
    const o = await env.FOTOS.get(pfad + "aktuell.json"); if (o) { r = await o.json(); r.reliefw = pfad + "reliefw.pmtiles"; }
  } catch (e) { return mem.wrel ?? null; }
  mem.wrel = r; mem.wrelT = Date.now(); return r;
}
async function aktuell(env) {
  if (mem.akt && Date.now() - mem.aktT < 300000) return mem.akt;
  let a = null;
  try { const o = await env.FOTOS.get("karte/aktuell.json"); if (o) a = await o.json(); } catch (e) { return mem.akt; } // v2125: Aussetzer nicht merken
  mem.akt = a; mem.aktT = Date.now();
  return a;
}

function inRing(x, y, r) { let ins = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1]; if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) ins = !ins; } return ins; }
// Gebiet: Liste von Polygonen [[ring],[loch]…], bereits um ca. 1 km nach innen verkleinert
function inGebiet(a, lon, lat) { return (a.gebiet || []).some(p => inRing(lon, lat, p[0]) && !p.slice(1).some(h => inRing(lon, lat, h))); }
function tile2lon(x, z) { return x / 2 ** z * 360 - 180; }
function tile2lat(y, z) { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return 180 / Math.PI * Math.atan(Math.sinh(n)); }
function kachelImGebiet(a, z, x, y) {
  if (z < (a.minzoomEigen ?? 8)) return false;
  const w = tile2lon(x, z), e = tile2lon(x + 1, z), n = tile2lat(y, z), s = tile2lat(y + 1, z);
  // v2008: 5×5 Punkte statt nur Ecken und Mitte – sonst fallen Ausbuchtungen (z. B. Allgäu zwischen Vorarlberg und Tirol) durch,
  // die Kachel käme aus der eigenen Grundkarte und wäre dort leer (helles Rechteck ohne Wald bei Zoom 9)
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++)
    if (!inGebiet(a, w + (e - w) * i / 4, n + (s - n) * j / 4)) return false;
  return true;
}
// Zellen-Abdeckung: je Zellgröße Zeilen iy -> [[ix_von, ix_bis], …] (nur Zellen ganz im Gebiet)
function zelleAbgedeckt(a, size, ix, iy) {
  const rows = a.zellen && a.zellen[String(size)]; const r = rows && rows[iy];
  return !!r && r.some(([v, b]) => ix >= v && ix <= b);
}

// Bereits gzip-komprimierte Daten (Markierung X-Gz) unverändert mit „Content-Encoding: gzip“ ausliefern.
// Im Netz-Zwischenspeicher liegen sie ohne diese Angabe, damit nichts doppelt komprimiert wird.
function gz(res) {
  if (res.headers.get("X-Gz") !== "1") return res;
  const h = new Headers(res.headers); h.delete("X-Gz"); h.set("Content-Encoding", "gzip");
  return new Response(res.body, { status: res.status, headers: h, encodeBody: "manual" });
}
async function edgeCache(req, ctx, key, make) {
  const cache = caches.default; const ck = new Request("https://karte.gipfelbuch/" + key);
  const hit = await cache.match(ck);
  if (hit) return gz(hit);
  const res = await make();
  if ((res.status === 200 || res.status === 204) && !res.headers.has("X-Nicht-Merken")) ctx.waitUntil(cache.put(ck, res.clone()).catch(() => {}));
  return gz(res);
}

// ---------- PMTiles v3 lesen (direkt aus R2, mit Bereichs-Abfragen) ----------
function hilbert(z, x, y) {
  let acc = 0; for (let a = 0; a < z; a++) acc += 4 ** a;
  const n = 2 ** z; let d = 0; let px = x, py = y;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (px & s) > 0 ? 1 : 0, ry = (py & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { px = n - 1 - px; py = n - 1 - py; }
      const t = px; px = py; py = t;
    }
  }
  return acc + d;
}

function readVarint(buf, st) {
  let val = 0, shift = 0, b;
  do { b = buf[st.p++]; val += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
  return val;
}
function u64(dv, o) { return dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 4294967296; }

async function gunzip(u8) {
  const ds = new DecompressionStream("gzip");
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(ds)).arrayBuffer());
}
async function r2range(env, key, offset, length) {
  const o = await env.FOTOS.get(key, { range: { offset, length } });
  if (!o) throw new Error("fehlt: " + key);
  return new Uint8Array(await o.arrayBuffer());
}
// v2134: Kopf und Inhaltsverzeichnisse der PMTiles-Dateien im Netz-Zwischenspeicher (je Cloudflare-Standort) merken. Vorher las jeder neue
// Worker beim ersten Abruf einer Kachel 2–3 Mal nacheinander aus R2 (Kopf, Verzeichnis, Kachel) – ca. 0,5–0,8 s. Dateipfade enthalten den Stand,
// ändern sich also nie unter demselben Namen.
async function r2rangeGemerkt(env, key, offset, length) {
  const ck = new Request(`https://pm.gipfelbuch/${encodeURIComponent(key)}/${offset}-${length}`);
  try { const hit = await caches.default.match(ck); if (hit) return new Uint8Array(await hit.arrayBuffer()); } catch (e) {}
  const d = await r2range(env, key, offset, length);
  try { await caches.default.put(ck, new Response(d, { headers: { "Cache-Control": "public, max-age=2592000" } })); } catch (e) {}
  return d;
}
function parseDir(u8) {
  const st = { p: 0 }; const n = readVarint(u8, st);
  const ids = new Array(n), run = new Array(n), len = new Array(n), off = new Array(n);
  let last = 0; for (let i = 0; i < n; i++) { last += readVarint(u8, st); ids[i] = last; }
  for (let i = 0; i < n; i++) run[i] = readVarint(u8, st);
  for (let i = 0; i < n; i++) len[i] = readVarint(u8, st);
  for (let i = 0; i < n; i++) { const v = readVarint(u8, st); off[i] = (v === 0 && i > 0) ? off[i - 1] + len[i - 1] : v - 1; }
  return { ids, run, len, off };
}
async function pmOpen(env, key) {
  let p = mem.pm.get(key);
  if (p) return p;
  p = (async () => {
    const h = await r2rangeGemerkt(env, key, 0, 16384);
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (String.fromCharCode(...h.slice(0, 7)) !== "PMTiles" || h[7] !== 3) throw new Error("kein PMTiles v3");
    const H = { rootOff: u64(dv, 8), rootLen: u64(dv, 16), metaOff: u64(dv, 24), metaLen: u64(dv, 32), leafOff: u64(dv, 40), leafLen: u64(dv, 48),
      dataOff: u64(dv, 56), dataLen: u64(dv, 64), internalComp: h[97], tileComp: h[98], tileType: h[99], minz: h[100], maxz: h[101] };
    let root = h.slice(H.rootOff, H.rootOff + H.rootLen);
    if (H.rootOff + H.rootLen > h.length) root = await r2rangeGemerkt(env, key, H.rootOff, H.rootLen);
    H.root = parseDir(H.internalComp === 2 ? await gunzip(root) : root);
    H.leaves = new Map();
    return H;
  })();
  mem.pm.set(key, p);
  p.catch(() => mem.pm.delete(key));
  return p;
}
function findEntry(dir, id) {
  let lo = 0, hi = dir.ids.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (dir.ids[mid] < id) lo = mid + 1; else if (dir.ids[mid] > id) hi = mid - 1; else return mid; }
  return hi >= 0 ? hi : -1;
}
async function pmTile(env, key, z, x, y) {
  const H = await pmOpen(env, key);
  if (z < H.minz || z > H.maxz) return null;
  const id = hilbert(z, x, y);
  let dir = H.root;
  for (let depth = 0; depth < 4; depth++) {
    const i = findEntry(dir, id); if (i < 0) return null;
    if (dir.run[i] > 0) {
      if (id >= dir.ids[i] + dir.run[i]) return null;
      return { data: await r2range(env, key, H.dataOff + dir.off[i], dir.len[i]), comp: H.tileComp };
    }
    const lk = dir.off[i];
    let leaf = H.leaves.get(lk);
    if (!leaf) {
      let raw = await r2rangeGemerkt(env, key, H.leafOff + dir.off[i], dir.len[i]);
      leaf = parseDir(H.internalComp === 2 ? await gunzip(raw) : raw);
      if (H.leaves.size > 64) H.leaves.delete(H.leaves.keys().next().value);
      H.leaves.set(lk, leaf);
    }
    dir = leaf;
  }
  return null;
}

// ---------- OpenFreeMap als Ersatz ----------
async function ofmTemplate() {
  if (mem.ofm && Date.now() - mem.ofmT < 6 * 3600e3) return mem.ofm;
  const r = await fetch(OFM_TILEJSON, { cf: { cacheTtl: 3600 } });
  const j = await r.json(); mem.ofm = j.tiles[0]; mem.ofmT = Date.now();
  return mem.ofm;
}
async function ofmTile(z, x, y) {
  let t, r;
  try { t = await ofmTemplate(); } catch (e) { return new Response("Kartenkachel nicht verfügbar", { status: 502, headers: CORS }); }
  try { r = await fetch(t.replace("{z}", z).replace("{x}", x).replace("{y}", y), { cf: { cacheTtl: 86400, cacheEverything: true } }); } catch (e) { return new Response("Kartenkachel nicht verfügbar", { status: 502, headers: CORS }); }
  const h = new Headers(CORS); h.set("Content-Type", "application/x-protobuf"); h.set("Cache-Control", MAXAGE_TILE); h.set("X-Quelle", "openfreemap");
  if (r.status === 204 || r.status === 404) return new Response(null, { status: 204, headers: h });
  if (!r.ok) return new Response("Kartenkachel nicht verfügbar", { status: 502, headers: CORS });
  return new Response(r.body, { headers: h });
}

function tileResponse(t, quelle) {
  const h = new Headers(CORS); h.set("Content-Type", "application/x-protobuf"); h.set("Cache-Control", MAXAGE_TILE); h.set("X-Quelle", quelle);
  if (t.comp === 2) h.set("X-Gz", "1");
  return new Response(t.data, { headers: h });
}

// ---------- Wege ----------
export async function karte(req, env, ctx, p) {
  const url = new URL(req.url);
  if (!env.FOTOS) return new Response("Speicher fehlt", { status: 503, headers: CORS });

  if (p === "/karte/status") {
    const a = await aktuell(env);
    return new Response(JSON.stringify(a ? { ok: true, version: a.version, erzeugt: a.erzeugt, gebiete: a.gebiete, zellenVersion: a.zellenVersion || 1, hang: !!a.hang, hoehenlinien: !!a.hoehenlinien, wege: !!a.wege, gb: a.gb && a.gb.version === a.version ? a.gb.stand : null } : { ok: false }),
      { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
  }

  if (p === "/karte/tiles.json") {
    const a = await aktuell(env);
    const base = url.origin + "/karte/tiles/{z}/{x}/{y}.pbf?v=" + encodeURIComponent(a?.version || "ofm") + "&g=2"; // g=2: genauere Gebietsprüfung (v2008) // Version in der Adresse: nach jeder Aktualisierung neue Kacheln am Gerät
    return new Response(JSON.stringify({
      tilejson: "3.0.0", name: "Gipfelbuch", version: a?.version || "ofm", scheme: "xyz", tiles: [base], minzoom: 0, maxzoom: 14,
      bounds: [-180, -85.0511, 180, 85.0511], vector_layers: a?.vector_layers || [],
      attribution: '<a href="https://openmaptiles.org/" target="_blank">© OpenMapTiles</a> Daten © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
    }), { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
  }

  let m = p.match(/^\/karte\/tiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.pbf$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3];
    if (z > 14 || x >= 2 ** z || y >= 2 ** z) return new Response("ungültig", { status: 400, headers: CORS });
    const a = await aktuell(env);
    const own = a && a.basis && kachelImGebiet(a, z, x, y);
    return edgeCache(req, ctx, `tiles/${own ? a.version + "g2" : "ofm"}/${z}/${x}/${y}`, async () => {
      if (own) {
        try {
          const t = await pmTile(env, a.basis + "grundkarte.pmtiles", z, x, y);
          if (t) return tileResponse(t, "eigen");
          return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE, "X-Quelle": "eigen-leer" } });
        } catch (e) { // v2125: Ersatz von OpenFreeMap nicht einen Tag lang unter der eigenen Adresse merken
          const r = await ofmTile(z, x, y); const h = new Headers(r.headers); h.set("Cache-Control", "no-store"); h.set("X-Nicht-Merken", "1");
          return new Response(r.body, { status: r.status, headers: h });
        }
      }
      return ofmTile(z, x, y);
    });
  }

  // v2136: Ebene „r“ (Kartenstücke im Paket) in die Ebenenliste, wenn die Region welt sie hat – sonst meldet die Karte „Source layer r does not exist“
  const weltEbenen = w => { const vl = (w && w.vector_layers) || []; const pk = w && w.regionen && w.regionen.some(g => g.punkte);
    return pk && !vl.some(l => l.id === "r") ? [...vl, { id: "r", minzoom: 8, maxzoom: 14, fields: { k: "String", name: "String" } }] : vl; };
  // Welt in Regionen (Phase 1, v2128): EIN Kartenpaket je Region (Grundkarte + Wege + eingebackene Ebenen lcf/wcf/wnc in einer Kachel).
  // Stand in karte/welt/aktuell.json {stand, regionen:[{name, paket, gebiet, minzoomEigen}], vector_layers}. Bestehende Wege bleiben unverändert.
  if (p === "/karte/welt/status" || p === "/karte/welt/tiles.json") {
    const w = await zusatzAktuell(env, "welt");
    if (p === "/karte/welt/status") return new Response(JSON.stringify(w && w.regionen ? { ok: true, stand: w.stand, regionen: w.regionen.map(r => r.name), punkte: !!(w.regionen.find(r => r.name === "welt") || {}).punkte } : { ok: false }),
      { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
    const base = url.origin + "/karte/welt/tiles/{z}/{x}/{y}.pbf?w=" + encodeURIComponent(w?.stand || "ofm");
    return new Response(JSON.stringify({
      tilejson: "3.0.0", name: "qfe-active Welt", version: w?.stand || "ofm", scheme: "xyz", tiles: [base], minzoom: 0, maxzoom: 14,
      bounds: [-180, -85.0511, 180, 85.0511], vector_layers: weltEbenen(w),
      attribution: '<a href="https://openmaptiles.org/" target="_blank">© OpenMapTiles</a> Daten © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
    }), { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
  }
  m = p.match(/^\/karte\/welt\/tiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.pbf$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3];
    if (z > 14 || x >= 2 ** z || y >= 2 ** z) return new Response("ungültig", { status: 400, headers: CORS });
    const w = await zusatzAktuell(env, "welt");
    // Region: Kachel ganz im eigenen Gebiet (wie bisher) oder Grenz-/Randkachel innerhalb der Paket-Hülle (Ersatzkarte + Wege, im Paket fertig zusammengesetzt)
    let r = null, innen = false;
    for (const g of (w && w.regionen) || []) {
      if (!g.paket) continue;
      if (kachelImGebiet(g, z, x, y)) { r = g; innen = true; break; }
      const h = g.huelle; if (!r && h && z >= 8 && tile2lon(x + 1, z) > h[0] && tile2lon(x, z) < h[2] && tile2lat(y, z) > h[1] && tile2lat(y + 1, z) < h[3]) r = g;
    }
    return edgeCache(req, ctx, r ? `welt/${w.stand}/${r.name}/${z}/${x}/${y}` : `tiles/ofm/${z}/${x}/${y}`, async () => {
      if (r) {
        try {
          const t = await pmTile(env, r.paket, z, x, y);
          if (t) return tileResponse(t, "eigen");
          if (!innen) return ofmTile(z, x, y); // Randkachel ohne Wege: Ersatzkarte wie bisher
          return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE, "X-Quelle": "eigen-leer" } });
        } catch (e) {
          const o = await ofmTile(z, x, y); const h = new Headers(o.headers); h.set("Cache-Control", "no-store"); h.set("X-Nicht-Merken", "1");
          return new Response(o.body, { status: o.status, headers: h });
        }
      }
      return ofmTile(z, x, y);
    });
  }

  // Vorab berechnete Tourenvorschläge (v2066, Ablauf „Vorschläge berechnen“): je Kartenstück 0,1° eine Datei, Stand in karte/touren/aktuell.json
  // v2179: genauso die fertig gerechneten Laufrunden (/karte/runden/…, Ablauf „Laufrunden berechnen“)
  m = p.match(/^\/karte\/(touren|runden)\/(-?\d{1,5})_(-?\d{1,5}(?:-l)?)\.json$/);   // …-l.json = die Linien dazu
  if (m) {
    const z = await zusatzAktuell(env, m[1]);
    if (!z || !z.pfad) return new Response("keine Vorschläge berechnet", { status: 404, headers: CORS });
    return edgeCache(req, ctx, `${m[1]}/${z.stand}/${m[2]}_${m[3]}`, async () => {
      const o = await env.FOTOS.get(`${z.pfad}${m[2]}_${m[3]}.json.gz`);
      if (!o) return new Response("Kartenstück nicht berechnet", { status: 404, headers: CORS });
      const h = new Headers(CORS); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "public, max-age=3600"); h.set("X-Stand", z.stand); h.set("X-Gz", "1");
      return new Response(o.body, { headers: h });
    });
  }

  // Foto-Infos (Commons, Panoramax) als Kartenstücke, geschrieben von karte/fotos_r2.py: k = alle je 0,05°, z = zugeordnete je 0,1°, i = nach Kennung.
  // Solange nicht umgeschaltet ist (aktiv), nimmt die App die Datenbank.
  if (p === "/karte/fotos/status") {
    const f = await zusatzAktuell(env, "fotos");
    return new Response(JSON.stringify(f && f.aktiv ? { aktiv: true, stand: f.stand } : { aktiv: false }),
      { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
  }
  m = p.match(/^\/karte\/fotos\/(k|z|i)\/(-?\d{1,5}(?:_-?\d{1,5})?)\.json$/);
  if (m) {
    const f = await zusatzAktuell(env, "fotos");
    if (!f || !f.aktiv || !f.pfad) return new Response("Fotos noch nicht umgezogen", { status: 404, headers: CORS });
    return edgeCache(req, ctx, `fotos/${f.stand}/${m[1]}/${m[2]}`, async () => {
      const h = new Headers(CORS); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "public, max-age=3600");
      const o = await env.FOTOS.get(`${f.pfad}${m[1]}/${m[2]}.json.gz`);
      if (!o) return new Response("[]", { headers: h }); // dort gibt es keine Fotos
      h.set("X-Gz", "1");
      return new Response(o.body, { headers: h });
    });
  }

  // v2130: Welt – Wege-Kacheln Zoom 10 (schmale Straßen, lange Forststraßen, Lifte ab 10,4/10,5). Nur, wenn das Weltpaket sie erst ab Zoom 11
  // enthält (Region welt: wegeAb > 10), sonst leer – dann stecken sie schon in der Paket-Kachel.
  m = p.match(/^\/karte\/welt\/wege\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.pbf$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3];
    const w = await zusatzAktuell(env, "welt"); const r = w && w.regionen ? w.regionen.find(g => g.name === "welt") : null;
    if (!r || !r.wege || !(r.wegeAb > 10) || z < 10 || z >= r.wegeAb || x >= 2 ** z || y >= 2 ** z) return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": "public, max-age=300" } });
    return edgeCache(req, ctx, `weltwege/${w.stand}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, r.wege, z, x, y);
        if (t) return tileResponse(t, "welt");
        return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE } });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // v2129: Welt (Testmodus ?welt=1) – Kartenstücke der ganzen Welt. Im bisherigen Gebiet (Österreich + Südtirol) genau wie /karte/zellen
  // (mit Hütten-Öffnungszeiten), sonst aus den Paketdateien der Region „welt“ (karte/welt/<Stand>/welt/zellen-<ebene>.pmtiles, je Zelle
  // eine Kachel: z = pack.z, x = ix + pack.ox, y = iy + pack.oy, Inhalt wie bisher gzip-JSON im Overpass-Format).
  m = p.match(/^\/karte\/welt\/zellen\/([a-z0-9]{2,8})\/(-?\d{1,5})_(-?\d{1,5})\.json$/);
  if (m) {
    const [, k, ix, iy] = m; const a = await aktuell(env);
    if (a && a.cell && a.cell[k] && zelleAbgedeckt(a, a.cell[k], +ix, +iy)) p = `/karte/zellen/${k}/${ix}_${iy}.json`;
    else {
      const w = await zusatzAktuell(env, "welt"); const r = w && w.regionen ? w.regionen.find(g => g.name === "welt" && g.zellen && g.pack) : null;
      const h = new Headers(CORS); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "public, max-age=86400");
      if (!r) return new Response("Welt fehlt", { status: 404, headers: CORS });
      const pk = r.pack[k];
      if (!pk) { h.set("X-Quelle", "welt-leer"); return new Response('{"version":0.6,"elements":[]}', { headers: h }); }
      return edgeCache(req, ctx, `weltzellen/${w.stand}/${k}/${ix}_${iy}`, async () => {
        h.set("X-Quelle", "welt");
        try {
          const t = await pmTile(env, `${r.zellen}zellen-${k}.pmtiles`, pk.z, +ix + pk.ox, +iy + pk.oy);
          if (!t) return new Response('{"version":0.6,"elements":[]}', { headers: h });
          h.set("X-Gz", "1"); return new Response(t.data, { headers: h });
        } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
      });
    }
  }

  m = p.match(/^\/karte\/zellen\/([a-z0-9]{2,8})\/(-?\d{1,5})_(-?\d{1,5})\.json$/);
  if (m) {
    const [, k, ix, iy] = m; const a = await aktuell(env);
    if (!a || !a.basis || !a.cell || !a.cell[k]) return new Response("nicht im eigenen Gebiet", { status: 404, headers: CORS });
    if (!zelleAbgedeckt(a, a.cell[k], +ix, +iy)) return new Response("nicht im eigenen Gebiet", { status: 404, headers: CORS });
    // Hütten mit Öffnungszeiten (gb_huetten): eigener Ordner, nur wenn er zur laufenden Kartenversion gehört
    const gb = a.gb && a.gb.version === a.version && Array.isArray(a.gb.ebenen) && a.gb.ebenen.includes(k) ? a.gb : null;
    return edgeCache(req, ctx, `zellen/${a.version}/${gb ? "gb" + gb.stand + "/" : ""}${k}/${ix}_${iy}`, async () => {
      const h = new Headers(CORS); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "public, max-age=86400"); h.set("X-Quelle", "eigen");
      let o = gb ? await env.FOTOS.get(`${gb.pfad}${k}/${ix}_${iy}.json.gz`) : null;
      if (o) h.set("X-Gb", gb.stand); else o = await env.FOTOS.get(`${a.basis}zellen/${k}/${ix}_${iy}.json.gz`);
      if (!o) return new Response('{"version":0.6,"elements":[]}', { headers: h }); // im Gebiet, aber leer
      h.set("X-Gz", "1");
      return new Response(o.body, { headers: h });
    });
  }

  // Abdeckung der Wege-Zellen (für die App: wo die Wege-Vektorkacheln vollständig sind)
  if (p === "/karte/abdeckung.json") {
    const a = await aktuell(env);
    return new Response(JSON.stringify(a ? { version: a.version, cell: a.cell || {}, zellen: a.zellen || {} } : {}),
      { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
  }

  // Wege als Vektorkacheln (wie bergfex/komoot): Wanderwege, T1–T6, MTB, schmale Straßen, Klettersteige
  m = p.match(/^\/karte\/wege\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.pbf$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const a = await aktuell(env);
    if (!a || !a.wege) return new Response("fehlt", { status: 404, headers: CORS });
    if (z > 14 || x >= 2 ** z || y >= 2 ** z) return new Response("ungültig", { status: 400, headers: CORS });
    return edgeCache(req, ctx, `wege/${a.wege}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, a.wege, z, x, y);
        if (t) return tileResponse(t, "eigen");
        return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE } });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // Felswände und Grate als Vektorkacheln (wie bergfex), Zoom 12–14
  m = p.match(/^\/karte\/fels\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.pbf$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const f = await zusatzAktuell(env, "fels");
    if (!f || !f.pfad) return new Response("fehlt", { status: 404, headers: CORS });
    if (z > 14 || x >= 2 ** z || y >= 2 ** z) return new Response("ungültig", { status: 400, headers: CORS });
    return edgeCache(req, ctx, `fels/${f.stand}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, f.pfad, z, x, y);
        if (t) return tileResponse(t, "eigen");
        return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE } });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // Landbedeckung für weiten Zoom (v1999, ESA WorldCover), Zoom 4–8
  // v2009: dazu „landwelt“ (ganze Welt, Zoom 0–6), liegt in der App unter Europa
  m = p.match(/^\/karte\/(land|landwelt)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.webp$/);
  if (m) {
    const nm = m[1], z = +m[2], x = +m[3], y = +m[4]; const f = await zusatzAktuell(env, nm);
    if (!f || !f.pfad || z > 8 || x >= 2 ** z || y >= 2 ** z) return new Response(null, { status: 204, headers: CORS });
    return edgeCache(req, ctx, `${nm}/${f.stand}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, f.pfad, z, x, y);
        const h = new Headers(CORS); h.set("Cache-Control", MAXAGE_TILE);
        if (!t) return new Response(null, { status: 204, headers: h });
        h.set("Content-Type", "image/webp"); return new Response(t.data, { headers: h });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // Reliefbilder für weiten Zoom (v2008, Ablauf „Relief weit“): Welt 0–4, Europa 5–8, Alpenraum 9–11
  m = p.match(/^\/karte\/reliefw\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.webp$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const f = await zusatzAktuell(env, "reliefw");
    if (!f || !f.pfad || z > 12 || x >= 2 ** z || y >= 2 ** z) return new Response(null, { status: 204, headers: CORS });
    // v2040: feinere Reliefbilder (Schweiz, Bayern, Südtirol aus Laserscan-Höhen) in f.fein haben Vorrang
    return edgeCache(req, ctx, `reliefw/${f.stand}${f.fein ? "-" + f.feinStand : ""}/${z}/${x}/${y}`, async () => {
      try {
        let t = null;
        if (f.fein && z >= 9) { try { t = await pmTile(env, f.fein, z, x, y); } catch (e) { t = null; } }
        if (!t) t = await pmTile(env, f.pfad, z, x, y);
        const h = new Headers(CORS); h.set("Cache-Control", MAXAGE_TILE);
        if (!t) return new Response(null, { status: 204, headers: h });
        h.set("Content-Type", "image/webp"); h.set("X-Quelle", "eigen");
        return new Response(t.data, { headers: h });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // v2129: Welt (Testmodus ?welt=1) – Relief. Feines Relief: bisheriges (BEV, swisstopo …) hat Vorrang, sonst das Welt-Relief aus den offenen
  // Laserscan-Modellen der Länder (Mapterhorn, Ablauf „Welt Server“). Relief weit: bisheriges zuerst, sonst Welt (Zoom 0–12).
  m = p.match(/^\/karte\/welt\/(relief1m|reliefw)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.webp$/);
  if (m) {
    const art = m[1], z = +m[2], x = +m[3], y = +m[4];
    if (x >= 2 ** z || y >= 2 ** z || (art === "relief1m" && (z < 12 || z > 16)) || (art === "reliefw" && z > 12)) return new Response(null, { status: 204, headers: CORS });
    // v2138: ?probe=<Stand> zeigt das feine Relief einer Probe (karte/welt/<Stand>-probe/relief1m/) – nur zum Ansehen, sonst unverändert
    const pr = art === "relief1m" ? (url.searchParams.get("probe") || "") : "";
    let wr = await weltRelief(env);
    if (/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(pr)) { try { const o = await env.FOTOS.get(`karte/welt/${pr}-probe/relief1m/aktuell.json`); if (o) wr = await o.json(); } catch (e) {} }
    const f = await zusatzAktuell(env, art);
    const k = 2 ** Math.max(0, z - 12), blk = `${Math.floor(x / k)}_${Math.floor(y / k)}`;
    return edgeCache(req, ctx, `welt${art}/${f?.stand || "-"}${f?.feinStand || ""}/${wr?.stand || "-"}${pr ? "p" : ""}/${z}/${x}/${y}`, async () => {
      const h = new Headers(CORS); h.set("Cache-Control", MAXAGE_TILE);
      try {
        let t = null, q = "eigen";
        if (art === "relief1m") {
          let pf = f && f.teile && f.teil ? (f.teil[blk] !== undefined ? f.teile[f.teil[blk]] : null) : null;
          if (!pf && wr && wr.teil && wr.teil[blk] !== undefined) { pf = wr.teile[wr.teil[blk]]; q = "welt"; }
          if (pf) t = await pmTile(env, pf, z, x, y);
        } else {
          if (f && f.fein && z >= 9) { try { t = await pmTile(env, f.fein, z, x, y); } catch (e) { t = null; } }
          if (!t && f && f.pfad) t = await pmTile(env, f.pfad, z, x, y);
          if (!t && wr && wr.reliefw) { t = await pmTile(env, wr.reliefw, z, x, y); q = "welt"; }
        }
        if (!t) return new Response(null, { status: 204, headers: h });
        h.set("Content-Type", "image/webp"); h.set("X-Quelle", q);
        return new Response(t.data, { headers: h });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // 18.12.2026: vorberechneter Kartenhintergrund (Rechenlauf am Mac, karte/hintergrund/), 512 px WebP, Zoom 5–16.
  // karte/hg/aktuell.json {stand, teile:{"grob": pfad (Zoom 5–7), "X_Y": pfad (Zoom-8-Kachel, Zoom 8–16)}}; fehlt ein Stück: 204 (App nimmt dann die Live-Karte)
  m = p.match(/^\/karte\/hg\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.webp$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const f = await zusatzAktuell(env, "hg");
    const leer = () => new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": "public, max-age=3600" } });
    if (!f || !f.teile || z > 16 || x >= 2 ** z || y >= 2 ** z) return leer();
    const pfad = z < 8 ? f.teile.grob : f.teile[`${x >> (z - 8)}_${y >> (z - 8)}`];
    if (!pfad) return leer();
    return edgeCache(req, ctx, `hg/${f.stand}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, pfad, z, x, y);
        const h = new Headers(CORS); h.set("Cache-Control", MAXAGE_TILE);
        if (!t) return new Response(null, { status: 204, headers: h });
        h.set("Content-Type", "image/webp"); h.set("X-Quelle", "eigen");
        return new Response(t.data, { headers: h });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // Reliefbilder aus dem 1-m-Modell des BEV (v1997), 512 px, Zoom 12–16 (16 seit v2034); Blöcke (Zoom 12) in karte/relief1m/aktuell.json
  m = p.match(/^\/karte\/relief1m\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.webp$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const f = await zusatzAktuell(env, "relief1m");
    if (!f || !(f.pfad || f.teile) || z < 12 || z > 16 || x >= 2 ** z || y >= 2 ** z) return new Response(null, { status: 204, headers: CORS });
    // v2035: ganz Österreich in mehreren Teil-Dateien (je Zoom-12-Block steht in f.teil, welche Datei ihn hat)
    let pfad = f.pfad;
    if (f.teile) { const k = 2 ** (z - 12), i = f.teil && f.teil[`${Math.floor(x / k)}_${Math.floor(y / k)}`]; pfad = i === undefined ? null : f.teile[i]; }
    if (!pfad) return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE } });
    return edgeCache(req, ctx, `relief1m/${f.stand}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, pfad, z, x, y);
        const h = new Headers(CORS); h.set("Cache-Control", MAXAGE_TILE);
        if (!t) return new Response(null, { status: 204, headers: h });
        h.set("Content-Type", "image/webp"); h.set("X-Quelle", "eigen");
        return new Response(t.data, { headers: h });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  // Fertige Reliefbilder wie bergfex (WebP mit Durchsichtigkeit), Zoom 12–15
  m = p.match(/^\/karte\/relief\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.webp$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const f = await zusatzAktuell(env, "relief");
    // im Gebiet der 1-m-Bilder nichts liefern (sonst doppelte Schatten)
    // v2030: ?roh=1 liefert die gröberen Bilder auch dort – nur für den Ablauf „Relief 1m“ (Übergang an der Landesgrenze)
    if (z >= 12 && url.searchParams.get("roh") !== "1") { const f1 = await zusatzAktuell(env, "relief1m"); if (f1 && f1.bloecke) {
      if (!f1._set) f1._set = new Set(f1.bloecke); const k = 2 ** (z - 12);
      if (f1._set.has(`${Math.floor(x / k)}_${Math.floor(y / k)}`)) return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": "public, max-age=86400" } }); } }
    if (!f || !f.pfad) return new Response(null, { status: 204, headers: CORS });
    if (z > 15 || x >= 2 ** z || y >= 2 ** z) return new Response("ungültig", { status: 400, headers: CORS });
    return edgeCache(req, ctx, `relief/${f.stand}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, f.pfad, z, x, y);
        const h = new Headers(CORS); h.set("Cache-Control", MAXAGE_TILE);
        if (!t) return new Response(null, { status: 204, headers: h });
        h.set("Content-Type", "image/webp"); h.set("X-Quelle", "eigen");
        return new Response(t.data, { headers: h });
      } catch (e) { return new Response("Fehler", { status: 503, headers: CORS }); }
    });
  }

  m = p.match(/^\/karte\/hoehenlinien\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.pbf$/);
  if (m) {
    const z = +m[1], x = +m[2], y = +m[3]; const a = await aktuell(env);
    if (!a || !a.hoehenlinien || !kachelImGebiet({ ...a, minzoomEigen: 0 }, z, x, y)) return new Response("nicht im eigenen Gebiet", { status: 404, headers: CORS });
    if (z > (a.hlMaxzoom ?? 14)) return new Response("rechnet die App selbst", { status: 404, headers: CORS }); // feinere Höhenlinien aus dem Höhenmodell am Gerät
    return edgeCache(req, ctx, `hl/${a.hoehenlinien}/${z}/${x}/${y}`, async () => {
      try {
        const t = await pmTile(env, a.hoehenlinien, z, x, y);
        if (t) return tileResponse(t, "eigen");
        return new Response(null, { status: 204, headers: { ...CORS, "Cache-Control": MAXAGE_TILE } });
      } catch (e) { return new Response("Fehler", { status: 404, headers: CORS }); }
    });
  }

  m = p.match(/^\/karte\/hang\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/);
  if (m) {
    const a = await aktuell(env);
    if (!a || !a.hang) return new Response("fehlt", { status: 404, headers: CORS });
    return edgeCache(req, ctx, `hang/${a.hang}/${m[1]}/${m[2]}/${m[3]}`, async () => {
      const o = await env.FOTOS.get(`${a.hang}${m[1]}/${m[2]}/${m[3]}.png`);
      if (!o) { // nichts Steiles in dieser Kachel: im eigenen Gebiet leere Kachel, sonst rechnet die App selbst
        if (kachelImGebiet({ ...a, minzoomEigen: 0 }, +m[1], +m[2], +m[3])) return new Response(LEER_PNG(), { headers: { ...CORS, "Content-Type": "image/png", "Cache-Control": "public, max-age=2592000" } });
        return new Response("fehlt", { status: 404, headers: CORS });
      }
      return new Response(o.body, { headers: { ...CORS, "Content-Type": "image/png", "Cache-Control": "public, max-age=2592000" } });
    });
  }

  return new Response("unbekannt", { status: 404, headers: CORS });
}

// Schriften: einmal bei fonts.openmaptiles.org holen, dann aus R2 (und Netz-Zwischenspeicher)
export async function schrift(req, env, ctx, p) {
  const m = p.match(/^\/fonts\/([^/]{1,80})\/(\d{1,5}-\d{1,5})\.pbf$/);
  if (!m) return new Response("ungültig", { status: 400, headers: CORS });
  let stack; try { stack = decodeURIComponent(m[1]); } catch (e) { return new Response("ungültig", { status: 400, headers: CORS }); }
  if (!/^[A-Za-z0-9 ,]+$/.test(stack)) return new Response("ungültig", { status: 400, headers: CORS });
  return edgeCache(req, ctx, `fonts/${stack}/${m[2]}`, async () => {
    const key = `fonts/${stack}/${m[2]}.pbf`;
    const H = { ...CORS, "Content-Type": "application/x-protobuf", "Cache-Control": "public, max-age=31536000, immutable" };
    if (env.FOTOS) { const o = await env.FOTOS.get(key); if (o) return new Response(o.body, { headers: { ...H, "X-Quelle": "eigen" } }); }
    let r; try { r = await fetch(`https://fonts.openmaptiles.org/${encodeURIComponent(stack)}/${m[2]}.pbf`); } catch (e) { return new Response("Schrift nicht verfügbar", { status: 502, headers: CORS }); }
    if (!r.ok) return new Response("Schrift fehlt", { status: 404, headers: CORS });
    const buf = await r.arrayBuffer();
    if (env.FOTOS) ctx.waitUntil(env.FOTOS.put(key, buf, { httpMetadata: { contentType: "application/x-protobuf" } }).catch(() => {}));
    return new Response(buf, { headers: { ...H, "X-Quelle": "openmaptiles" } });
  });
}
