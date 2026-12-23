import asyncio, sys
import edge_tts

async def main():
    text = sys.argv[1]
    out = sys.argv[2]
    rate = sys.argv[3] if len(sys.argv) > 3 else "+0%"
    vol = sys.argv[4] if len(sys.argv) > 4 else "+0%"
    voice = sys.argv[5] if len(sys.argv) > 5 else "zh-CN-XiaoxiaoNeural"
    c = edge_tts.Communicate(text, voice, rate=rate, volume=vol)
    await c.save(out)

asyncio.run(main())