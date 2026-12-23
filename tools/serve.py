"""Serve the NewBurn demo on loopback only, using the Python standard library."""
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread


def main():
    root = Path(__file__).resolve().parents[1]
    handler = partial(SimpleHTTPRequestHandler, directory=str(root))
    try:
        server = ThreadingHTTPServer(('127.0.0.1', 8000), handler)
    except OSError as error:
        raise SystemExit(f'无法监听 127.0.0.1:8000，请检查端口占用：{error}')

    with server:
        url = 'http://127.0.0.1:8000/index.html'
        print(f'本地服务已启动，若浏览器未打开请访问 {url}', flush=True)
        # The constructor has already bound the socket and called listen().
        Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
