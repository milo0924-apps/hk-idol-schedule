"""Vercel Python Serverless Function: GET /api/sheet?gid=...&name=..."""

import json
import os
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _sheet_parser import get_sheet


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        gid = qs.get("gid", [""])[0]
        name = qs.get("name", [""])[0]
        refresh = qs.get("refresh", ["0"])[0] == "1"

        if not gid:
            body = json.dumps({"error": "missing gid"}).encode("utf-8")
            self.send_response(400)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)
            return

        try:
            data = get_sheet(gid, sheet_name=name, force_refresh=refresh)
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            if refresh:
                self.send_header("Cache-Control", "no-store")
            else:
                self.send_header("Cache-Control", "public, s-maxage=180, stale-while-revalidate=600")
            self.end_headers()
            self.wfile.write(body)
        except Exception as e:
            body = json.dumps({"error": str(e)}, ensure_ascii=False).encode("utf-8")
            self.send_response(502)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)
