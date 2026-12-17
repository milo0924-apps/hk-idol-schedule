"""Shared zero-dependency Google Sheets HTML parser for both Vercel & local preview."""

import hashlib
import html.parser
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, date

SHEET_ID = "124KHNGD3_NdBXI7FN3goQmqD3f7hMtzCtISWgrjePJY"
SPREADSHEET_WEB_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit?gid=2049754819#gid=2049754819"
USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 14; SM-F9560) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
)

CACHE_TTL = 180  # 3 minutes in-memory cache
_tabs_cache = {"ts": 0, "data": None}
_sheet_cache = {}  # gid -> {"ts": ..., "data": ...}

MONTH_TAB_RE = re.compile(r"^(\d{4})年(\d{1,2})月$")
TAB_META_RE = re.compile(r'name:\s*"([^"]+)",\s*pageUrl:\s*"([^"]+)",\s*gid:\s*"([^"]+)"')
STRIKE_CSS_RE = re.compile(r"\.(s\d+)\s*\{[^}]*text-decoration[^}]*line-through")
DATE_RE = re.compile(r"^(\d{1,2})/(\d{1,2})/(\d{4})(?:\s*(.*))?$")
OPEN_TIME_RE = re.compile(r"OPEN\s*[:：]?\s*(\d{1,2}:\d{2})", re.I)
START_TIME_RE = re.compile(r"START\s*[:：]?\s*(\d{1,2}:\d{2})", re.I)
ANY_TIME_RE = re.compile(r"(\d{1,2}:\d{2})")
PERFORMER_PREFIX_RE = re.compile(
    r"^(special\s+guest|guest|guests|嘉賓|特別嘉賓|友情出演|主演出演|演出|oa|opening\s+act|mc|host|act)\s*[:：\-]?\s*",
    re.I,
)
PERFORMER_SPLIT_RE = re.compile(r"[/／×|｜、\n]+")

DRINK_LINE_RE = re.compile(r"(飲品[券卷劵]|1\s*drink|1\s*d\b|\$\d+\s*drink|drink\s*fee)", re.I)
DRINK_INC_RE = re.compile(r"(已包括|已包|包含|含)\s*.*?(飲品|1\s*d|drink)", re.I)
EXTRA_FEE_RE = re.compile(r"(平台費|手續費|行政費|另收取|額外收費|另購\s*1\s*drink|另付場地)", re.I)
DISCOUNT_LINE_RE = re.compile(r"(生理女性|女性優惠|優惠|折扣|減\s*\$|將有\s*[-－]\s*\$)", re.I)
GROUP_TICKET_RE = re.compile(r"(二人|雙人|2人|兩人|通票|套票|雙日|2天|兩天|組合門票)")
FREE_RE = re.compile(r"(免費|free\b|\$0\b)", re.I)
PRICE_RE = re.compile(r"([+＋\-－])?\s*(NT\$|HK\$|MOP\$|JPY|¥|\$)\s*([0-9,]+)", re.I)
TIER_PREFIX_RE = re.compile(r"^(s?v?vip|early|normal|door|walk[\s\-]?in|早鳥|普通|一般|現場|當日|全日|優先|標準|公眾|學生|中學生|女性|招待|特典|s\b|a\b|b\b|c\b)", re.I)
CUTOFF_CN_RE = re.compile(
    r"(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(?:(\d{1,2})\s*[:：]\s*(\d{2}))?\s*截止"
)
CUTOFF_SLASH_RE = re.compile(r"(\d{1,2})\s*/\s*(\d{1,2})\s*(?:(\d{1,2})\s*[:：]\s*(\d{2}))?\s*截止")


def fetch_url(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode("utf-8", errors="replace")


def unwrap_google_url(raw: str) -> str:
    if not raw:
        return ""
    if "google.com/url?" in raw:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(raw).query)
        if "q" in qs and qs["q"]:
            return qs["q"][0]
    return raw


def parse_performers(raw: str):
    if not raw or not raw.strip():
        return []
    seen = set()
    out = []
    for part in PERFORMER_SPLIT_RE.split(raw):
        c = PERFORMER_PREFIX_RE.sub("", part.strip()).strip()
        c = c.strip("，,·・-— ")
        if c.startswith("(") and c.endswith(")") and c.count("(") == 1 and c.count(")") == 1:
            c = c[1:-1].strip()
        if c.startswith("（") and c.endswith("）") and c.count("（") == 1 and c.count("）") == 1:
            c = c[1:-1].strip()
        if len(c) >= 2 and c.lower() not in ("tbd", "tba", "待定", "etc", "and more", "and more..."):
            if c not in seen:
                seen.add(c)
                out.append(c)
    return out


