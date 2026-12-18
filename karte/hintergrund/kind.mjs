// Ein Zeichen-Durchlauf für den vorberechneten Kartenhintergrund (siehe lauf.mjs).
// node kind.mjs <html> <blockliste.json> <fertig.txt> <kachelordner> <pngordner>
// Zeichnet jeden Block (b×b Kacheln, je 512 px) mit der App selbst (nur Ebenen unter "slope"), prüft, dass dabei keine
// Anfrage an den eigenen Server fehlschlug, teilt ihn in WebP-Kacheln (teilen.py) und trägt ihn in fertig.txt ein.
import { chromium } from "../../werkzeuge/node_modules/playwright/index.mjs";
import fs from "node:fs"; import { spawn } from "node:child_process"; import path from "node:path"; import readline from "node:readline"; import { fileURLToPath } from "node:url";
const [HTMLF, LISTE, FERTIG, KACHELN, PNG] = process.argv.slice(2);
const HTML = fs.readFileSync(HTMLF, "utf8");
const erledigt = new Set(fs.existsSync(FERTIG) ? fs.readFileSync(FERTIG, "utf8").split("\n").filter(Boolean) : []);
const bloecke = JSON.parse(fs.readFileSync(LISTE, "utf8")).filter(k => !erledigt.has(k.join("_")));
const lon = (x, z) => x / 2 ** z * 360 - 180;
const lat = (y, z) => { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return 180 / Math.PI * Math.atan(Math.sinh(n)); };
const SW = process.env.HG_SW === "1";
// Start: gestaffelt (HG_WARTE s) und bis zu 3 Versuche, damit gleichzeitig startende Durchläufe sich nicht gegenseitig ausbremsen
await new Promise(r => setTimeout(r, 1000 * +(process.env.HG_WARTE || 0)));
let br, p; let fehler = 0; const fehlerText = [];
const eigen = u => u.includes("quer-feld-ein.workers.dev/karte/") || u.includes("quer-feld-ein.workers.dev/dem/");
for (let v = 1; ; v++) {
  try {
    br = await chromium.launch({ args: SW ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
    const ctx = await br.newContext({ viewport: { width: 8 * 256 + 20, height: 8 * 256 + 20 }, serviceWorkers: "block", deviceScaleFactor: 2 });
    await ctx.addInitScript(() => localStorage.setItem("gipfelbuch.view", JSON.stringify({ c: [10.2, 47.15], z: 12 })));
    p = await ctx.newPage();
    p.on("requestfailed", r => { const ft = (r.failure() || {}).errorText || ""; if (eigen(r.url()) && !/ERR_ABORTED|cancel/i.test(ft)) { fehler++; fehlerText.push("fehlgeschlagen " + ft + " " + r.url()); } });
    p.on("response", r => { const s = r.status(); if (eigen(r.url()) && (s >= 500 || s === 429 || s === 403)) { fehler++; fehlerText.push(s + " " + r.url()); } });
    p.on("pageerror", e => { fehler++; fehlerText.push("Skriptfehler " + e); });
    await p.route(/^https:\/\/gipfelbuch\.quer-feld-ein\.workers\.dev\/?(index\.html)?(\?.*)?$/, r => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: HTML }));
    await p.goto("https://gipfelbuch.quer-feld-ein.workers.dev/", { waitUntil: "domcontentloaded", timeout: 180000 });
    await p.waitForFunction(() => window.map && map.isStyleLoaded(), null, { timeout: 240000 }); await p.waitForTimeout(3000);
    break;
  } catch (e) {
    try { await br.close(); } catch (e2) {}
    if (v >= 3) throw e;
    console.error("Start Versuch " + v + " fehlgeschlagen: " + String(e).slice(0, 200)); await new Promise(r => setTimeout(r, 20000 * v));
  }
}
await p.evaluate(() => {
  const L = map.getStyle().layers; const i = L.findIndex(l => l.id === "slope");
  L.slice(i).forEach(l => map.setLayoutProperty(l.id, "visibility", "none"));
  L.slice(0, i).forEach(l => { if (l.type === "raster") map.setPaintProperty(l.id, "raster-fade-duration", 0); });
  window.__hgFehler = 0; map.on("error", () => { window.__hgFehler++; });
  const st = document.createElement("style"); st.textContent = "body>*:not(#map){visibility:hidden!important} .maplibregl-control-container,.maplibregl-marker,.maplibregl-popup{display:none!important} #map{position:fixed!important;left:0!important;top:0!important;z-index:99999!important;visibility:visible!important;max-width:none!important;max-height:none!important}"; document.head.appendChild(st);
  let e = document.getElementById("map"); while (e && e !== document.body) { e.style.visibility = "visible"; e = e.parentElement; }
});
fehler = 0; fehlerText.length = 0;
// Teiler (python) läuft die ganze Zeit mit
const py = spawn("python3", [path.join(path.dirname(fileURLToPath(import.meta.url)), "teilen.py")], { stdio: ["pipe", "pipe", "inherit"] });
const rl = readline.createInterface({ input: py.stdout }); const antworten = []; let warte = null;
rl.on("line", l => { if (warte) { const w = warte; warte = null; w(l); } else antworten.push(l); });
const frag = (zeile) => new Promise(r => { py.stdin.write(zeile + "\n"); if (antworten.length) r(antworten.shift()); else warte = r; });
let akt = 0, n = 0, schlecht = 0; const t0 = Date.now();
for (const [z, bx, by, b] of bloecke) {
  let ok = false;
  for (let versuch = 1; versuch <= 3 && !ok; versuch++) {
    if (b !== akt) { await p.evaluate(w => { const m = document.getElementById("map"); m.style.width = m.style.height = w + "px"; map.resize(); }, b * 256); akt = b; await p.waitForTimeout(300); }
    fehler = 0; fehlerText.length = 0; await p.evaluate(() => { window.__hgFehler = 0; });
    const fertig = await p.evaluate(([c, z]) => new Promise(r => { map.jumpTo({ center: c, zoom: z }); const ok = () => { if (map.areTilesLoaded()) r(true); else setTimeout(ok, 100); }; map.once("idle", () => setTimeout(ok, 30)); setTimeout(() => r(false), 60000); }), [[lon(bx + b / 2, z), lat(by + b / 2, z)], z - 1]);
    await p.waitForTimeout(120);
    const mf = await p.evaluate(() => window.__hgFehler);
    if (!fertig || fehler || mf) { fehlerText.push(`Block ${z}_${bx}_${by} Versuch ${versuch}: geladen=${fertig} Netz=${fehler} Karte=${mf}`); await p.waitForTimeout(3000 * versuch); continue; }
    const datei = `${PNG}/${z}_${bx}_${by}_${b}.png`;
    await p.screenshot({ path: datei, clip: { x: 0, y: 0, width: b * 256, height: b * 256 }, timeout: 600000 });
    const a = await frag(`${datei} ${z} ${bx} ${by} ${b} ${KACHELN}`);
    if (a !== "ok") { fehlerText.push("Teilen: " + a); continue; }
    fs.appendFileSync(FERTIG, `${z}_${bx}_${by}_${b}\n`); ok = true; n++;
  }
  if (!ok) { schlecht++; fs.appendFileSync(FERTIG.replace(/fertig/, "fehler"), `${z}_${bx}_${by}_${b} ${fehlerText.slice(-3).join(" | ")}\n`); }
}
py.stdin.end();
console.log(`kind fertig: ${n} Blöcke, ${schlecht} mit Fehler, ${Math.round((Date.now() - t0) / 1000)} s`);
await br.close();
process.exit(0);
