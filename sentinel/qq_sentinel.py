# -*- coding: utf-8 -*-
"""QQ 哨兵：后台监视 QQ 窗口里打开着的聊天（默认「我的手机」），只唤醒以 sys 开头的来信。

工作方式（纯本地、空闲不花模型 token）：
  每 POLL 秒用 PrintWindow 抓一次 QQ 窗口 → 裁出右侧聊天区域 → 与基线做像素差分
  → 没变化：啥也不干
  → 有变化：只看聊天区最底部的最新气泡：
      右侧（DSH 自己发到 QQ 的回复）→ 忽略，不 OCR、不进 inbox（即使正文写了 sys）
      左侧（手机来信）→ 只 OCR 最新气泡；文字以 sys 开头才追加到 inbox.jsonl 唤醒 DSH
      其它变化 → 只追加到 ignored.jsonl，不唤醒

唤醒词默认 sys（不区分大小写）。OCR 失败或识别不到文字时保守忽略，不冒险误唤醒。

inbox.jsonl 由 DSH Host 插件 @local/qq-sentinel-bridge 轮询；这里只负责写本地文件，
不碰网络、不修改 QQ。每条新记录带 event_id / conversation / full 字段：
  conversation 标明当前监控的会话（QQ 必须保持打开「我的手机」）；
  event_id 供插件去重；ocr 是最新来信气泡的识别文本；权威内容仍是 shot 截图。

用法:
  python tools/qq_sentinel.py --shot tmp/qq_sentinel/test.png   # 只抓一张图（调试）
  python tools/qq_sentinel.py                                  # 常驻监视
"""
import ctypes, ctypes.wintypes as wt, json, os, subprocess, sys, time, uuid
from PIL import Image
import numpy as np
from qq_sentinel_filter import classify_latest, WAKE_WORD

HERE = os.path.dirname(os.path.abspath(__file__))
# 默认根目录 = 脚本所在目录的上一级（tools/ → 工作区）；随插件分发的副本由 Host
# 用 QQ_SENTINEL_WORKSPACE / QQ_SENTINEL_OUT 环境变量指定外部工作区和数据目录。
ROOT = os.path.abspath(os.environ.get("QQ_SENTINEL_WORKSPACE") or os.path.dirname(HERE))
OUT = os.path.abspath(os.environ.get("QQ_SENTINEL_OUT") or os.path.join(ROOT, "tmp", "qq_sentinel"))
OCR_PS1 = os.path.join(HERE, "winocr.ps1")
POLL = 2.0
TARGET_CHAT = "我的手机"
IGNORED = os.path.join(OUT, "ignored.jsonl")
# 开关（默认关）：QQ 被最小化时，哨兵后台把窗口还原出来（不抢焦点）。设环境变量 QQ_SENTINEL_AUTO_RESTORE=1 可开启。
AUTO_RESTORE = os.environ.get("QQ_SENTINEL_AUTO_RESTORE", "0") == "1"
user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG),
                ("biPlanes", wt.WORD), ("biBitCount", wt.WORD), ("biCompression", wt.DWORD),
                ("biSizeImage", wt.DWORD), ("biXPelsPerMeter", wt.LONG), ("biYPelsPerMeter", wt.LONG),
                ("biClrUsed", wt.DWORD), ("biClrImportant", wt.DWORD)]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", wt.DWORD * 3)]


try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)   # 让 GetWindowRect 拿到真实像素（否则缩放后会漏掉底部）
except Exception:
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def find_qq():
    """枚举顶层窗口，找 QQ 主窗口（标题 QQ；优先可见窗口里面积最大的那个，最小化时也认得它）。"""
    found = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, wt.HWND, wt.LPARAM)
    def cb(h, l):
        n = user32.GetWindowTextLengthW(h)
        if n:
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(h, buf, n + 1)
            if buf.value == "QQ" and user32.IsWindowVisible(h):
                r = wt.RECT(); user32.GetWindowRect(h, ctypes.byref(r))
                area = (r.right - r.left) * (r.bottom - r.top)
                # 未最小化的优先；同为最小化/正常时取面积最大的
                found.append((1 if user32.IsIconic(h) else 0, -area, h))
        return True

    user32.EnumWindows(cb, 0)
    found.sort()
    return found[0][2] if found else None


def capture(hwnd):
    r = wt.RECT(); user32.GetWindowRect(hwnd, ctypes.byref(r))
    w, h = r.right - r.left, r.bottom - r.top
    hdc = user32.GetWindowDC(hwnd)
    mdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mdc, bmp)
    ok = user32.PrintWindow(hwnd, mdc, 2)   # PW_RENDERFULLCONTENT
    bi = BITMAPINFO()
    bi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.bmiHeader.biWidth = w
    bi.bmiHeader.biHeight = -h
    bi.bmiHeader.biPlanes = 1
    bi.bmiHeader.biBitCount = 32
    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mdc, bmp, 0, h, buf, ctypes.byref(bi), 0)
    gdi32.DeleteObject(bmp); gdi32.DeleteDC(mdc); user32.ReleaseDC(hwnd, hdc)
    img = Image.frombuffer("RGB", (w, h), buf, "raw", "BGRX", 0, 1)
    return img, ok


