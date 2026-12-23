// Fertiges Stück des Kartenhintergrunds zu R2 bringen (benutzt von lauf.mjs, geht auch einzeln):
// node hochladen.mjs <stand> <stueck> [<stueck> ...]
// Weg: Release hg-roh -> Ablauf „Hintergrund hochladen“ -> R2. GitHub nimmt je Release-Datei weniger als 2 GiB an, darum gehen
// größere Stücke (23.12.2026: 133_90, 134_90) in Teilen hoch (<datei>.t01, .t02 …); der Ablauf setzt sie zusammen und prüft die SHA-256.
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto"; import { fileURLToPath } from "node:url"; import { execFileSync } from "node:child_process"; import { pipeline } from "node:stream/promises";
const HIER = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HIER, "../..");
export const TEIL_MAX = 1.5e9;
const sh = (cmd, args, opt = {}) => execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opt });
const warte = ms => new Promise(r => setTimeout(r, ms));
function releaseDa() { try { sh("gh", ["release", "view", "hg-roh"]); } catch (e) { sh("gh", ["release", "create", "hg-roh", "--prerelease", "--title", "Kartenhintergrund Zwischenablage", "--notes", "Nur Zwischenablage für den Ablauf Hintergrund hochladen. Dateien werden nach dem Hochladen nach R2 gelöscht."]); } }
// true, solange noch eine der Dateien im Release liegt (oder die Abfrage scheitert)
const assetDa = (namen) => { try { return JSON.parse(sh("gh", ["release", "view", "hg-roh", "--json", "assets"])).assets.some(x => namen.includes(x.name)); } catch (e) { return true; } };
// Zerlegt datei in Teile zu höchstens max Bytes. Je Teil: schreiben, je(teil) aufrufen, Teil löschen – so liegt nie mehr als ein Teil zusätzlich am Mac.
export async function zerlegen(datei, max, je) {
  const gross = fs.statSync(datei).size, n = Math.ceil(gross / max), sha = crypto.createHash("sha256"), namen = [];
  for (let i = 0; i < n; i++) {
    const t = `${datei}.t${String(i + 1).padStart(2, "0")}`;
    try {
      await pipeline(fs.createReadStream(datei, { start: i * max, end: Math.min(gross, (i + 1) * max) - 1 }),
        async function* (q) { for await (const c of q) { sha.update(c); yield c; } }, fs.createWriteStream(t));
      await je(t); namen.push(path.basename(t));
    } finally { fs.rmSync(t, { force: true }); }
  }
  return { namen, sha256: sha.digest("hex") };
}
export async function hochladenStueck({ stand, name, sdir, datei, log }) {
  for (let v = 1; v <= 5; v++) {
    try {
      releaseDa();
      const rauf = f => sh("gh", ["release", "upload", "hg-roh", f, "--clobber"], { timeout: 3600000 });
      let namen = [path.basename(datei)]; const mehr = [];
      if (fs.statSync(datei).size > TEIL_MAX) {
        const z = await zerlegen(datei, TEIL_MAX, rauf); namen = z.namen;
        mehr.push("-f", `teile=${namen.length}`, "-f", `sha256=${z.sha256}`);
        log(`Stück ${name}: in ${namen.length} Teilen in der Zwischenablage`);
      } else rauf(datei);
      sh("gh", ["workflow", "run", "hintergrund-hochladen.yml", "-f", `stand=${stand}`, "-f", `teil=${name}`, ...mehr]);
      for (let i = 0; i < 90 && assetDa(namen); i++) await warte(60000);
      if (!assetDa(namen)) { fs.rmSync(datei); fs.writeFileSync(path.join(sdir, "hochgeladen"), new Date().toISOString()); log(`Stück ${name} in R2`); return true; }
      log(`Stück ${name}: Ablauf hat die Datei nach 90 min nicht übernommen (Versuch ${v})`);
    } catch (e) { log(`Stück ${name} Hochladen Versuch ${v} Fehler: ${String(e.stderr || e).slice(0, 300)}`); await warte(120000 * v); }
  }
  log(`Stück ${name} NICHT hochgeladen – Datei bleibt in ${datei}`); return false;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const [stand, ...stuecke] = process.argv.slice(2);
  if (!/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(stand || "") || !stuecke.length) { console.error("node hochladen.mjs <stand> <stueck> [...]"); process.exit(1); }
  // Eigene Logdatei: „NICHT hochgeladen“/„in R2“ in lauf.log gehört dem Rechenlauf
  const DIR = path.join(os.homedir(), "qfe-hintergrund", stand);
  const log = (...t) => { const s = new Date().toISOString().slice(0, 19) + " " + t.join(" "); console.log(s); fs.appendFileSync(path.join(DIR, "hochladen.log"), s + "\n"); };
  let ok = true;
  for (const name of stuecke) { const sdir = path.join(DIR, name); ok = await hochladenStueck({ stand, name, sdir, datei: path.join(sdir, `hg-${stand}-${name}.pmtiles`), log }) && ok; }
  process.exit(ok ? 0 : 1);
}
