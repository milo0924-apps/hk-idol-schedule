#!/usr/bin/env python3
"""
HK Underground Idol Schedule - Local Proxy & Web Preview Server
Reuses the exact same parser as Vercel Serverless Functions (api/_sheet_parser.py).
"""

import json
import os
import sys
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(BASE_DIR, "api"))
from _sheet_parser import get_sheet, get_tabs


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        refresh = qs.get("refresh", ["0"])[0] == "1"

        if parsed.path == "/api/tabs":
            try:
                self.send_json({"tabs": get_tabs(force_refresh=refresh)})
            except Exception as e:
                self.send_json({"error": str(e)}, status=502)
            return

        if parsed.path == "/api/sheet":
            gid = qs.get("gid", [""])[0]
            name = qs.get("name", [""])[0]
            if not gid:
                self.send_json({"error": "missing gid"}, status=400)
                return
            try:
                self.send_json(get_sheet(gid, sheet_name=name, force_refresh=refresh))
            except Exception as e:
                self.send_json({"error": str(e)}, status=502)
            return

        return super().do_GET()

    def log_message(self, format, *args):
        sys.stdout.write(f"[HK-Idol-Web] {format % args}\n")
        sys.stdout.flush()


def generate_snapshot():
    tabs = get_tabs(force_refresh=True)
    target_tabs = [t for t in tabs if (t["year"], t["month"]) in ((2026, 12), (2027, 1), (2027, 2))]
    if not target_tabs:
        target_tabs = tabs[-3:]
    sheets = {}
    for t in target_tabs:
        sheets[t["gid"]] = get_sheet(t["gid"], sheet_name=t["name"], force_refresh=True)
    snap = {"tabs": tabs, "sheets": sheets, "generatedAt": int(time.time() * 1000)}
    out_path = os.path.join(BASE_DIR, "data_snapshot.js")
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("window.__HK_IDOL_SNAPSHOT__ = ")
        json.dump(snap, f, ensure_ascii=False)
        f.write(";\n")
    print(f"Snapshot written to {out_path} ({len(tabs)} tabs, {sum(len(s['events']) for s in sheets.values())} events)")


if __name__ == "__main__":
    if "--snapshot" in sys.argv:
        generate_snapshot()
        sys.exit(0)
    port = int(os.environ.get("PORT", "8765"))
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"HK Underground Idol Schedule Web Preview running at http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