def crop_chat(img):
    w, h = img.size
    return img.crop((int(w * 0.19), int(h * 0.04), w, int(h * 0.79)))


def ocr(path):
    try:
        p = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", OCR_PS1, path],
                           capture_output=True, timeout=120)
        s = p.stdout.decode("utf-8", "ignore").strip()
        return "\n".join(l for l in s.splitlines() if not l.startswith("lang:")).strip()
    except Exception as e:
        return "OCR-ERR " + str(e)


def append_jsonl(path, record):
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")


def load_runtime_settings():
    """Host 写 bridge-target.json；哨兵每次变化重新读取，改唤醒词/QQ对话无需重启。"""
    settings = {"wakeWord": WAKE_WORD, "qqConversation": TARGET_CHAT}
    try:
        with open(os.path.join(OUT, "bridge-target.json"), "r", encoding="utf-8") as f:
            data = json.load(f)
        wake = str(data.get("wakeWord") or "").strip()
        chat = str(data.get("qqConversation") or "").strip()
        if wake:
            settings["wakeWord"] = wake
        if chat:
            settings["qqConversation"] = chat
    except Exception:
        pass
    return settings


def normalize_chat_title(text):
    return "".join(str(text or "").split()).casefold()


def chat_titles_match(observed, target):
    a, b = normalize_chat_title(observed), normalize_chat_title(target)
    if a == b:
        return True
    # OCR 可能在标题尾部多认一个图标/字母（如 "同学Au" vs "同学A"）。
    return len(a) >= 2 and len(b) >= 2 and abs(len(a) - len(b)) <= 1 and (a.startswith(b) or b.startswith(a))


def read_chat_title(changed_img):
    """OCR 聊天区左上角标题，用于确认当前打开的 QQ 对话就是要接收信号的对话。"""
    try:
        w, h = changed_img.size
        crop = changed_img.crop((0, 0, min(w, 360), min(h, 75)))
        crop = crop.resize((crop.width * 3, crop.height * 3), Image.Resampling.LANCZOS)
        canvas = Image.new("RGB", (crop.width + 40, crop.height + 40), (245, 245, 245))
        canvas.paste(crop, (20, 20))
        path = os.path.join(OUT, "_title_%d.png" % os.getpid())
        canvas.save(path)
        text = ocr(path)
        remove_quietly(path)
        return normalize_chat_title(text)
    except Exception:
        return ""


def remove_quietly(path):
    try:
        os.remove(path)
        return True
    except FileNotFoundError:
        return False
    except Exception as e:
        print("WARN cannot delete %s: %s" % (path, e), flush=True)
        return False


def cleanup_old_screenshots():
    """启动时清掉以前积累的哨兵截图（只碰本哨兵生成的 shot/full/临时气泡图）。"""
    removed = 0
    try:
        names = os.listdir(OUT)
    except OSError:
        return 0
    for name in names:
        if not name.lower().endswith(".png"):
            continue
        if (name.startswith("shot_20") or name.startswith("full_20")
                or name.startswith("_latest_bubble_") or name == "_ocr_failed_last.png"):
            if remove_quietly(os.path.join(OUT, name)):
                removed += 1
    return removed


MAX_KEPT_WAKE_SHOTS = 2
DEDUPE_TTL_SECONDS = 600


