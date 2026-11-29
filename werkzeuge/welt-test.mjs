// Testmodus Welt (?welt=1) an mehreren Orten: Bildschirmfotos, Skriptfehler und Ladezeit bis die Karte ruht, verglichen mit ?welt=0.
// Aufruf (im Ordner werkzeuge): node welt-test.mjs [mac|handy]
import { chromium } from "playwright";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const APP = "https://gipfelbuch.quer-feld-ein.workers.dev/";
const HTML = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const ORTE = [["brandnertal", 9.76, 47.12, 13], ["zermatt", 7.70, 45.98, 13], ["chamonix", 6.88, 45.88, 13], ["pyrenaeen", 0.03, 42.68, 13],
  ["yosemite", -119.55, 37.74, 13], ["neuseeland", 170.14, -43.6, 12], ["chamonix-weit", 6.9, 45.9, 10]];
const G = process.argv[2] === "handy" ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : { viewport: { width: 1440, height: 900 } };
fs.mkdirSync(new URL("./bilder/welt/", import.meta.url), { recursive: true });
const browser = await chromium.launch();
let fehlerGesamt = 0; const zeilen = [];
for (const [name, lon, lat, z] of ORTE) {
  for (const welt of ["1", "0"]) {
    const ctx = await browser.newContext({ ...G, serviceWorkers: "block" });
    await ctx.addInitScript(([lon, lat, z]) => { try { localStorage.setItem("gipfelbuch.view", JSON.stringify({ c: [lon, lat], z })); } catch (e) {} }, [lon, lat, z]);
    const page = await ctx.newPage(); const fehler = [];
    page.on("pageerror", (e) => fehler.push(String(e).slice(0, 200)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) fehler.push("Konsole: " + m.text().slice(0, 200)); });
    await page.route(/^https:\/\/gipfelbuch\.quer-feld-ein\.workers\.dev\/?(index\.html)?(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: HTML }));
    const t0 = Date.now();
    await page.goto(APP + "?welt=" + welt, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.map && map.loaded && map.loaded(), null, { timeout: 90000 }).catch(() => fehler.push("Karte nicht in 90 s geladen"));
    await page.evaluate(() => new Promise(r => { if (map.areTilesLoaded()) return r(); map.once("idle", r); setTimeout(r, 60000); }));
    const ms = Date.now() - t0;
    await page.waitForTimeout(1500);
    const info = await page.evaluate(() => ({ z: map.getZoom().toFixed(1), quellen: Object.keys(map.getStyle().sources).length,
      huetten: (map.getSource("rt-hut")?._data?.features || []).length }));
    await page.screenshot({ path: fileURLToPath(new URL(`./bilder/welt/${name}-${welt === "1" ? "welt" : "bisher"}.png`, import.meta.url)) });
    zeilen.push(`${name.padEnd(14)} welt=${welt}: ${ms} ms bis Ruhe, Zoom ${info.z}, ${fehler.length} Fehler`);
    for (const f of fehler) zeilen.push("    - " + f);
    if (welt === "1") fehlerGesamt += fehler.length;
    await ctx.close();
  }
}
await browser.close();
console.log(zeilen.join("\n"));
process.exit(fehlerGesamt ? 1 : 0);
