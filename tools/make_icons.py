#!/usr/bin/env python3
"""모임회비 장부 아이콘 생성 (PNG).

  icons/icon-192.png / icon-512.png          (둥근 모서리, purpose=any)
  icons/icon-maskable-512.png                (전체 채움, 안전 영역 여유)
  icons/apple-touch-icon.png                 (180px, 전체 채움 — iOS 가 직접 둥글게)

  실행: python3 tools/make_icons.py
"""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "icons")
FONT = "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf"

TOP = (35, 100, 79)      # #23644f
BOTTOM = (16, 56, 44)    # #10382c


def gradient(size):
    img = Image.new("RGB", (size, size), BOTTOM)
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / max(1, size - 1)
        c = tuple(round(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3))
        d.line([(0, y), (size, y)], fill=c)
    return img


def draw_content(img, scale=1.0):
    """회비 두 글자 + 장부 줄무늬 + 둥근 테두리."""
    size = img.size[0]
    d = ImageDraw.Draw(img)

    # 아래쪽 장부 줄무늬 (히어로 카드와 같은 결)
    for i in range(8):
        y = int(size * (0.735 + i * 0.026))
        if y < size:
            d.line([(int(size * 0.16), y), (int(size * 0.84), y)],
                   fill=(255, 255, 255, 30), width=max(1, size // 220))

    # 바깥 테두리 링
    pad = int(size * 0.055)
    d.rounded_rectangle([pad, pad, size - pad, size - pad],
                        radius=int(size * 0.22), outline=(255, 255, 255, 40),
                        width=max(2, size // 120))

    # '회비' — 폭의 62% 안에 맞춘다
    text = "회비"
    target_w = size * 0.60 * scale
    fsize = int(size * 0.46 * scale)
    font = None
    for _ in range(60):
        font = ImageFont.truetype(FONT, fsize)
        bbox = d.textbbox((0, 0), text, font=font)
        w = bbox[2] - bbox[0]
        if w <= target_w:
            break
        fsize -= max(2, fsize // 40)

    bbox = d.textbbox((0, 0), text, font=font)
    w = bbox[2] - bbox[0]
    h = bbox[3] - bbox[1]
    x = (size - w) / 2 - bbox[0]
    y = size * 0.545 - h / 2 - bbox[1]
    # 살짝 두껍게
    d.text((x, y), text, font=font, fill=(244, 250, 246),
           stroke_width=max(1, int(size * 0.0022)), stroke_fill=(244, 250, 246))

    # 오른쪽 위 도장 — 작은 원 + '費'
    r = size * 0.072 * scale
    cx, cy = size * 0.765, size * 0.215
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(255, 255, 255, 110),
              width=max(2, int(size * 0.006)))
    try:
        sf = ImageFont.truetype(FONT, int(r * 1.05))
        sb = d.textbbox((0, 0), "費", font=sf)
        d.text((cx - (sb[2] - sb[0]) / 2 - sb[0], cy - (sb[3] - sb[1]) / 2 - sb[1]),
               "費", font=sf, fill=(255, 255, 255, 150))
    except Exception:
        pass
    return img


def rounded(img, radius_ratio=0.22):
    size = img.size[0]
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1],
                                           radius=int(size * radius_ratio), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img.convert("RGBA"), (0, 0), mask)
    return out


def save(img, name):
    path = os.path.join(OUT, name)
    img.save(path, "PNG", optimize=True)
    print("wrote", os.path.relpath(path, ROOT), img.size)


def main():
    os.makedirs(OUT, exist_ok=True)

    # any: 둥근 모서리
    base = draw_content(gradient(1024))
    for px in (512, 192):
        save(rounded(base).resize((px, px), Image.LANCZOS), "icon-%d.png" % px)

    # maskable: 전체 채움 + 안전 영역(80%) 안쪽으로 내용 축소
    m = draw_content(gradient(1024), scale=0.72)
    save(m.convert("RGBA").resize((512, 512), Image.LANCZOS), "icon-maskable-512.png")

    # apple-touch: 전체 채움(모서리는 iOS 가 다듬음)
    a = draw_content(gradient(1024), scale=0.92)
    save(a.convert("RGB").resize((180, 180), Image.LANCZOS), "apple-touch-icon.png")


if __name__ == "__main__":
    main()
