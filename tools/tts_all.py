"""按 docs/copy-deck.md 的 TTS 参数批量重生成五条指令音频。

用法：python tools/tts_all.py
依赖：pip install edge-tts；ffmpeg（转 44.1kHz/16bit/单声道 WAV 与 192k MP3）
输出：data/prompts.json 里 audio 指定的 MP3 路径及同名 WAV（覆盖旧文件）。
改文案重生成时请先把 audio 的文件名版本号 +1（如 _v2 → _v3），
否则浏览器会按旧 URL 缓存旧音频，出现「字幕变了、声音没变」。
"""
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile

try:
    import edge_tts
except ImportError:
    sys.exit("缺少 edge-tts，请先执行：python -m pip install edge-tts")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROMPTS = os.path.join(ROOT, "data", "prompts.json")
AUDIO_DIR = os.path.join(ROOT, "assets", "audio")

VOICE = "zh-CN-XiaoxiaoNeural"
# 与 docs/copy-deck.md 第二节保持一致
PARAMS = {
    "warn_oil":    {"rate": "+8%",  "volume": "+10%"},
    "false_alarm": {"rate": "+5%",  "volume": "+0%"},
    "confirm_oil": {"rate": "+12%", "volume": "+10%"},
    "evac_now":    {"rate": "+16%", "volume": "+15%"},
    "fault_sys":   {"rate": "+6%",  "volume": "+0%"},
}


async def synth(text, out, rate, volume):
    await edge_tts.Communicate(text, VOICE, rate=rate, volume=volume).save(out)


def duration(path):
    try:
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", path],
            capture_output=True, text=True, check=True)
        return float(r.stdout.strip())
    except Exception:
        return None


def main():
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        sys.exit("找不到 ffmpeg，无法转换 WAV/MP3")
    with open(PROMPTS, encoding="utf-8") as f:
        prompts = json.load(f)
    tmp = tempfile.mkdtemp(prefix="newburn_tts_")
    os.makedirs(AUDIO_DIR, exist_ok=True)
    for p in prompts:
        pid = p["id"]
        if pid not in PARAMS:
            print("跳过（无 TTS 参数）：", pid)
            continue
        text = p["text"]
        prm = PARAMS[pid]
        raw = os.path.join(tmp, pid + ".mp3")
        asyncio.run(synth(text, raw, prm["rate"], prm["volume"]))
        mp3 = os.path.join(ROOT, p["audio"])
        wav = os.path.splitext(mp3)[0] + ".wav"
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", raw,
                        "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", wav], check=True)
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", raw,
                        "-ar", "44100", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "192k", mp3], check=True)
        d = duration(wav)
        print(f"{pid}: {text}  ->  {d:.2f}s" if d else f"{pid}: {text}")
    print("完成。请同步 data/matrix-v0.2.csv 的时长列。")


if __name__ == "__main__":
    main()