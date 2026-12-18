# Packt einen Kachelordner (z/x/y.webp) in eine PMTiles-Datei.  python3 packen.py <ordner> <ziel.pmtiles>
import os, sys
from pmtiles.writer import Writer
from pmtiles.tile import zxy_to_tileid, TileType, Compression
aus, ziel = sys.argv[1], sys.argv[2]
liste = []
for z in os.listdir(aus):
    if not z.isdigit(): continue
    for x in os.listdir(f"{aus}/{z}"):
        for f in os.listdir(f"{aus}/{z}/{x}"):
            if f.endswith(".webp"): liste.append((zxy_to_tileid(int(z), int(x), int(f[:-5])), int(z), int(x), int(f[:-5])))
liste.sort(); zs = [t[1] for t in liste]
with open(ziel + ".tmp", "wb") as fo:
    wr = Writer(fo)
    for tid, z, x, y in liste:
        with open(f"{aus}/{z}/{x}/{y}.webp", "rb") as fi: wr.write_tile(tid, fi.read())
    wr.finalize({"tile_type": TileType.WEBP, "tile_compression": Compression.NONE, "min_zoom": min(zs), "max_zoom": max(zs),
                 "min_lon_e7": int(-180e7), "min_lat_e7": int(-85e7), "max_lon_e7": int(180e7), "max_lat_e7": int(85e7),
                 "center_zoom": 12, "center_lon_e7": int(10e7), "center_lat_e7": int(47e7)},
                {"name": "qfe-hintergrund", "format": "webp"})
os.replace(ziel + ".tmp", ziel)
print(f"{len(liste)} Kacheln in {ziel}")
