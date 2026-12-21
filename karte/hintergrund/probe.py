# Probe für GitHub-Rechner: Blockliste erzeugen und danach Ergebnis mit den Mac-Kacheln (live bei Cloudflare) vergleichen.
# python3 probe.py liste <datei> <anzahl_durchlaeufe> <bloecke_je_durchlauf>
# python3 probe.py vergleich <kachelordner>
import sys, json, os, io, random, urllib.request
from PIL import Image, ImageChops, ImageStat

if sys.argv[1] == "liste":
    ziel, p, n = sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    # Stück 135_89 (Arlberg), am Mac schon fertig: Zoom 13, 14 und 16, Blöcke 4x4
    bl = []
    for z in (13, 14, 16):
        k = 2 ** (z - 8)
        for x in range(135 * k, 136 * k, 4):
            for y in range(89 * k, 90 * k, 4):
                bl.append([z, x, y, 4])
    random.seed(1); random.shuffle(bl)
    bl = sorted(bl[: p * n])  # sortiert, damit Nachbarn zusammen liegen wie im echten Lauf
    for i in range(p):
        json.dump(bl[i * n:(i + 1) * n], open(f"{ziel}{i}.json", "w"))
    print(f"{p} Listen mit je {n} Blöcken ({n * 16} Kacheln)")
else:
    ordner = sys.argv[2]
    dateien = []
    for wurzel, _, fs in os.walk(ordner):
        dateien += [os.path.join(wurzel, f) for f in fs if f.endswith(".webp")]
    random.seed(2); random.shuffle(dateien)
    werte = []
    for d in dateien[:40]:
        z, x, y = d[:-5].split(os.sep)[-3:]
        url = f"https://gipfelbuch.quer-feld-ein.workers.dev/karte/hg/{z}/{x}/{y}.webp"
        roh = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "qfe-probe"}), timeout=30).read()
        if not roh:
            continue
        a = Image.open(d).convert("RGB"); b = Image.open(io.BytesIO(roh)).convert("RGB")
        diff = ImageChops.difference(a, b)
        mittel = sum(ImageStat.Stat(diff).mean) / 3
        groesste = max(m for _, m in diff.getextrema())
        anteil = sum(diff.convert("L").point(lambda v: 255 if v > 24 else 0).histogram()[255:]) / (512 * 512)
        werte.append((mittel, anteil))
        print(f"{z}/{x}/{y}: mittlere Abweichung {mittel:.2f}/255, groesste {groesste}, Anteil deutlich anders {100 * anteil:.2f} %")
    if werte:
        print(f"GESAMT {len(werte)} Kacheln: mittlere Abweichung {sum(w[0] for w in werte) / len(werte):.2f}/255, "
              f"deutlich anders im Schnitt {100 * sum(w[1] for w in werte) / len(werte):.2f} %")
