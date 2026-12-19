# -*- coding: utf-8 -*-
"""QQ 哨兵的新消息判定：只看聊天区最底部的最新气泡。

唤醒规则（2026-12-18 用户要求）：
  * 只有「手机发来的左侧气泡」才可能是指令；
  * 最新气泡的文字必须以唤醒词 sys 开头（不区分大小写，允许 OCR 在字母间
    插入空格；system / sysadmin 这种不算）；
  * DSH 自己通过 QQ 发出去的右侧蓝色气泡一律忽略——即使里面写了 sys。

图像算法不依赖 OCR 也能区分左右气泡：QQ 背景为 (245,245,245)，左侧
来信气泡为白色，右侧去信/自动回复气泡为浅蓝（选中时是灰蓝）；右侧气泡
始终紧贴右边界，左侧气泡不会。因此先看几何位置，再只对左侧最新气泡
裁图做 OCR，避免整屏旧消息干扰。
"""
from __future__ import annotations

import hashlib
import re
import unicodedata

import numpy as np
from PIL import Image


WAKE_WORD = "sys"


def _fill_masks(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return (any_bubble_fill, blue_outgoing_fill) masks for an RGB array."""
    a = rgb.astype(np.int16)
    r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]
    white = (r >= 250) & (g >= 250) & (b >= 250)
    # 右侧气泡：普通浅蓝 (204,235,255)，被选中的文字区域是 (184,211,229)。
    # 用范围而不是精确值，兼容抗锯齿、缩放和 QQ 小版本更新；头像的深蓝
    # (R≈0) 被 R>=170 排除，纯背景 (245,245,245) 被 B-R>=18 排除。
    blue = (r >= 170) & (g >= 195) & (b >= 215) & ((b - r) >= 18)
    return white | blue, blue


def _estimate_background(rgb: np.ndarray, header: int, x0: int, x1: int) -> np.ndarray:
    """Estimate the dominant chat background color (robust to light/dark themes)."""
    sample = rgb[header::4, x0:x1:4].reshape(-1, 3).astype(np.int16)
    if sample.size == 0:
        return np.array([245, 245, 245], dtype=np.int16)
    bins = sample // 8
    keys = (bins[:, 0] << 8) | (bins[:, 1] << 4) | bins[:, 2]
    vals, counts = np.unique(keys, return_counts=True)
    dominant = vals[int(np.argmax(counts))]
    pixels = sample[keys == dominant]
    return np.median(pixels, axis=0)


def _rows_to_bubble(fill: np.ndarray, header: int, x0: int, width: int, blue: np.ndarray | None = None) -> dict | None:
    """Turn a foreground/fill mask into the bottom-most bubble block + direction."""
    row_counts = fill.sum(axis=1)
    row_counts[:header] = 0
    ys = np.flatnonzero(row_counts >= 12)
    if ys.size == 0:
        return None
    bottom = int(ys[-1])
    top = bottom
    misses = 0
    for y in range(bottom, header - 1, -1):
        if row_counts[y] >= 6:
            top = y
            misses = 0
        else:
            misses += 1
            if misses >= 5:
                break
    if bottom - top < 8:
        return None
    region_fill = fill[top:bottom + 1]
    cols = np.flatnonzero(region_fill.sum(axis=0) >= 2)
    if cols.size == 0:
        return None
    left, right = int(cols[0]) + x0, int(cols[-1]) + x0
    if right - left < 12:
        return None
    outgoing = right >= int(width * 0.90)
    blue_px = 0 if blue is None else int(blue[top:bottom + 1, cols[0]:cols[-1] + 1].sum())
    return {
        "direction": "outgoing" if outgoing else "incoming",
        "top": top,
        "bottom": bottom,
        "left": left,
        "right": right,
        "blue_px": blue_px,
    }


def _find_dark_theme_bubble(rgb: np.ndarray, header: int, x0: int, x1: int) -> dict | None:
    """Theme-adaptive fallback for dark QQ skins/custom colors.

    Any pixel sufficiently different from the dominant background belongs to a
    bubble (fills are large) or its text (thin). Geometry—not color names—then
    decides which side owns the bottom-most block.
    """
    bg = _estimate_background(rgb, header, x0, x1)
    roi = rgb[:, x0:x1].astype(np.int16)
    diff = np.abs(roi - bg.reshape(1, 1, 3)).max(axis=2)
    foreground = diff > 10
    # Text timestamps/notices are small and centered; a real bubble row has
    # many more foreground pixels across its width. Remove sparse rows first.
    row_counts = foreground.sum(axis=1)
    row_counts[:header] = 0
    min_pixels = max(18, int((x1 - x0) * 0.012))
    foreground[row_counts < min_pixels] = False
    return _rows_to_bubble(foreground, header, x0, rgb.shape[1], None)


def find_latest_bubble(img: Image.Image) -> dict | None:
    """Locate the bottom-most message bubble in a QQ chat-area screenshot.

    Returns a dict with direction ('incoming' | 'outgoing') and the bubble's
    bounding box in screenshot pixels, or None if no bubble is visible.
    """
    rgb = np.asarray(img.convert("RGB"))
    if rgb.ndim != 3 or rgb.shape[1] < 300 or rgb.shape[0] < 120:
        return None
    h, w = rgb.shape[:2]
    # QQ 会话标题栏/工具栏在截图顶部；去掉顶部 40~70 px，避免白色标题栏被当气泡。
    header = max(64, int(h * 0.065))
    # 避开两侧圆形头像（左侧头像在 x<60，右侧头像在 x>w*0.95）。
    x0, x1 = max(60, int(w * 0.03)), min(w - 50, int(w * 0.955))
    if x1 - x0 < 100:
        return None
    roi = rgb[:, x0:x1]
    bg = _estimate_background(rgb, header, x0, x1)
    if float(bg.mean()) < 128:
        return _find_dark_theme_bubble(rgb, header, x0, x1)
    fill, blue = _fill_masks(roi)
    return _rows_to_bubble(fill, header, x0, w, blue)


def crop_bubble_for_ocr(img: Image.Image, bubble: dict, scale: int = 2, pad: int = 14) -> Image.Image:
    """Crop the bubble interior with white padding, upscaled for Windows OCR."""
    img = img.convert("RGB")
    w, h = img.size
    box = (
        max(0, bubble["left"] - 4),
        max(0, bubble["top"] - 4),
        min(w, bubble["right"] + 5),
        min(h, bubble["bottom"] + 5),
    )
    crop = img.crop(box)
    canvas = Image.new("RGB", (crop.width + pad * 2, crop.height + pad * 2), (255, 255, 255))
    canvas.paste(crop, (pad, pad))
    if scale > 1:
        canvas = canvas.resize((canvas.width * scale, canvas.height * scale), Image.Resampling.LANCZOS)
    return canvas


def bubble_fingerprint(img: Image.Image, bubble: dict) -> str:
    """Perceptual fingerprint of a bubble, normalized against dim/theme changes.

    Used only to recognize the *same* already-seen incoming bubble after a
    repaint, hover, file dialog dimming, etc., so it cannot wake DSH twice.
    """
    w, h = img.size
    box = (max(0, bubble["left"]), max(0, bubble["top"]), min(w, bubble["right"] + 1), min(h, bubble["bottom"] + 1))
    crop = img.convert("L").crop(box).resize((64, 24), Image.Resampling.BILINEAR)
    a = np.asarray(crop, dtype=np.float32)
    a = (a - a.mean()) / (a.std() + 1e-6)
    q = np.clip(np.round(a * 16 + 128), 0, 255).astype(np.uint8)
    return hashlib.sha256(q.tobytes()).hexdigest()[:32]


_RADICAL_RESTORE = (
    ("亻尔", "你"), ("亻门", "们"), ("亻十", "什"), ("亻故", "做"), ("亻也", "他"),
    ("亻木", "休"), ("亻本", "体"), ("亻主", "住"), ("亻可", "何"),
    ("讠舌", "话"), ("讠兑", "说"), ("讠青", "请"), ("讠十", "计"), ("讠己", "记"),
    ("讠射", "谢"), ("讠人", "认"), ("讠只", "识"), ("讠午", "许"),
    ("扌巴", "把"), ("扌立", "拉"), ("扌丁", "打"), ("扌旨", "指"), ("扌寺", "持"), ("扌是", "提"),
    ("氵每", "海"), ("氵可", "河"), ("氵去", "法"), ("氵先", "洗"), ("氵青", "清"), ("氵也", "池"),
)


def normalize_ocr(text: str) -> str:
    """Normalize OCR output: collapse CJK spacing and restore common split radicals.

    Windows OCR may output "讠 舌" / "亻 尔" instead of 话 / 你. A small
    conservative map restores frequent forms; original screenshot remains the
    fallback when the restored text is still unclear.
    """
    if not isinstance(text, str):
        return ""
    text = unicodedata.normalize("NFKC", text)
    text = text.replace("\u200b", "").replace("\ufeff", "")
    text = re.sub(r"\s+", " ", text).strip()
    # Windows 中文 OCR 几乎在每两个汉字之间插空格：合并相邻汉字的空格，既省 token 又便于还原偏旁。
    text = re.sub(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", "", text)
    for split, joined in _RADICAL_RESTORE:
        text = text.replace(split, joined)
    return text.strip()


def starts_with_wake_word(text: str, wake_word: str = WAKE_WORD) -> bool:
    """True only when the message text *starts* with the wake word.

    Accepts OCR inserting spaces between letters ("s y s 帮我看看") and
    direct CJK follow-up ("sys帮我看看"); rejects system / sysadmin / sys_1.
    """
    norm = normalize_ocr(text)
    if not norm or not isinstance(wake_word, str) or not wake_word.strip():
        return False
    word = unicodedata.normalize("NFKC", wake_word.strip()).lower()
    # 唤醒词支持自定义（如 sys、大肥鱼、小助手）：允许 OCR 在任意相邻字符间插空格。
    if len(word) > 32 or any(ch.isspace() for ch in word) or any(ord(ch) < 32 for ch in word):
        return False
    pattern = r"^\s*" + r"\s*".join(re.escape(ch) for ch in word)
    if re.fullmatch(r"[a-z]+", word):
        # 纯英文词保留词边界：system / sysadmin / sys_1 不算 sys。
        pattern += r"(?![a-z0-9_-])"
        return re.match(pattern, norm.lower()) is not None
    if re.match(pattern, norm.lower()) is not None:
        return True
    # 中文/混合唤醒词 OCR 常把一个字认错（大肥鱼→大巴鱼）。去掉 OCR 空格后，
    # 长度 >=3 的词允许开头最多 1 个字符不同，避免一次误识别导致完全叫不醒。
    compact = re.sub(r"\s+", "", norm.lower())
    if len(word) >= 3 and len(compact) >= len(word):
        prefix = compact[:len(word)]
        return sum(1 for a, b in zip(prefix, word) if a != b) <= 1
    return False


def classify_latest(img: Image.Image, ocr_fn=None, wake_word: str = WAKE_WORD) -> dict:
    """Decide whether a changed screenshot should wake DSH.

    Returns a record:
      {eligible, direction, bubble, message, reason}
    Only incoming bubbles whose OCR text starts with wake_word are eligible.
    OCR failure / empty text fails closed (eligible=False).
    """
    bubble = find_latest_bubble(img)
    if bubble is None:
        return {"eligible": False, "direction": None, "bubble": None, "message": "", "reason": "no_message_bubble", "fingerprint": ""}
    fingerprint = bubble_fingerprint(img, bubble)
    if bubble["direction"] != "incoming":
        return {"eligible": False, "direction": "outgoing", "bubble": bubble, "message": "", "reason": "outgoing_bubble", "fingerprint": fingerprint}
    if ocr_fn is None:
        return {"eligible": False, "direction": "incoming", "bubble": bubble, "message": "", "reason": "ocr_unavailable", "fingerprint": fingerprint}
    crop = crop_bubble_for_ocr(img, bubble)
    try:
        raw = ocr_fn(crop)
        message = normalize_ocr(raw if isinstance(raw, str) else str(raw or ""))
    except Exception as exc:  # OCR must never crash the watch loop
        return {"eligible": False, "direction": "incoming", "bubble": bubble, "message": "", "reason": "ocr_error: %s" % exc, "fingerprint": fingerprint}
    if not message or message.startswith("OCR-ERR"):
        return {"eligible": False, "direction": "incoming", "bubble": bubble, "message": "", "reason": "ocr_empty", "fingerprint": fingerprint}
    if not starts_with_wake_word(message, wake_word):
        return {"eligible": False, "direction": "incoming", "bubble": bubble, "message": message, "reason": "missing_wake_word", "fingerprint": fingerprint}
    return {"eligible": True, "direction": "incoming", "bubble": bubble, "message": message, "reason": "wake_word", "fingerprint": fingerprint}
