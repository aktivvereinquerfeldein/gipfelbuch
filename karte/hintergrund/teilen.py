# Teilt einen gezeichneten Block (PNG, b*512 px) in 512-px-WebP-Kacheln (Qualität 85). Liest Zeilen
# "<png> <z> <bx> <by> <b> <kachelordner>" von stdin, antwortet je Zeile mit "ok" oder "fehler ...".
import sys, os
from PIL import Image
for zeile in sys.stdin:
    try:
        png, z, bx, by, b, aus = zeile.split()
        z, bx, by, b = int(z), int(bx), int(by), int(b)
        im = Image.open(png).convert("RGB")
        if im.size != (b * 512, b * 512):
            im = im.resize((b * 512, b * 512), Image.LANCZOS)
        for i in range(b):
            os.makedirs(f"{aus}/{z}/{bx + i}", exist_ok=True)
            for j in range(b):
                k = im.crop((i * 512, j * 512, i * 512 + 512, j * 512 + 512))
                tmp = f"{aus}/{z}/{bx + i}/{by + j}.tmp"
                k.save(tmp, "WEBP", quality=85, method=4)
                os.replace(tmp, f"{aus}/{z}/{bx + i}/{by + j}.webp")
        os.remove(png)
        print("ok", flush=True)
    except Exception as e:
        print("fehler " + str(e).replace("\n", " "), flush=True)
