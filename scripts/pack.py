import os
import zipfile
import json

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")
os.makedirs(DIST, exist_ok=True)

with open(os.path.join(ROOT, "manifest.json"), "r", encoding="utf-8") as f:
    version = json.load(f)["version"]

out = os.path.join(DIST, f"douyin-dl-extension-{version}.zip")
include = ["manifest.json", "README.md", "LICENSE"]
for base in ("icons", "src"):
    for dirpath, _, filenames in os.walk(os.path.join(ROOT, base)):
        for name in filenames:
            full = os.path.join(dirpath, name)
            include.append(os.path.relpath(full, ROOT).replace("\\", "/"))

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for rel in include:
        zf.write(os.path.join(ROOT, rel), rel)

size = os.path.getsize(out)
print(f"packed {out} ({size} bytes, {len(include)} files)")
