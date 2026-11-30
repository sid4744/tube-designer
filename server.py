#!/usr/bin/env python3
"""Tube Designer - tiny local server.

Serves the web UI and reads / writes the FMPT model-data workbook so the
exported sheet has exactly the layout the Grasshopper definition expects.

    python server.py [path\\to\\workbook.xlsx]

Needs: Python 3.9+, openpyxl. Excel (if installed) is used afterwards to
recalculate the file so every formula cell carries a cached value, which is
what Grasshopper's "Simple Read XLS(X)" reads.
"""
import copy
import datetime as dt
import json
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import threading
import zipfile
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import openpyxl
from openpyxl.utils import get_column_letter

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
EXPORTS = os.path.join(ROOT, "exports")
PORT = 8791
DEFAULT_WORKBOOK = os.environ.get("TD_WORKBOOK", "")  # optional: path of an arch workbook to open at start
# keep a session-wide notion of the workbook we use as the layout template
STATE = {"template": DEFAULT_WORKBOOK}

CTR_DEFAULT = ["NUT30/10M8", "GUY200", "STRAP20/340", "IPV-RED", "IPV-BLUE", "EVF", "EVM", "OPV",
               "VELCRO100/360LOOP", "STRAP40/620", "CARMO-S", "CARMO-D"]
FOOT_DEFAULT = ["NUT30/10M8", "STRAP20/340", "IPV-RED", "IPV-BLUE", "OPV", "VELCRO100/360LOOP",
                "VELCRO50/530LOOP", "LABEL43/80"]

COLS = dict(name=1, width=2, height=3, tube=4, E=5, F=6, G=7, H=8, I=9, J=10, K=11, L=12,
            M=13, N=14, O=15, P=16, Q=17, R=18, S=19, T=20, U=21, V=22)


# ----------------------------------------------------------------------------- helpers
def clean(v):
    if v is None:
        return None
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def num(v):
    v = clean(v)
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v.replace(",", "."))
        except ValueError:
            return None
    return None


