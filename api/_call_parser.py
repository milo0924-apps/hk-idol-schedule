"""Shared zero-dependency parser for the HK Underground Idol Call Guide Google Sheet."""

import hashlib
import html.parser
import re
import time
import urllib.parse
import urllib.request

CALL_SHEET_ID = "10_KclF6WjViv94ouhYfsReelA-WRf2zv5joEZ6FUc3I"
CALL_SHEET_WEB_URL = f"https://docs.google.com/spreadsheets/u/0/d/{CALL_SHEET_ID}/htmlview"
USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 14; SM-F9560) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
)

CACHE_TTL = 600  # 10 minutes
_tabs_cache = {"ts": 0, "data": None}
_tab_data_cache = {}  # gid -> {"ts": ..., "data": ...}

TAB_META_RE = re.compile(r'name:\s*"([^"]+)",\s*pageUrl:\s*"([^"]+)",\s*gid:\s*"([^"]+)"')
BARS_RE = re.compile(r"[（(]\s*([0-9０-９\.．・,、]+)\s*小節\s*[）)]")


def fetch_url(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read().decode("utf-8", errors="replace")


def unwrap_google_url(raw: str) -> str:
    if not raw:
        return ""
    if "google.com/url?" in raw:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(raw).query)
        if "q" in qs and qs["q"]:
            return qs["q"][0]
    return raw


class GridParser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.raw_rows = []
        self.row = None
        self.cell = None
        self.in_td = False
        self.in_tbody = False

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "tbody":
            self.in_tbody = True
        elif tag == "tr" and self.in_tbody:
            self.row = []
        elif tag == "td" and self.row is not None:
            self.in_td = True
            self.cell = {
                "text": "",
                "links": [],
                "colspan": int(d.get("colspan", 1)),
                "rowspan": int(d.get("rowspan", 1)),
            }
        elif tag == "br" and self.in_td:
            self.cell["text"] += "\n"
        elif tag == "a" and self.in_td and "href" in d:
            u = unwrap_google_url(d["href"])
            if u and u not in self.cell["links"]:
                self.cell["links"].append(u)

    def handle_data(self, data):
        if self.in_td:
            self.cell["text"] += data

    def handle_endtag(self, tag):
        if tag == "tbody":
            self.in_tbody = False
        elif tag == "td" and self.in_td:
            lines = [ln.strip() for ln in self.cell["text"].replace("\u200b", "").splitlines()]
            self.cell["text"] = "\n".join(lines).strip()
            self.row.append(self.cell)
            self.in_td = False
        elif tag == "tr" and self.row is not None:
            self.raw_rows.append(self.row)
            self.row = None


def build_grid(html_str: str):
    p = GridParser()
    p.feed(html_str)
    grid = []
    pending_spans = {}
    for r_idx, raw_r in enumerate(p.raw_rows):
        row_out = []
        c_idx = 0
        raw_iter = iter(raw_r)
        while True:
            while (r_idx, c_idx) in pending_spans:
                row_out.append({"text": "", "links": [], "colspan": 1, "is_span_cont": True})
                c_idx += 1
            try:
                cell = next(raw_iter)
            except StopIteration:
                break
            cs = max(1, cell["colspan"])
            rs = max(1, cell["rowspan"])
            row_out.append(cell)
            for dr in range(rs):
                for dc in range(cs):
                    if dr == 0 and dc == 0:
                        continue
                    if dr == 0:
                        row_out.append({"text": "", "links": [], "colspan": 1, "is_span_cont": True})
                    else:
                        pending_spans[(r_idx + dr, c_idx + dc)] = True
            c_idx += cs
        if any(c["text"] or c["links"] for c in row_out):
            grid.append(row_out)
    return grid


def is_chant_body(text: str) -> bool:
    if not text:
        return False
    lines = [l for l in text.splitlines() if l.strip()]
    return len(lines) >= 2 or len(text) >= 48 or ("！" in text and "\n" in text)


def extract_bars(text: str):
    m = BARS_RE.search(text or "")
    if not m:
        return None
    return f"{m.group(1)}小節"


def make_id(prefix: str, key: str) -> str:
    return hashlib.md5(f"{prefix}|{key}".encode("utf-8")).hexdigest()[:14]


def classify_link(url: str, fallback_label: str = "參考連結"):
    low = (url or "").lower()
    if "youtube.com" in low or "youtu.be" in low:
        return {"label": "▶ YouTube 影片", "url": url}
    if "x.com/" in low or "twitter.com/" in low:
        return {"label": "▶ X 示範影片", "url": url}
    if "instagram.com" in low:
        return {"label": "🔗 Instagram", "url": url}
    return {"label": fallback_label, "url": url}