def infer_year(cutoff_month: int, event_date_obj):
    ref = event_date_obj or date.today()
    if cutoff_month - ref.month > 4:
        return ref.year - 1
    if ref.month - cutoff_month > 8:
        return ref.year + 1
    return ref.year


def parse_prices(price_raw: str, event_date_obj):
    if not price_raw or not price_raw.strip():
        return {
            "tiers": [],
            "minPriceText": None,
            "minPriceNumeric": None,
            "drinkNote": None,
            "drinkIncluded": False,
        }

    tiers = []
    drink_note = None
    drink_included = False

    for line in [l.strip() for l in price_raw.splitlines() if l.strip()]:
        starts_as_tier = bool(TIER_PREFIX_RE.search(line))
        has_drink = bool(DRINK_LINE_RE.search(line))
        has_extra_fee = bool(EXTRA_FEE_RE.search(line))

        is_drink_only = (
            (has_drink and not (starts_as_tier and not line.startswith(("所有", "以上", "每位", "各部", "入場", "進場", "觀眾", "*", "※"))))
            or line.startswith(("*", "※", "入場時", "進場時", "觀眾入場", "所有門票", "以上所有門票", "以上價錢", "每位入場", "各部進場"))
        )
        if is_drink_only and has_drink:
            if DRINK_INC_RE.search(line):
                drink_included = True
                drink_note = "已包 1D"
            else:
                pm = PRICE_RE.search(line)
                drink_note = f"+${pm.group(3)} 1D" if pm else "需另付 1D"
            tiers.append(
                {
                    "rawLine": line,
                    "label": line,
                    "priceText": drink_note,
                    "numericPrice": None,
                    "cutoffIso": None,
                    "cutoffDisplay": None,
                    "isDrinkFee": True,
                    "isGroupTicket": False,
                }
            )
            continue

        if has_extra_fee and not starts_as_tier:
            pm = PRICE_RE.search(line)
            fee_txt = f"+${pm.group(3)}" if pm else None
            tiers.append(
                {
                    "rawLine": line,
                    "label": line,
                    "priceText": fee_txt,
                    "numericPrice": None,
                    "cutoffIso": None,
                    "cutoffDisplay": None,
                    "isDrinkFee": True,
                    "isGroupTicket": False,
                }
            )
            continue

        cutoff_iso = None
        cutoff_display = None
        cm = CUTOFF_CN_RE.search(line)
        sm = None if cm else CUTOFF_SLASH_RE.search(line)
        if cm:
            yr = int(cm.group(1)) if cm.group(1) else infer_year(int(cm.group(2)), event_date_obj)
            mo, dy = int(cm.group(2)), int(cm.group(3))
            hr = int(cm.group(4)) if cm.group(4) else 23
            mn = int(cm.group(5)) if cm.group(5) else 59
            try:
                dt = datetime(yr, mo, dy, min(hr, 23), min(mn, 59))
                cutoff_iso = dt.strftime("%Y-%m-%dT%H:%M:00")
                tp = f" {hr:02d}:{mn:02d}" if cm.group(4) else ""
                cutoff_display = f"{mo}/{dy}{tp} 截止"
            except ValueError:
                pass
        elif sm:
            mo, dy = int(sm.group(1)), int(sm.group(2))
            yr = infer_year(mo, event_date_obj)
            hr = int(sm.group(3)) if sm.group(3) else 23
            mn = int(sm.group(4)) if sm.group(4) else 59
            try:
                dt = datetime(yr, mo, dy, min(hr, 23), min(mn, 59))
                cutoff_iso = dt.strftime("%Y-%m-%dT%H:%M:00")
                tp = f" {hr:02d}:{mn:02d}" if sm.group(3) else ""
                cutoff_display = f"{mo}/{dy}{tp} 截止"
            except ValueError:
                pass

        pm = PRICE_RE.search(line)
        numeric_price = None
        price_text = None
        if pm:
            sign = pm.group(1) or ""
            is_plus = sign in ("+", "＋")
            is_minus = sign in ("-", "－")
            cur_raw = pm.group(2).upper()
            amt_str = pm.group(3)
            amt = int(amt_str.replace(",", ""))
            if cur_raw.startswith("NT"):
                cur = "NT$"
            elif cur_raw.startswith("MOP"):
                cur = "MOP$"
            elif cur_raw.startswith("HK"):
                cur = "HK$"
            elif cur_raw in ("¥", "JPY"):
                cur = "¥"
            else:
                cur = "$"
            # Distinguish real discounts (e.g. 生理女性 -$30, 早鳥 -$20, -$20優惠) from label separators (e.g. VIP-$520, Normal - $230)
            is_discount = is_minus and (amt < 100 or bool(DISCOUNT_LINE_RE.search(line)))
            if is_plus:
                price_text = f"+{cur}{amt_str}"
            elif is_discount:
                price_text = f"-{cur}{amt_str}"
            else:
                numeric_price = amt
                price_text = f"{cur}{amt_str}"
        elif FREE_RE.search(line):
            # Only treat as $0 base price if not a narrow member-only perk
            if not any(k in line.lower() for k in ("會員", "line group", "生日月", "idol優惠")):
                numeric_price = 0
            price_text = "免費"

        is_group = bool(GROUP_TICKET_RE.search(line))
        clean_label = re.sub(r"[\(\[（【][^)\]）】]*截止[^)\]）】]*[\)\]）】]", "", line).strip() or line

        tiers.append(
            {
                "rawLine": line,
                "label": clean_label,
                "priceText": price_text,
                "numericPrice": numeric_price,
                "cutoffIso": cutoff_iso,
                "cutoffDisplay": cutoff_display,
                "isDrinkFee": False,
                "isGroupTicket": is_group,
            }
        )

    single_tiers = [t for t in tiers if not t["isDrinkFee"] and not t["isGroupTicket"] and t["numericPrice"] is not None]
    candidates = single_tiers or [t for t in tiers if not t["isDrinkFee"] and t["numericPrice"] is not None]
    min_tier = min(candidates, key=lambda x: x["numericPrice"]) if candidates else None
    if min_tier is None:
        min_text = None
    elif min_tier["numericPrice"] == 0:
        min_text = "免費"
    elif len(candidates) > 1:
        min_text = f"{min_tier['priceText']} 起"
    else:
        min_text = min_tier["priceText"]

    return {
        "tiers": tiers,
        "minPriceText": min_text,
        "minPriceNumeric": min_tier["numericPrice"] if min_tier else None,
        "drinkNote": drink_note,
        "drinkIncluded": drink_included,
    }