def fmt_time(v):
    v = clean(v)
    if v is None:
        return "00:00"
    if isinstance(v, dt.time):
        return "%02d:%02d" % (v.hour % 12, v.minute)
    if isinstance(v, dt.datetime):
        return "%02d:%02d" % (v.hour % 12, v.minute)
    if isinstance(v, (int, float)):
        mins = round(float(v) * 24 * 60) if v < 1 else round(float(v) * 60)
        return "%02d:%02d" % ((mins // 60) % 12, mins % 60)
    m = re.match(r"^(\d{1,2}):(\d{2})", str(v))
    if m:
        return "%02d:%02d" % (int(m.group(1)) % 12, int(m.group(2)))
    return "00:00"


def dv_list(ws, col_letter):
    for dv in ws.data_validations.dataValidation:
        if dv.type == "list" and any(rng.startswith(col_letter) for rng in str(dv.sqref).split()):
            f = (dv.formula1 or "").strip('"')
            seen, out = set(), []
            for x in f.split(","):
                if x and x not in seen:
                    seen.add(x)
                    out.append(x)
            return out
    return None


# ----------------------------------------------------------------------------- parse
def parse_workbook(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    tubes, ctr_names, foot_names = [], None, None
    for ws in wb.worksheets:
        if ws.max_row < 2 or not isinstance(clean(ws.cell(1, 2).value), str):
            continue
        if str(ws.cell(1, 2).value).strip().lower() != "width":
            continue
        ctr_names = ctr_names or dv_list(ws, "J")
        foot_names = foot_names or dv_list(ws, "P")
        t = dict(
            sheet=ws.title,
            name=clean(ws.cell(2, 1).value) or ws.title,
            width=num(ws.cell(2, 2).value) or 4000,
            height=num(ws.cell(2, 3).value) or 3000,
            tube=num(ws.cell(2, 4).value) or 200,
            cuts=[],
            items=[],
        )
        g = None
        m = None
        for r in range(3, ws.max_row + 1):
            f = num(ws.cell(r, COLS["F"]).value)
            if f is not None:
                t["cuts"].append(f)
            # CTR list (G cumulative from H; G3 is a literal start)
            h = num(ws.cell(r, COLS["H"]).value)
            g0 = num(ws.cell(r, COLS["G"]).value)
            if g is None:
                g = g0 if g0 is not None else 0.0
                if h is not None and r == 3 and g0 is None:
                    g = h
            else:
                g += h or 0.0
            ctype = clean(ws.cell(r, COLS["J"]).value)
            if ctype:
                t["items"].append(dict(set="CTR", dist=round(g, 3), hour=int(num(ws.cell(r, COLS["I"]).value) or 0) % 12,
                                       type=ctype, dir=fmt_time(ws.cell(r, COLS["K"]).value),
                                       mirror=clean(ws.cell(r, COLS["L"]).value) or "No"))
            # FOOT list (M cumulative from N; M3 = N3)
            n = num(ws.cell(r, COLS["N"]).value)
            m = (n or 0.0) if m is None else m + (n or 0.0)
            ftype = clean(ws.cell(r, COLS["P"]).value)
            if ftype:
                t["items"].append(dict(set="FOOT", dist=round(m, 3), hour=int(num(ws.cell(r, COLS["O"]).value) or 0) % 12,
                                       type=ftype, dir=fmt_time(ws.cell(r, COLS["Q"]).value),
                                       mirror=clean(ws.cell(r, COLS["R"]).value) or "No"))
        tubes.append(t)
    return dict(tubes=tubes, ctrNames=ctr_names or CTR_DEFAULT, footNames=foot_names or FOOT_DEFAULT, source=path)


# ----------------------------------------------------------------------------- export
def clear_rows(ws, first=2, last=80, last_col=36):
    for r in range(first, last + 1):
        for c in range(1, last_col + 1):
            ws.cell(r, c).value = None


def row_formulas(r, with_aj=True):
    s = {
        "S": '=IF($E%d="","",$AG$2*ASINH($E%d/$AG$2))' % (r, r),
        "T": '=IF($E%d="","",($AG$2+$C$2)-$AG$2*COSH(S%d/$AG$2))' % (r, r),
        "U": '=IF(S%d="","",-S%d)' % (r, r),
        "V": '=IF($E%d="","",IF($AJ%d>$AI$2,"TRUNCATED - segment shortened to fit arc","OK"))' % (r, r),
    }
    if with_aj and r >= 4:
        s["AJ"] = '=IF($F%d="","",$F%d+$E%d)' % (r, r, r - 1)
    return s


def write_tube(ws, master, tube):
    clear_rows(ws)
    ws["A2"], ws["B2"], ws["C2"], ws["D2"] = tube["name"], tube["width"], tube["height"], tube["tube"]
    # row-2 formulas (catenary solve) copied verbatim from the master sheet
    for col in range(19, 37):
        v = master.cell(2, col).value
        if v is not None:
            ws.cell(2, col).value = v
    cuts = tube["cuts"]
    ctr = sorted([i for i in tube["items"] if i["set"] == "CTR"], key=lambda i: i["dist"])
    foot = sorted([i for i in tube["items"] if i["set"] == "FOOT"], key=lambda i: i["dist"])
    n = max(len(cuts), len(ctr), len(foot), 1)
    for k in range(n):
        r = 3 + k
        if k < len(cuts):
            ws.cell(r, COLS["F"]).value = cuts[k]
            ws.cell(r, COLS["E"]).value = "=E%d+F%d" % (r - 1, r)
            for col, f in row_formulas(r).items():
                ws[f"{col}{r}"] = f
        if k < len(ctr):
            it, prev = ctr[k], (ctr[k - 1]["dist"] if k else 0.0)
            ws.cell(r, COLS["H"]).value = round(it["dist"] if k == 0 else it["dist"] - prev, 3)
            if k == 0:
                ws.cell(r, COLS["G"]).value = round(it["dist"], 3)
                ws.cell(r, COLS["H"]).value = 0
            else:
                ws.cell(r, COLS["G"]).value = "=G%d+H%d" % (r - 1, r)
            ws.cell(r, COLS["I"]).value = int(it["hour"]) % 12
            ws.cell(r, COLS["J"]).value = it["type"]
            ws.cell(r, COLS["K"]).value = it["dir"]
            ws.cell(r, COLS["L"]).value = it["mirror"]
        if k < len(foot):
            it, prev = foot[k], (foot[k - 1]["dist"] if k else 0.0)
            ws.cell(r, COLS["N"]).value = round(it["dist"] if k == 0 else it["dist"] - prev, 3)
            ws.cell(r, COLS["M"]).value = "=N%d" % r if k == 0 else "=M%d+N%d" % (r - 1, r)
            ws.cell(r, COLS["O"]).value = int(it["hour"]) % 12
            ws.cell(r, COLS["P"]).value = it["type"]
            ws.cell(r, COLS["Q"]).value = it["dir"]
            ws.cell(r, COLS["R"]).value = it["mirror"]
    return n


def copy_validations(src, dst, last_row, ctr_names, foot_names):
    from openpyxl.worksheet.datavalidation import DataValidation
    dst.data_validations.dataValidation = []
    mirror = DataValidation(type="list", formula1='"No,Yes,Opposite"', allow_blank=True)
    mirror.add(f"L3:L{last_row}")
    mirror.add(f"R3:R{last_row}")
    ctr = DataValidation(type="list", formula1='"%s"' % ",".join(ctr_names), allow_blank=True)
    ctr.add(f"J3:J{last_row}")
    foot = DataValidation(type="list", formula1='"%s"' % ",".join(foot_names), allow_blank=True)
    foot.add(f"P3:P{last_row}")
    for dv in (mirror, ctr, foot):
        dst.add_data_validation(dv)
    for rng in src.conditional_formatting:
        for rule in rng.rules:
            dst.conditional_formatting.add(str(rng.sqref), copy.copy(rule))


def build_export(tubes, template, out_path, ctr_names, foot_names):
    wb = openpyxl.load_workbook(template)
    master = next((w for w in wb.worksheets if str(w.cell(1, 2).value).strip().lower() == "width"), None)
    if master is None:
        raise RuntimeError("template workbook has no model sheet")
    keep = []
    for i, tube in enumerate(tubes):
        ws = wb.copy_worksheet(master)
        ws.title = ("__tmp%d" % i)
        n = write_tube(ws, master, tube)
        copy_validations(master, ws, max(60, 3 + n + 10), ctr_names, foot_names)
        keep.append((ws, re.sub(r"[\\/*?:\[\]]", "-", tube["sheet"])[:31] or "TUBE%d" % (i + 1)))
    for w in list(wb.worksheets):
        if w not in [k[0] for k in keep]:
            wb.remove(w)
    used = set()
    for ws, title in keep:
        t, j = title, 2
        while t in used:
            t = (title[:28] + "-%d" % j)
            j += 1
        used.add(t)
        ws.title = t
    wb.save(out_path)


RECALC_PS = r"""
param([string]$in, [string]$out)
$ErrorActionPreference = 'Stop'
$xl = New-Object -ComObject Excel.Application
$xl.Visible = $false; $xl.DisplayAlerts = $false
try {
  $wb = $xl.Workbooks.Open($in)
  $xl.CalculateFull()
  $wb.SaveAs($out, 51)
  $wb.Close($false)
} finally { $xl.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($xl) }
"""


def excel_recalc(src, dst):
    ps = os.path.join(tempfile.gettempdir(), "tube_designer_recalc.ps1")
    with open(ps, "w", encoding="utf-8") as f:
        f.write(RECALC_PS)
    r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps, src, dst],
                       capture_output=True, text=True, timeout=180)
    if r.returncode != 0 or not os.path.exists(dst):
        raise RuntimeError((r.stderr or r.stdout or "Excel recalculation failed").strip()[:400])


def strip_empty_rows(path):
    """Grasshopper's 'Simple Read XLS(X)' reports 'Empty sheet.' when a sheet ends in empty
    <row/> elements (Excel leaves them for rows that only carry a height). Drop them and
    tighten <dimension> so the reader sees the same grid as the original workbook."""
    tmp = path + ".tmp"
    with zipfile.ZipFile(path) as zi, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zo:
        for item in zi.infolist():
            data = zi.read(item.filename)
            if re.match(r"xl/worksheets/sheet\d+\.xml$", item.filename):
                x = data.decode("utf-8")
                last = max([int(m.group(1)) for m in re.finditer(r'<row r="(\d+)"[^>]*[^/]>', x)] or [0])
                x = re.sub(r'<row r="(\d+)"[^>]*/>', lambda m: "" if int(m.group(1)) > last else m.group(0), x)
                x = re.sub(r'<dimension ref="([A-Z]+\d+):([A-Z]+)\d+"/>', lambda m: '<dimension ref="%s:%s%d"/>' % (m.group(1), m.group(2), last), x)
                data = x.encode("utf-8")
            zo.writestr(item, data)
    os.replace(tmp, path)


def export(payload):
    os.makedirs(EXPORTS, exist_ok=True)
    tubes = payload["tubes"]
    if not tubes:
        raise RuntimeError("nothing to export")
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    base = re.sub(r"[^A-Za-z0-9_.-]+", "_", payload.get("fileName") or "FMPT01_model_data_designer")
    raw = os.path.join(EXPORTS, f"{base}_{stamp}_raw.xlsx")
    final = os.path.join(EXPORTS, f"{base}_{stamp}.xlsx")
    template = payload.get("template") or STATE["template"]
    if not os.path.exists(template):
        template = DEFAULT_WORKBOOK
    build_export(tubes, template, raw, payload.get("ctrNames") or CTR_DEFAULT, payload.get("footNames") or FOOT_DEFAULT)
    cached, note = True, ""
    try:
        excel_recalc(raw, final)
        os.remove(raw)
    except Exception as e:  # fall back to the openpyxl file (formulas without cached values)
        os.replace(raw, final)
        cached, note = False, "Excel recalculation unavailable (%s). Open the file in Excel and save once before reading it in Grasshopper." % e
    try:
        strip_empty_rows(final)
    except Exception as e:
        note = (note + " " if note else "") + "Could not tidy trailing rows (%s)." % e
    return dict(path=final, file=os.path.basename(final), cached=cached, note=note, size=os.path.getsize(final))


def export_straight(payload):
    """Values-only workbook for the straight-tube GH file: one sheet per tube."""
    os.makedirs(EXPORTS, exist_ok=True)
    tubes = payload["tubes"]
    if not tubes:
        raise RuntimeError("nothing to export")
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    base = re.sub(r"[^A-Za-z0-9_.-]+", "_", payload.get("fileName") or "FMPT_straight_tubes")
    final = os.path.join(EXPORTS, f"{base}_{stamp}.xlsx")
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for t in tubes:
        ws = wb.create_sheet(re.sub(r"[\/*?:\[\]]", "_", t["sheet"])[:31])
        L = float(t["length"])
        ws["A1"], ws["B1"] = "NAME", t["name"]
        ws["A2"], ws["B2"] = "LENGTH", L
        ws["A3"], ws["B3"] = "DIAMETER", float(t["tube"])
        ws["A4"], ws["B4"] = "MIRROR AT", L / 2
        for c, h in enumerate(["TYPE", "FROM", "DISTANCE", "HOUR", "DIRECTION", "SPIN DEG", "MIRROR", "X FROM LEFT", "CAP"], 1):
            ws.cell(6, c).value = h
        items = sorted(t["items"], key=lambda i: (1 if i.get("face") else 0, i["set"] != "CTR", i["dist"] if i["set"] == "CTR" else -i["dist"]))
        for k, it in enumerate(items):
            r = 7 + k
            m = re.match(r"^\s*(\d+)\s*:\s*(\d+)", str(it.get("dir") or "0:00"))
            spin = ((int(m.group(1)) % 12) * 30 + int(m.group(2)) * 0.5) if m else 0.0
            d = round(float(it["dist"]), 3)
            face = it.get("face")
            cap = -1 if face == "capL" else 1 if face == "capR" else 0
            ws.cell(r, 1).value = it["type"]
            ws.cell(r, 2).value = ("CAP " if cap else "") + ("LEFT" if it["set"] == "CTR" else "RIGHT")
            ws.cell(r, 3).value = d
            ws.cell(r, 4).value = round(float(it["hour"]) % 12, 3) if cap else int(it["hour"]) % 12
            ws.cell(r, 5).value = str(it.get("dir") or "0:00")
            ws.cell(r, 6).value = spin
            ws.cell(r, 7).value = it["mirror"]
            ws.cell(r, 8).value = (0 if cap < 0 else L if cap > 0 else round(d if it["set"] == "CTR" else L - d, 3))
            ws.cell(r, 9).value = cap
        for col, w in zip("ABCDEFGHI", (18, 10, 12, 8, 11, 10, 10, 12, 6)):
            ws.column_dimensions[col].width = w
    wb.save(final)
    return dict(path=final, file=os.path.basename(final), cached=True, note="", size=os.path.getsize(final))


# ----------------------------------------------------------------------------- http
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=WEB, **k)

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            if u.path == "/api/workbook":
                path = (q.get("path") or [STATE["template"]])[0]
                data = parse_workbook(path)
                STATE["template"] = path
                return self._json(data)
            if u.path == "/api/download":
                name = os.path.basename((q.get("file") or [""])[0])
                p = os.path.join(EXPORTS, name)
                if not os.path.isfile(p):
                    return self._json({"error": "not found"}, 404)
                body = open(p, "rb").read()
                self.send_response(200)
                self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
                self.send_header("Content-Disposition", 'attachment; filename="%s"' % name)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if u.path == "/api/reveal":
                name = os.path.basename((q.get("file") or [""])[0])
                p = os.path.join(EXPORTS, name)
                if os.path.isfile(p):
                    subprocess.Popen(["explorer", "/select,", p])
                return self._json({"ok": True})
            if u.path == "/api/ping":
                return self._json({"ok": True, "template": STATE["template"], "exists": os.path.exists(STATE["template"])})
        except Exception as e:
            return self._json({"error": str(e)}, 500)
        return super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n)
        try:
            if u.path == "/api/export":
                return self._json(export(json.loads(body)))
            if u.path == "/api/export_straight":
                return self._json(export_straight(json.loads(body)))
            if u.path == "/api/upload":  # open an arbitrary workbook picked in the browser
                fd, tmp = tempfile.mkstemp(suffix=".xlsx")
                os.write(fd, body)
                os.close(fd)
                data = parse_workbook(tmp)
                STATE["template"] = tmp
                data["source"] = self.headers.get("X-File-Name", "uploaded.xlsx")
                return self._json(data)
        except Exception as e:
            return self._json({"error": str(e)}, 500)
        self._json({"error": "unknown endpoint"}, 404)


def main():
    if len(sys.argv) > 1:
        STATE["template"] = sys.argv[1]
    mimetypes.add_type("application/javascript", ".js")
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = f"http://127.0.0.1:{PORT}/"
    print("Tube Designer running at", url)
    print("Workbook:", STATE["template"])
    if not os.environ.get('TD_NO_BROWSER'):
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