def get_call_tabs(force_refresh=False):
    now = time.time()
    if not force_refresh and _tabs_cache["data"] and now - _tabs_cache["ts"] < CACHE_TTL:
        return _tabs_cache["data"]

    hv = fetch_url(CALL_SHEET_WEB_URL)
    tabs = []
    seen = set()
    for name, _, gid in TAB_META_RE.findall(hv):
        clean = name.strip()
        if not clean or gid in seen or clean == "参考":
            continue
        seen.add(gid)
        tabs.append({"name": clean, "gid": gid})
    _tabs_cache["ts"] = now
    _tabs_cache["data"] = tabs
    return tabs


def get_call_tab_content(gid: str, tab_name: str = "", force_refresh=False):
    now = time.time()
    cached = _tab_data_cache.get(gid)
    if not force_refresh and cached and now - cached["ts"] < CACHE_TTL:
        return cached["data"]

    raw_html = fetch_url(
        f"https://docs.google.com/spreadsheets/d/{CALL_SHEET_ID}/htmlview/sheet?headers=true&gid={gid}"
    )
    grid = build_grid(raw_html)
    name = tab_name or gid

    if name == "とは？":
        result = parse_intro_tab(gid, name, grid)
    elif name == "小節":
        result = parse_bars_tab(gid, name, grid)
    elif name == "特殊":
        result = parse_special_tab(gid, name, grid)
    else:
        result = parse_chant_cards_tab(gid, name, grid)

    result["sheetUrl"] = CALL_SHEET_WEB_URL
    result["fetchedAt"] = int(now * 1000)
    _tab_data_cache[gid] = {"ts": now, "data": result}
    return result


def parse_intro_tab(gid: str, name: str, grid):
    sections = []
    cur_title = "コールとは？（打CALL入門）"
    cur_lines = []
    cur_links = []

    def flush():
        if cur_lines or cur_links:
            sections.append(
                {
                    "name": cur_title,
                    "items": [
                        {
                            "id": make_id(gid, cur_title),
                            "title": cur_title,
                            "subtitle": "",
                            "bars": None,
                            "body": "\n".join(cur_lines),
                            "links": [classify_link(u) for u in cur_links],
                        }
                    ],
                }
            )

    for row in grid:
        texts = [c["text"] for c in row if c["text"]]
        links = []
        for c in row:
            for u in c["links"]:
                if u not in links:
                    links.append(u)
        if not texts and not links:
            continue
        joined = " ｜ ".join(texts)
        # Detect major headings (short single-cell title with ？ or 構成 or 大標題 keywords)
        if len(texts) == 1 and len(texts[0]) <= 22 and (
            texts[0].endswith("？")
            or "構成" in texts[0]
            or "用語" in texts[0]
            or "マナー" in texts[0]
            or "基本" in texts[0]
            or "注意事項" in texts[0]
            or "應援" in texts[0]
        ):
            if cur_lines or cur_links:
                flush()
                cur_lines = []
                cur_links = []
            cur_title = texts[0]
        else:
            cur_lines.append(joined)
            for u in links:
                if u not in cur_links:
                    cur_links.append(u)

    flush()
    return {"gid": gid, "name": name, "mode": "guide", "sections": sections, "barEntries": []}


def parse_bars_tab(gid: str, name: str, grid):
    entries = []
    for idx, row in enumerate(grid[1:]):
        if len(row) > 2 and row[1]["text"] and row[2]["text"]:
            entries.append(
                {
                    "id": make_id(gid, f"MIX|{idx}|{row[1]['text']}"),
                    "category": "MIX",
                    "name": row[1]["text"],
                    "bars": row[2]["text"].replace("．", ".").strip(),
                }
            )
        if len(row) > 5 and row[4]["text"] and row[5]["text"]:
            entries.append(
                {
                    "id": make_id(gid, f"口上|{idx}|{row[4]['text']}"),
                    "category": "口上",
                    "name": row[4]["text"],
                    "bars": row[5]["text"].replace("．", ".").strip(),
                }
            )
    return {"gid": gid, "name": name, "mode": "bars", "sections": [], "barEntries": entries}