class SheetTableParser(html.parser.HTMLParser):
    def __init__(self, strike_classes):
        super().__init__()
        self.strike_classes = strike_classes
        self.rows = []
        self.row = None
        self.cell = None
        self.in_td = False

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "tr":
            self.row = []
        elif tag == "td" and self.row is not None:
            cls = set(d.get("class", "").split())
            self.in_td = True
            self.cell = {"text": "", "links": [], "strike": bool(cls & self.strike_classes)}
        elif tag == "br" and self.in_td:
            self.cell["text"] += "\n"
        elif tag == "a" and self.in_td and "href" in d:
            u = unwrap_google_url(d["href"])
            if u and u not in self.cell["links"]:
                self.cell["links"].append(u)
        elif tag in ("span", "s", "del") and self.in_td:
            cls = set(d.get("class", "").split())
            style = d.get("style", "")
            if (cls & self.strike_classes) or "line-through" in style or tag in ("s", "del"):
                self.cell["strike"] = True

    def handle_data(self, data):
        if self.in_td:
            self.cell["text"] += data

    def handle_endtag(self, tag):
        if tag == "td" and self.in_td:
            lines = [ln.strip() for ln in self.cell["text"].replace("\u200b", "").splitlines()]
            self.cell["text"] = "\n".join(lines).strip()
            self.row.append(self.cell)
            self.in_td = False
        elif tag == "tr" and self.row is not None:
            if any(c["text"] for c in self.row):
                self.rows.append(self.row)
            self.row = None


