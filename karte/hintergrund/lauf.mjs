// Vorberechneter Kartenhintergrund am Mac (Anweisung Marcel 18.12.2026: alle Zoomstufen, zuerst Alpenraum).
// node lauf.mjs <stand> [w,s,e,n] [zmin] [zmax] [durchlaeufe]
// Arbeitsordner ~/qfe-hintergrund/<stand>/ – darf jederzeit abgebrochen und mit demselben Befehl neu gestartet werden:
// fertige Blöcke stehen je Stück in fertig.txt, fertig hochgeladene Stücke haben die Datei "hochgeladen".
// Stücke: "grob" (Zoom 5–7) und je eine Zoom-8-Kachel (Zoom 8–16). Jedes fertige Stück wird zu <stueck>.pmtiles gepackt,
// als Release-Datei (hg-roh) hochgeladen; der Ablauf „Hintergrund hochladen“ legt es in R2 ab (karte/hg/<stand>/) und löscht
// die Release-Datei. Erst dann wird die Datei am Mac gelöscht.
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import { fileURLToPath } from "node:url"; import { spawn, execFileSync } from "node:child_process";
const HIER = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HIER, "../..");
const a = process.argv.slice(2);
const STAND = a[0]; if (!/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(STAND || "")) { console.error("Stand fehlt (JJJJ-MM-TT-HHMM)"); process.exit(1); }
const [W, S, E, N] = (a[1] || "5,43.5,16.5,48.5").split(",").map(Number);
const ZMIN = +(a[2] || 5), ZMAX = +(a[3] || 16);
const DIR = path.join(os.homedir(), "qfe-hintergrund", STAND); fs.mkdirSync(DIR, { recursive: true });
// 20.12.2026: Anzahl gleichzeitiger Durchläufe kann in <DIR>/durchlaeufe stehen (überschreibt die Angabe im Befehl) – 8 GB Arbeitsspeicher reichen nicht für 6
const BL = fs.existsSync(path.join(DIR, "block")) ? +fs.readFileSync(path.join(DIR, "block"), "utf8").trim() : 8; // Blockgröße ab Zoom 11 (8 oder 4); fertige 8er-Blöcke zählen auch für 4er
const P = fs.existsSync(path.join(DIR, "durchlaeufe")) ? +fs.readFileSync(path.join(DIR, "durchlaeufe"), "utf8").trim() : +(a[4] || 6);
const LOG = path.join(DIR, "lauf.log");
const log = (...t) => { const s = new Date().toISOString().slice(0, 19) + " " + t.join(" "); console.log(s); fs.appendFileSync(LOG, s + "\n"); };
// App-Stand einfrieren: alle Stücke mit derselben index.html
const HTMLF = path.join(DIR, "index.html");
if (!fs.existsSync(HTMLF)) fs.copyFileSync(path.join(REPO, "index.html"), HTMLF);
const ver = (fs.readFileSync(HTMLF, "utf8").match(/id="ver"[^>]*>([^<]*)</) || [])[1];
fs.writeFileSync(path.join(DIR, "auftrag.json"), JSON.stringify({ stand: STAND, gebiet: [W, S, E, N], zmin: ZMIN, zmax: ZMAX, version: ver }));
const tx = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const ty = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
const im = (z, x0, y0, b) => x0 + b - 1 >= tx(W, z) && x0 <= tx(E, z) && y0 + b - 1 >= ty(N, z) && y0 <= ty(S, z);
// Stücke und Blöcke
const stuecke = [];
{ const bl = [];
  for (let z = ZMIN; z <= Math.min(7, ZMAX); z++) { const b = Math.min(4, 2 ** z);
    for (let x = tx(W, z) - tx(W, z) % b; x <= tx(E, z); x += b) for (let y = ty(N, z) - ty(N, z) % b; y <= ty(S, z); y += b) bl.push([z, x, y, b]); }
  if (bl.length) stuecke.push({ name: "grob", bloecke: bl, mitte: [10.5, 47] }); }