def parse_special_tab(gid: str, name: str, grid):
    sections_map = {}
    cur_group = "特殊專曲打CALL"
    i = 0
    while i < len(grid):
        row = grid[i]
        nonempty = [(c_i, c) for c_i, c in enumerate(row) if c["text"]]
        if len(nonempty) == 1 and nonempty[0][1]["colspan"] >= 2 and not is_chant_body(nonempty[0][1]["text"]):
            cur_group = nonempty[0][1]["text"]
            i += 1
            continue
        if i + 1 < len(grid):
            nxt = grid[i + 1]
            found = False
            for c_i in range(0, len(row) - 1, 2):
                song_c = row[c_i]
                part_c = row[c_i + 1]
                body_c = nxt[c_i + 1] if c_i + 1 < len(nxt) else None
                if (song_c["text"] or part_c["text"]) and body_c and body_c["text"]:
                    found = True
                    song_title = song_c["text"] or part_c["text"]
                    part_label = part_c["text"] if song_c["text"] else ""
                    links = []
                    for u in song_c["links"]:
                        links.append({"label": "🎵 原曲 / MV", "url": u})
                    for u in part_c["links"] + body_c["links"]:
                        if not any(l["url"] == u for l in links):
                            links.append(classify_link(u, "▶ 示範影片"))
                    item = {
                        "id": make_id(gid, f"{cur_group}|{song_title}|{part_label}|{i}|{c_i}"),
                        "title": song_title,
                        "subtitle": part_label,
                        "bars": extract_bars(part_label or body_c["text"]),
                        "body": body_c["text"],
                        "links": links,
                    }
                    sections_map.setdefault(cur_group, []).append(item)
            if found:
                i += 2
                continue
        i += 1

    sections = [{"name": k, "items": v} for k, v in sections_map.items()]
    return {"gid": gid, "name": name, "mode": "cards", "sections": sections, "barEntries": []}


def parse_chant_cards_tab(gid: str, name: str, grid):
    sections_map = {}
    cur_sec = name
    i = 0
    while i < len(grid):
        row = grid[i]
        nonempty = [(c_i, c) for c_i, c in enumerate(row) if c["text"]]
        if not nonempty:
            i += 1
            continue

        # Detect Section Banner row:
        # 1) Single short non-body cell whose next row either has NO aligned body OR has 2+ chant cards (like コール -> 発動 / 推しメンコール)
        if len(nonempty) == 1:
            c_i, cell = nonempty[0]
            nxt = grid[i + 1] if i + 1 < len(grid) else []
            nxt_bodies = [c for c in nxt if is_chant_body(c["text"])]
            has_single_aligned_body = (
                c_i < len(nxt) and is_chant_body(nxt[c_i]["text"]) and len(nxt_bodies) == 1
            )
            if not is_chant_body(cell["text"]) and not has_single_aligned_body:
                cur_sec = cell["text"]
                i += 1
                continue

        # Title row + Body row aligned by column index
        if i + 1 < len(grid):
            nxt = grid[i + 1]
            aligned = []
            for c_i, cell in nonempty:
                if not is_chant_body(cell["text"]) and c_i < len(nxt) and is_chant_body(nxt[c_i]["text"]):
                    raw_links = []
                    for u in cell["links"] + nxt[c_i]["links"]:
                        if u not in raw_links:
                            raw_links.append(u)
                    aligned.append(
                        {
                            "id": make_id(gid, f"{cur_sec}|{cell['text']}|{i}|{c_i}"),
                            "title": cell["text"].replace("\n", " "),
                            "subtitle": "",
                            "bars": extract_bars(cell["text"]),
                            "body": nxt[c_i]["text"],
                            "links": [classify_link(u) for u in raw_links],
                        }
                    )
            if aligned:
                sections_map.setdefault(cur_sec, []).extend(aligned)
                i += 2
                continue

        # Direct chant body cells (e.g. コール tab cards without separate title row)
        direct = []
        for c_i, cell in nonempty:
            if is_chant_body(cell["text"]):
                first_line = cell["text"].splitlines()[0][:36]
                direct.append(
                    {
                        "id": make_id(gid, f"{cur_sec}|{first_line}|{i}|{c_i}"),
                        "title": first_line,
                        "subtitle": "",
                        "bars": extract_bars(cell["text"]),
                        "body": cell["text"],
                        "links": [classify_link(u) for u in cell["links"]],
                    }
                )
        if direct:
            sections_map.setdefault(cur_sec, []).extend(direct)
        i += 1

    sections = [{"name": k, "items": v} for k, v in sections_map.items()]
    return {"gid": gid, "name": name, "mode": "cards", "sections": sections, "barEntries": []}
