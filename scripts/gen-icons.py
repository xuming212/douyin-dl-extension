from PIL import Image, ImageDraw
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "icons")
os.makedirs(OUT, exist_ok=True)


def make_icon(size):
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # 渐变圆角底板
    radius = int(s * 0.24)
    for y in range(s):
        t = y / max(1, s - 1)
        r = int(109 + (47 - 109) * t)
        g = int(184 + (127 - 184) * t)
        b = int(255 + (232 - 255) * t)
        draw.line([(0, y), (s, y)], fill=(r, g, b, 255))
    mask = Image.new("L", (s, s), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, s - 1, s - 1], radius=radius, fill=255)
    img.putalpha(mask)

    # 高光
    hi = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.ellipse([-s * 0.35, -s * 0.55, s * 0.85, s * 0.32], fill=(255, 255, 255, 42))
    hi.putalpha(Image.composite(hi.getchannel("A"), Image.new("L", (s, s), 0), mask))
    img = Image.alpha_composite(img, hi)

    draw = ImageDraw.Draw(img)
    white = (255, 255, 255, 255)
    w = max(2, int(s * 0.085))
    cx = s * 0.5
    # 竖线
    draw.line([(cx, s * 0.20), (cx, s * 0.60)], fill=white, width=w)
    # 箭头
    draw.line([(cx - s * 0.16, s * 0.455), (cx, s * 0.615), (cx + s * 0.16, s * 0.455)], fill=white, width=w, joint="curve")
    # 底部托盘
    draw.arc([cx - s * 0.27, s * 0.48, cx + s * 0.27, s * 0.86], start=15, end=165, fill=white, width=w)
    draw.line([(cx - s * 0.265, s * 0.62), (cx - s * 0.265, s * 0.72)], fill=white, width=w)
    draw.line([(cx + s * 0.265, s * 0.62), (cx + s * 0.265, s * 0.72)], fill=white, width=w)

    # 圆点收尾
    for px, py in [(cx - s * 0.265, s * 0.72), (cx + s * 0.265, s * 0.72)]:
        rr = w / 2
        draw.ellipse([px - rr, py - rr, px + rr, py + rr], fill=white)

    img = img.resize((size, size), Image.LANCZOS)
    img.save(os.path.join(OUT, f"icon{size}.png"))


for sz in (16, 32, 48, 128):
    make_icon(sz)
print("icons generated")