if (ZMAX >= 8) for (let X = tx(W, 8); X <= tx(E, 8); X++) for (let Y = ty(N, 8); Y <= ty(S, 8); Y++) {
  const bl = [];
  for (let z = Math.max(8, ZMIN); z <= ZMAX; z++) { const k = 2 ** (z - 8), b = Math.min(BL, k);
    for (let x = X * k; x < (X + 1) * k; x += b) for (let y = Y * k; y < (Y + 1) * k; y += b) if (im(z, x, y, b)) bl.push([z, x, y, b]); }
  if (bl.length) stuecke.push({ name: `${X}_${Y}`, bloecke: bl, mitte: [(X + 0.5) / 256 * 360 - 180, 0] , X, Y });
}
// Reihenfolge: von der Mitte der Alpen (Arlberg) nach außen
const d = s => s.name === "grob" ? -1 : Math.hypot(s.X - 135.5, s.Y - 89.5);
stuecke.sort((p, q) => d(p) - d(q));
const kachelnGesamt = stuecke.reduce((s, t) => s + t.bloecke.reduce((u, b) => u + b[3] * b[3], 0), 0);
log(`Start ${STAND} (App ${ver}), Gebiet ${W},${S},${E},${N}, Zoom ${ZMIN}-${ZMAX}, ${stuecke.length} Stücke, ${kachelnGesamt} Kacheln, ${P} Durchläufe`);
// Mac wach halten, solange der Lauf läuft
spawn("caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
const istFertig = (erl, b) => erl.has(b.join("_")) || (b[3] < 8 && erl.has([b[0], b[1] - b[1] % 8, b[2] - b[2] % 8, 8].join("_")));
const frei = () => { const o = execFileSync("df", ["-k", os.homedir()]).toString().trim().split("\n").pop().split(/\s+/); return +o[3] / 1048576; };
const sh = (cmd, args, opt = {}) => execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opt });
const warte = ms => new Promise(r => setTimeout(r, ms));
const status = (extra) => fs.writeFileSync(path.join(DIR, "status.json"), JSON.stringify({ zeit: new Date().toISOString(), ...extra }, null, 1));
function kinderLaufen(st, sdir, runde) {
  const fertig = path.join(sdir, "fertig.txt"), kach = path.join(sdir, "kacheln"), png = path.join(sdir, "png");
  fs.mkdirSync(kach, { recursive: true }); fs.mkdirSync(png, { recursive: true });
  const erl = new Set(fs.existsSync(fertig) ? fs.readFileSync(fertig, "utf8").split("\n").filter(Boolean) : []);
  const offen = st.bloecke.filter(b => !istFertig(erl, b));
  if (!offen.length) return Promise.resolve(0);
  if (runde > 1) log(`Stück ${st.name} Runde ${runde}: ${offen.length} Blöcke, die vorher nicht fertig wurden`);
  // zusammenhängende Teile je Durchlauf (gemeinsamer Zwischenspeicher im Browser)
  const teile = Array.from({ length: P }, () => []); const g = Math.ceil(offen.length / P);
  offen.forEach((b, i) => teile[Math.floor(i / g)].push(b));
  return Promise.all(teile.filter(t => t.length).map((t, i) => new Promise(res => {
    const lf = path.join(sdir, `liste${i}.json`); fs.writeFileSync(lf, JSON.stringify(t));
    const k = spawn("node", [path.join(HIER, "kind.mjs"), HTMLF, lf, path.join(sdir, `fertig.txt`), kach, png], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HG_WARTE: String(i * 12) } });
    let aus = ""; k.stdout.on("data", d => aus += d); k.stderr.on("data", d => aus += d);
    k.on("exit", c => { if (c !== 0) log(`Stück ${st.name} Durchlauf ${i} beendet mit ${c}: ${aus.slice(-400).replace(/\n/g, " ")}`); else log(`Stück ${st.name}: ${aus.trim().split("\n").pop()}`); res(c); });
  }))).then(() => offen.length);
}
function packen(sdir, ziel) { sh("python3", [path.join(HIER, "packen.py"), path.join(sdir, "kacheln"), ziel]); }
function releaseDa() { try { sh("gh", ["release", "view", "hg-roh"]); } catch (e) { sh("gh", ["release", "create", "hg-roh", "--prerelease", "--title", "Kartenhintergrund Zwischenablage", "--notes", "Nur Zwischenablage für den Ablauf Hintergrund hochladen. Dateien werden nach dem Hochladen nach R2 gelöscht."]); } }
const assetDa = (name) => { try { return JSON.parse(sh("gh", ["release", "view", "hg-roh", "--json", "assets"])).assets.some(x => x.name === name); } catch (e) { return true; } };
const hochladen = []; // laufende Hochladungen (Promises)
async function hochladenStueck(st, sdir, datei) {
  for (let v = 1; v <= 5; v++) {
    try {
      releaseDa();
      sh("gh", ["release", "upload", "hg-roh", datei, "--clobber"], { timeout: 3600000 });
      sh("gh", ["workflow", "run", "hintergrund-hochladen.yml", "-f", `stand=${STAND}`, "-f", `teil=${st.name}`]);
      for (let i = 0; i < 90 && assetDa(path.basename(datei)); i++) await warte(60000);
      if (!assetDa(path.basename(datei))) { fs.rmSync(datei); fs.writeFileSync(path.join(sdir, "hochgeladen"), new Date().toISOString()); log(`Stück ${st.name} in R2`); return true; }
      log(`Stück ${st.name}: Ablauf hat die Datei nach 90 min nicht übernommen (Versuch ${v})`);
    } catch (e) { log(`Stück ${st.name} Hochladen Versuch ${v} Fehler: ${String(e.stderr || e).slice(0, 300)}`); await warte(120000 * v); }
  }
  log(`Stück ${st.name} NICHT hochgeladen – Datei bleibt in ${datei}`); return false;
}
let fertigeKacheln = 0; const t0 = Date.now(); let kachelnDiesmal = 0;
for (const st of stuecke) {
  const sdir = path.join(DIR, st.name); fs.mkdirSync(sdir, { recursive: true });
  const n = st.bloecke.reduce((u, b) => u + b[3] * b[3], 0);
  if (fs.existsSync(path.join(sdir, "hochgeladen"))) { fertigeKacheln += n; continue; }
  const datei = path.join(sdir, `hg-${STAND}-${st.name}.pmtiles`);
  if (!fs.existsSync(datei)) {
    while (frei() < 6) { log(`Nur ${frei().toFixed(1)} GB frei – warte auf Hochladen`); await Promise.race([warte(600000), ...hochladen]); }
    const ts = Date.now(); log(`Stück ${st.name}: ${st.bloecke.length} Blöcke, ${n} Kacheln`);
    status({ stueck: st.name, fertigeKacheln, kachelnGesamt });
    // bis zu 3 Runden: was beim ersten Mal fehlschlug (z. B. Netz weg), wird nochmal gezeichnet
    for (let runde = 1; runde <= 3; runde++) { const off = await kinderLaufen(st, sdir, runde); if (!off) break; }
    const erl = new Set(fs.readFileSync(path.join(sdir, "fertig.txt"), "utf8").split("\n").filter(Boolean));
    const fehlt = st.bloecke.filter(b => !istFertig(erl, b));
    if (fehlt.length) { log(`Stück ${st.name}: ${fehlt.length} Blöcke nach 3 Runden nicht fertig – Stück wird NICHT hochgeladen, Neustart versucht es wieder`); continue; }
    packen(sdir, datei); fs.rmSync(path.join(sdir, "kacheln"), { recursive: true, force: true });
    kachelnDiesmal += n; const s = (Date.now() - t0) / 1000;
    log(`Stück ${st.name} gepackt (${(fs.statSync(datei).size / 1e6).toFixed(0)} MB, ${Math.round((Date.now() - ts) / 1000)} s); Tempo ${(s / kachelnDiesmal).toFixed(3)} s/Kachel`);
  }
  while (hochladen.length >= 2) await Promise.race(hochladen);
  const pr = hochladenStueck(st, sdir, datei).finally(() => hochladen.splice(hochladen.indexOf(pr), 1)); hochladen.push(pr);
  fertigeKacheln += n; const s = (Date.now() - t0) / 1000;
  status({ stueck: st.name, fertigeKacheln, kachelnGesamt, prozent: +(100 * fertigeKacheln / kachelnGesamt).toFixed(1), restStunden: kachelnDiesmal ? +((kachelnGesamt - fertigeKacheln) * s / kachelnDiesmal / 3600).toFixed(1) : null });
}
await Promise.all(hochladen);
log("Lauf zu Ende. Nicht hochgeladene oder unfertige Stücke siehe oben; derselbe Befehl macht dort weiter.");