def get_tabs(force_refresh=False):
    now = time.time()
    if not force_refresh and _tabs_cache["data"] and now - _tabs_cache["ts"] < CACHE_TTL:
        return _tabs_cache["data"]

    hv = fetch_url(f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/htmlview")
    tabs = []
    seen = set()
    for name, _, gid in TAB_META_RE.findall(hv):
        m = MONTH_TAB_RE.match(name.strip())
        if not m or gid in seen:
            continue
        seen.add(gid)
        tabs.append({"name": name.strip(), "gid": gid, "year": int(m.group(1)), "month": int(m.group(2))})
    tabs.sort(key=lambda t: (t["year"], t["month"]))
    _tabs_cache["ts"] = now
    _tabs_cache["data"] = tabs
    return tabs


def get_sheet(gid: str, sheet_name: str = "", force_refresh=False):
    now = time.time()
    cached = _sheet_cache.get(gid)
    if not force_refresh and cached and now - cached["ts"] < CACHE_TTL:
        return cached["data"]

    raw_html = fetch_url(f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/htmlview/sheet?headers=true&gid={gid}")
    strike_classes = set(STRIKE_CSS_RE.findall(raw_html))
    parser = SheetTableParser(strike_classes)
    parser.feed(raw_html)

    past_archive_url = None
    wiki_url = None
    header_idx = -1

    for i, r in enumerate(parser.rows):
        for cell in r:
            if ("過住日程" in cell["text"] or "過往日程" in cell["text"]) and cell["links"]:
                past_archive_url = cell["links"][0]
            if "wiki" in cell["text"].lower() and cell["links"]:
                wiki_url = cell["links"][0]
        if header_idx == -1 and len(r) >= 6 and r[0]["text"] == "日期" and "時間" in r[1]["text"]:
            header_idx = i

    start = header_idx + 1 if header_idx >= 0 else 0
    events = []
    for r in parser.rows[start:]:
        if len(r) < 3:
            continue
        date_raw = r[0]["text"]
        time_raw = r[1]["text"]
        title = r[2]["text"]
        organizer = r[3]["text"] if len(r) > 3 else ""
        performers_raw = r[4]["text"] if len(r) > 4 else ""
        event_type = r[5]["text"] if len(r) > 5 else ""
        signup_links = r[6]["links"] if len(r) > 6 else []
        post_links = r[7]["links"] if len(r) > 7 else []
        price_raw = r[8]["text"] if len(r) > 8 else ""
        notes = r[9]["text"] if len(r) > 9 else ""

        if not title or "例子列" in title or "1001" in date_raw:
            continue

        is_strike = r[2]["strike"] or r[0]["strike"]
        date_iso = None
        day_of_week = ""
        date_obj = None
        dm = DATE_RE.match(date_raw)
        if dm:
            try:
                date_obj = date(int(dm.group(3)), int(dm.group(2)), int(dm.group(1)))
                date_iso = date_obj.isoformat()
                day_of_week = (dm.group(4) or "").strip()
            except ValueError:
                pass

        open_m = OPEN_TIME_RE.search(time_raw)
        start_m = START_TIME_RE.search(time_raw)
        open_time = open_m.group(1) if open_m else None
        start_time = (
            start_m.group(1)
            if start_m
            else (None if open_time else (ANY_TIME_RE.search(time_raw).group(1) if ANY_TIME_RE.search(time_raw) else None))
        )

        stable_src = f"{date_iso or date_raw}|{title.lower()}|{start_time or time_raw}"
        eid = hashlib.md5(stable_src.encode("utf-8")).hexdigest()[:16]

        events.append(
            {
                "id": eid,
                "sheetGid": gid,
                "sheetName": sheet_name,
                "dateRaw": date_raw,
                "dateIso": date_iso,
                "dayOfWeek": day_of_week,
                "timeRaw": time_raw,
                "openTime": open_time,
                "startTime": start_time,
                "title": title,
                "organizer": organizer,
                "performersRaw": performers_raw,
                "performers": parse_performers(performers_raw),
                "eventType": event_type or "其他",
                "signupLinks": signup_links,
                "postLinks": post_links,
                "priceRaw": price_raw,
                "priceSummary": parse_prices(price_raw, date_obj),
                "notes": notes,
                "isStrikethrough": is_strike,
            }
        )

    payload = {
        "gid": gid,
        "events": events,
        "resources": {
            "spreadsheetUrl": SPREADSHEET_WEB_URL,
            "pastArchiveUrl": past_archive_url,
            "wikiUrl": wiki_url,
        },
        "fetchedAt": int(now * 1000),
    }
    _sheet_cache[gid] = {"ts": now, "data": payload}
    return payload
