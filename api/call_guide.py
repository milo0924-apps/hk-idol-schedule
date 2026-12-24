"""Vercel Python Serverless Function: GET /api/call_guide"""

import json
import os
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _call_parser import get_call_tab_content, get_call_tabs


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        mode = qs.get("mode", [""])[0]
        gid = qs.get("gid", [""])[0]
        name = qs.get("name", [""])[0]
        refresh = qs.get("refresh", ["0"])[0] == "1"

        try:
            if mode == "tabs" or not gid:
                data = {"tabs": get_call_tabs(force_refresh=refresh)}
            else:
                data = get_call_tab_content(gid=gid, tab_name=name, force_refresh=refresh)

            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            if refresh:
                self.send_header("Cache-Control", "no-store")
            else:
                self.send_header("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1800")
            self.end_headers()
            self.wfile.write(body)
        except Exception as e:
            body = json.dumps({"error": str(e)}, ensure_ascii=False).encode("utf-8")
            self.send_response(502)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)
