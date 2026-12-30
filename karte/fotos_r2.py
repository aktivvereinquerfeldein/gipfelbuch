#!/usr/bin/env python3
"""qfe-active – Foto-Infos (Commons, Panoramax) als Kartenstücke in Cloudflare R2 statt in der Datenbank

Warum: gb_fotos brachte die Datenbank über die Gratisgrenze (500 MB), Supabase hat dann alles gesperrt, auch die Anmeldung.
Fotos der Mitglieder (quelle = mitglied) bleiben immer in der Datenbank (Rechte je Mitglied), sie kommen NIE hierher.

Ablage (Bucket qfeaktivfotos, alles .json.gz, Liste von Fotos ohne leere Felder):
  karte/fotos/aktuell.json      {aktiv, pfad, stand, n} – erst mit aktiv = true lesen App und Ablauf „Fotos prüfen“ von hier
  <pfad>k/<ix>_<iy>.json.gz     alle Fotos je Kartenstück 0,05° (ix = floor(lng*20), iy = floor(lat*20))
  <pfad>z/<ix>_<iy>.json.gz     nur zugeordnete Fotos (Gipfel, Hütte, See, Joch) je 0,1° (floor(*10))
  <pfad>i/<n>.json.gz           Verzeichnis der Commons-Fotos nach Kennung (Seitennummer mod 4096), kurz; Fotos ohne Ort vollständig

Aufruf (Ablauf „Fotos Umzug“):
  fotos_r2.py umzug       gb_fotos lesen, Dateien schreiben, Anzahl prüfen (schaltet nichts um, löscht nichts)
  fotos_r2.py an | aus    umschalten bzw. zurückschalten
  fotos_r2.py stand       zeigen, was gilt
"""
import collections, concurrent.futures as cf, gzip, json, math, os, sys, time, urllib.parse

BUCKET = "qfeaktivfotos"
AKT = "karte/fotos/aktuell.json"
SHARDS = 4096
KURZ = ("id", "lat", "lng", "klasse", "ok", "werte", "gipfel_name", "huette_name", "monat", "datum", "datei")
FADEN = 24

class Konflikt(Exception): pass

class R2:
    def __init__(s):
        import boto3
        from botocore.config import Config
        s.c = boto3.client("s3", endpoint_url=os.environ["R2_ENDPOINT"], aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                           aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], region_name=os.environ.get("R2_REGION", "auto"),
                           config=Config(max_pool_connections=FADEN * 2, retries={"max_attempts": 6, "mode": "standard"},
                                         request_checksum_calculation="when_required", response_checksum_validation="when_required"))
    def lesen(s, key):
        """-> (Inhalt, Kennung) oder (None, None), wenn es die Datei nicht gibt. Andere Fehler brechen ab."""
        from botocore.exceptions import ClientError
        try: o = s.c.get_object(Bucket=BUCKET, Key=key)
        except ClientError as e:
            if e.response["Error"]["Code"] in ("NoSuchKey", "404"): return None, None
            raise
        return o["Body"].read(), o["ETag"]
    def schreiben(s, key, b, etag=None, neu=False):
        """etag: nur schreiben, wenn sich die Datei seither nicht geändert hat; neu: nur, wenn es sie noch nicht gibt"""
        from botocore.exceptions import ClientError
        kw = {"IfMatch": etag} if etag else {"IfNoneMatch": "*"} if neu else {}
        try: s.c.put_object(Bucket=BUCKET, Key=key, Body=b, ContentType="application/json", **kw)
        except ClientError as e:
            if e.response["Error"]["Code"] in ("PreconditionFailed", "412", "ConditionalRequestConflict"): raise Konflikt(key)
            raise

