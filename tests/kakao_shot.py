#!/usr/bin/env python3
"""카카오뱅크 앱 거래내역 스크린샷과 비슷한 테스트 이미지를 만든다 (OCR 테스트용).

실제 폰(390pt @2x)에서 찍은 화면처럼 배율(scale)을 키워 그린다.
한글이 나오는 글꼴이 없으면 호출한 쪽에서 건너뛰도록 KakaoShotFontError 를 낸다.
"""
import os
from PIL import Image, ImageDraw, ImageFont

# 이 환경(리눅스)에 있는 한글 글꼴 후보 — 앞에서부터 찾아 쓴다
FONT_CANDIDATES = [
    "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf",
    "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.otf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJKkr-Regular.otf",
    "/System/Library/Fonts/AppleSDGothicNeo.ttc",
    "C:\\Windows\\Fonts\\malgun.ttf",
    "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
]
FONT = next((p for p in FONT_CANDIDATES if os.path.exists(p)), None)
HERE = os.path.dirname(os.path.abspath(__file__))


class KakaoShotFontError(RuntimeError):
    pass


def _font(px):
    if not FONT:
        raise KakaoShotFontError("한글 글꼴을 찾지 못했어요: " + ", ".join(FONT_CANDIDATES[:3]))
    return ImageFont.truetype(FONT, px)


def kakao_shot(path, txs, date_head="12월 14일 월요일", account="모임통장 3333-12-3456789",
               header="거래내역", scale=2, dark=False):
    """txs: list of (name, time, subtitle, amount_text) — amount_text 예 '+20,000원'."""
    w, h = 390 * scale, max(844, 150 + len(txs) * 64) * scale
    bg = (18, 18, 18) if dark else (255, 255, 255)
    ink = (240, 240, 240) if dark else (20, 20, 20)
    grey = (150, 150, 150) if dark else (130, 130, 130)
    line = (60, 60, 60) if dark else (236, 236, 236)

    im = Image.new("RGB", (w, h), bg)
    d = ImageDraw.Draw(im)

    def px(v):
        return int(v * scale)

    f_big, f_mid, f_sm, f_sum = _font(px(21)), _font(px(15)), _font(px(12)), _font(px(16))

    d.text((px(24), px(36)), header, font=f_big, fill=ink)
    d.text((px(24), px(70)), account, font=f_sm, fill=grey)
    d.line([(px(24), px(98)), (w - px(24), px(98))], fill=line, width=1)

    y = px(118)
    d.text((px(24), y), date_head, font=f_mid, fill=grey)
    y += px(34)
    for name, tm, sub, amt in txs:
        d.text((px(24), y), name, font=f_mid, fill=ink)
        d.text((px(24), y + px(22)), (tm + " · " if tm else "") + sub, font=f_sm, fill=grey)
        tw = d.textlength(amt, font=f_sum)
        d.text((w - px(24) - tw, y + px(3)), amt, font=f_sum, fill=ink)
        y += px(58)
        d.line([(px(24), y - px(10)), (w - px(24), y - px(10))], fill=line, width=1)
    im.save(path)
    return path


def blank_shot(path, scale=2):
    """글꼴이 없을 때 쓰는 빈 흰 화면 (모의 OCR 흐름 검사용)."""
    im = Image.new("RGB", (390 * scale, 844 * scale), (255, 255, 255))
    im.save(path)
    return path


if __name__ == "__main__":
    p = kakao_shot(os.path.join(HERE, "shot-sample.png"), [
        ("김민수", "14:23", "입금", "+20,000원"),
        ("박지훈", "09:12", "입금", "+40,000원"),
        ("동네마트", "11:30", "출금", "-35,000원"),
    ])
    print(p)