def handle_change(img, changed_px, kept_wake_shots, seen_bubbles=None, settings=None):
    """分类一次画面变化；只有需要唤醒的 sys 来信才保留一张截图。"""
    if settings is None:
        settings = load_runtime_settings()
    wake_word = settings.get("wakeWord") or WAKE_WORD
    target_chat = settings.get("qqConversation") or ""
    ts = time.strftime("%Y%m%d_%H%M%S")
    chat_img = crop_chat(img)
    bubble_path = os.path.join(OUT, "_latest_bubble_%d.png" % os.getpid())

    def ocr_crop(crop_img):
        crop_img.save(bubble_path)
        return ocr(bubble_path)

    verdict = classify_latest(chat_img, ocr_crop, wake_word)
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    message = verdict.get("message") or ""
    ocr_succeeded = bool(message)
    if ocr_succeeded:
        # OCR 已读到文字：读取用的气泡临时图立即删掉。
        remove_quietly(bubble_path)
        remove_quietly(os.path.join(OUT, "_ocr_failed_last.png"))
    if verdict.get("eligible") and target_chat:
        observed = normalize_chat_title(read_chat_title(chat_img))
        verdict["chat_title"] = observed
        if not observed:
            verdict = dict(verdict)
            verdict.update(eligible=False, reason="chat_title_unreadable")
        elif not chat_titles_match(observed, target_chat):
            verdict = dict(verdict)
            verdict.update(eligible=False, reason="wrong_chat")
    if verdict.get("eligible") and isinstance(seen_bubbles, dict):
        now_epoch = time.time()
        for key in [k for k, seen_at in seen_bubbles.items() if now_epoch - seen_at > DEDUPE_TTL_SECONDS]:
            del seen_bubbles[key]
        fingerprint = verdict.get("fingerprint") or ""
        if fingerprint and fingerprint in seen_bubbles:
            verdict = dict(verdict)
            verdict.update(eligible=False, reason="duplicate_message")
        elif fingerprint:
            seen_bubbles[fingerprint] = now_epoch
    if verdict["eligible"]:
        # sys 唤醒仍需要给主会话看图：只保留这一张聊天区截图，不存 full 副本。
        shot_path = os.path.join(OUT, "shot_%s.png" % ts)
        chat_img.save(shot_path)
        entry = {
            "event_id": uuid.uuid4().hex,
            "ts": now,
            "conversation": target_chat or TARGET_CHAT,
            "changed_px": int(changed_px),
            "shot": shot_path,
            "ocr": message,
            "chat_title": verdict.get("chat_title") or target_chat,
        }
        append_jsonl(os.path.join(OUT, "inbox.jsonl"), entry)
        kept_wake_shots.append(shot_path)
        while len(kept_wake_shots) > MAX_KEPT_WAKE_SHOTS:
            remove_quietly(kept_wake_shots.pop(0))
        print("NEW", ts, changed_px, repr(message[:60]), flush=True)
    else:
        record = {
            "ts": now,
            "reason": verdict.get("reason", "ignored"),
            "direction": verdict.get("direction"),
            "changed_px": int(changed_px),
            "ocr": message,
        }
        # OCR 失败（不是非 sys 的识别成功）只留一张固定名字的调试图（下次失败覆盖、
        # 下次 OCR 成功或哨兵启动时删除）；成功识别的非指令消息和右侧回复都不落盘。
        if not ocr_succeeded and verdict.get("reason") not in ("outgoing_bubble", "no_message_bubble"):
            failed_path = os.path.join(OUT, "_ocr_failed_last.png")
            chat_img.save(failed_path)
            record["shot"] = failed_path
        append_jsonl(IGNORED, record)
        print("IGNORED", ts, verdict.get("reason"), repr(message[:60]), flush=True)
    return verdict


def main():
    os.makedirs(OUT, exist_ok=True)
    mode_shot = "--shot" in sys.argv
    hwnd = find_qq()
    if not hwnd:
        print("NO-QQ-WINDOW"); return 1
    if mode_shot:
        img, ok = capture(hwnd)
        dst = sys.argv[sys.argv.index("--shot") + 1]
        img.save(dst); print("saved", dst, img.size, "ok=", ok); return 0
    if "--title" in sys.argv:
        img, ok = capture(hwnd)
        title = read_chat_title(crop_chat(img))
        print(json.dumps({"ok": bool(title), "title": title}, ensure_ascii=True), flush=True)
        return 0 if title else 2

    # 常驻
    print("sentinel watching hwnd", hwnd)
    removed = cleanup_old_screenshots()
    if removed:
        print("cleanup removed", removed, "old screenshot(s)", flush=True)
    kept_wake_shots = []
    seen_bubbles = {}
    base = None
    while True:
        try:
            if not user32.IsWindow(hwnd):
                hwnd = find_qq()
                base = None
                if not hwnd:
                    time.sleep(POLL)
                    continue
            img, ok = capture(hwnd)
            if img.width < 1000 or img.height < 600:
                # QQ 被最小化/隐藏：截到的是几十像素的碎片，丢掉基线不报警；恢复后重新取基线
                if base is not None:
                    print("window hidden/minimized -> skip", img.size, flush=True)
                base = None
                if AUTO_RESTORE and user32.IsIconic(hwnd):
                    # SW_SHOWNOACTIVATE=4：后台还原到原来的大小和位置，不激活、不抢焦点
                    user32.ShowWindow(hwnd, 4)
                    print("auto-restore: minimized QQ restored in background (SW_SHOWNOACTIVATE)", flush=True)
                time.sleep(POLL)
                continue
            chat = crop_chat(img).convert("L").resize((420, 300))
            a = np.asarray(chat, dtype=np.int16)
            if base is None:
                base = a
                print("baseline set", flush=True)
            else:
                d = (np.abs(a - base) > 25).sum()
                if d > 180:
                    time.sleep(1.2)           # 等界面渲染稳定
                    img, ok = capture(hwnd)
                    a2 = np.asarray(crop_chat(img).convert("L").resize((420, 300)), dtype=np.int16)
                    handle_change(img, d, kept_wake_shots, seen_bubbles)
                    base = a2
                else:
                    base = a
            time.sleep(POLL)
        except Exception as e:
            print("ERR", e, flush=True)
            time.sleep(POLL)


if __name__ == "__main__":
    sys.exit(main())