def stueck(lng, lat, n): return math.floor(lng * n), math.floor(lat * n)
def packen(rows): return gzip.compress(json.dumps(sorted(rows, key=lambda r: r["id"]), ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0)
def auspacken(b): return json.loads(gzip.decompress(b)) if b else []
def putzen(r): return {k: v for k, v in r.items() if v is not None and v != "" and not k.startswith("_")}
def hat_ort(r): return r.get("lat") is not None and r.get("lng") is not None
def zugeordnet(r):
    w = r.get("werte") or {}
    return r.get("ok") is not False and hat_ort(r) and bool(r.get("gipfel_name") or r.get("huette_name") or w.get("see") or w.get("joch"))
def kurz(r): return {k: r[k] for k in KURZ if k in r} if hat_ort(r) else r
def shard(i): return int(i[1:]) % SHARDS if i[:1] == "c" and i[1:].isdigit() else None

class Speicher:
    def __init__(s, r2, pfad): s.r2, s.pfad = r2, pfad
    def _alle(s, fn, xs):
        with cf.ThreadPoolExecutor(FADEN) as ex: return list(ex.map(fn, xs))

    def aendern(s, name, fn):
        """Datei lesen, ändern, schreiben. Schreibt gleichzeitig ein anderer Lauf, wird mit dem neuen Inhalt wiederholt."""
        key = s.pfad + name + ".json.gz"
        for v in range(8):
            b, etag = s.r2.lesen(key); d = {r["id"]: r for r in auspacken(b)}
            fn(d); neu = packen(d.values())
            if (b and neu == b) or (not b and not d): return
            try: s.r2.schreiben(key, neu, etag, neu=etag is None); return
            except Konflikt: time.sleep(0.3 * (v + 1))
        raise RuntimeError("Datei wird dauernd geändert: " + key)

    def eintragen(s, rows):
        """Fotos neu eintragen bzw. ersetzen"""
        rows = {r["id"]: putzen(r) for r in rows}
        falsch = [i for i, r in rows.items() if r.get("quelle") not in ("commons", "panoramax")]
        if falsch: raise ValueError(f"nur Commons und Panoramax gehören hierher, nicht: {falsch[:3]}")
        neu, weg = collections.defaultdict(dict), collections.defaultdict(set)
        sh = collections.defaultdict(list)
        for i, r in rows.items():
            if shard(i) is not None: sh[shard(i)].append(r)
            elif not hat_ort(r): raise ValueError("Foto ohne Ort und ohne Commons-Kennung: " + i)
            if hat_ort(r):
                neu["k/%d_%d" % stueck(r["lng"], r["lat"], 20)][i] = r
                z = "z/%d_%d" % stueck(r["lng"], r["lat"], 10)
                if zugeordnet(r): neu[z][i] = r
                else: weg[z].add(i)
        alt = {}
        def verz(n):
            def f(d):
                for r in sh[n]:
                    if r["id"] in d: alt[r["id"]] = d[r["id"]]
                    d[r["id"]] = kurz(r)
            s.aendern("i/%d" % n, f)
        s._alle(verz, sh)
        for i, a in alt.items():   # Foto ist gewandert (Ort bei Commons geändert): im alten Kartenstück entfernen
            if not hat_ort(a): continue
            for n, t in ((20, "k"), (10, "z")):
                name = t + "/%d_%d" % stueck(a["lng"], a["lat"], n)
                if i not in neu.get(name, {}): weg[name].add(i)
        def kachel(name):
            def f(d):
                for i in weg.get(name, ()): d.pop(i, None)
                d.update(neu.get(name, {}))
            s.aendern(name, f)
        s._alle(kachel, set(neu) | set(weg))

    def bereich(s, W, S, E, N):
        """alle Fotos im Rechteck"""
        x0, y0 = stueck(W, S, 20); x1, y1 = stueck(E, N, 20)
        ks = [f"{s.pfad}k/{x}_{y}.json.gz" for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
        for rows in s._alle(lambda k: auspacken(s.r2.lesen(k)[0]), ks):
            for r in rows:
                if W <= r["lng"] <= E and S <= r["lat"] <= N: yield r

def aktuell(r2):
    b, _ = r2.lesen(AKT)
    return json.loads(b) if b else {}

def oeffnen():
    """Speicher, wenn auf Cloudflare umgeschaltet ist, sonst None (dann gilt weiter gb_fotos)"""
    if not os.environ.get("R2_ACCESS_KEY_ID"): print("Hinweis: kein Zugang zu R2, Fotos aus der Datenbank"); return None
    r2 = R2(); a = aktuell(r2)
    return Speicher(r2, a["pfad"]) if a.get("aktiv") else None

# ---------- Umzug ----------
FELDER = "id,quelle,lat,lng,datum,monat,klasse,ok,werte,gipfel_osm,gipfel_name,huette_osm,huette_name,weg_m,titel,src,big,autor,lizenz,link,region,datei,geprueft"

def aus_db(sb):
    """alle fremden, öffentlichen Fotos seitenweise nach Kennung lesen"""
    letzte = ""
    while True:
        q = f"gb_fotos?select={FELDER}&quelle=in.(commons,panoramax)&oeffentlich=is.true&order=id&limit=1000" + (f"&id=gt.{urllib.parse.quote(letzte)}" if letzte else "")
        for v in range(5):
            try: b = json.loads(sb("GET", q)); break
            except Exception as e:
                if v == 4 or "402" in str(e): raise
                print(f"Warnung: Abfrage wiederholt ({e})", flush=True); time.sleep(10)
        if not b: return
        yield from b
        letzte = b[-1]["id"]

def umzug(r2, zeilen):
    a = aktuell(r2)
    if a.get("aktiv"): raise SystemExit("Es ist schon auf Cloudflare umgeschaltet. Ein neuer Umzug würde neuere Ergebnisse überschreiben.")
    stand = time.strftime("%Y-%m-%d-%H%M%S", time.gmtime()); pfad = f"karte/fotos/{stand}/"
    dat = collections.defaultdict(list); n = 0; arten = collections.Counter()
    for r in zeilen:
        r = putzen(r); n += 1; arten[(r.get("quelle"), r.get("klasse"))] += 1
        i = shard(r["id"])
        if i is not None: dat["i/%d" % i].append(kurz(r))
        elif not hat_ort(r): raise SystemExit("Foto ohne Ort und ohne Commons-Kennung: " + r["id"])
        if hat_ort(r):
            dat["k/%d_%d" % stueck(r["lng"], r["lat"], 20)].append(r)
            if zugeordnet(r): dat["z/%d_%d" % stueck(r["lng"], r["lat"], 10)].append(r)
        if n % 50000 == 0: print(f"{n} Fotos gelesen", flush=True)
    if not n: raise SystemExit("Keine Fotos gelesen – nichts geschrieben.")
    def raus(t): b = packen(t[1]); r2.schreiben(pfad + t[0] + ".json.gz", b); return len(b)
    with cf.ThreadPoolExecutor(FADEN) as ex: groesse = sum(ex.map(raus, dat.items()))
    # Gegenprobe: alles aus R2 zurücklesen und zählen
    ids, zaehl = set(), collections.Counter()
    def rein(t): return t, auspacken(r2.lesen(pfad + t + ".json.gz")[0])
    with cf.ThreadPoolExecutor(FADEN) as ex:
        for t, rows in ex.map(rein, [t for t in dat if t[0] != "z"]):
            for r in rows:
                if t[0] == "k" or not hat_ort(r):
                    if r["id"] in ids: raise SystemExit("doppelt: " + r["id"])
                    ids.add(r["id"]); zaehl[(r.get("quelle"), r.get("klasse"))] += 1
    if len(ids) != n or zaehl != arten: raise SystemExit(f"Gegenprobe stimmt nicht: {n} gelesen, {len(ids)} in R2")
    r2.schreiben(AKT, json.dumps({"aktiv": False, "pfad": pfad, "stand": stand, "n": n}).encode())
    print(f"Umzug fertig: {n} Fotos, {len(dat)} Dateien, {groesse / 1e6:.1f} MB, Gegenprobe stimmt. Noch nicht umgeschaltet.")

def schalten(r2, an):
    a = aktuell(r2)
    if not a.get("pfad"): raise SystemExit("Noch kein Umzug gelaufen.")
    a["aktiv"] = an; r2.schreiben(AKT, json.dumps(a).encode())
    print("Fotos kommen jetzt aus " + ("Cloudflare." if an else "der Datenbank.") + " (Die App merkt es nach spätestens 10 Minuten.)")

if __name__ == "__main__":
    b = sys.argv[1] if len(sys.argv) > 1 else ""
    if b == "umzug":
        from fotos_ki import sb
        umzug(R2(), aus_db(sb))
    elif b in ("an", "aus"): schalten(R2(), b == "an")
    elif b == "stand": print(aktuell(R2()) or "noch kein Umzug gelaufen")
    else: print(__doc__); sys.exit(1)
