"""Matbat API — crowdsourced pothole / road-bump map for Egypt."""
from __future__ import annotations

import math
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
DATA_DIR = BASE_DIR / "data"
DB_PATH = Path(os.environ.get("MATBAT_DB", DATA_DIR / "matbat.sqlite3"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

GOVERNORATES = [
    {"id": "cairo", "name_ar": "القاهرة", "lat": 30.0444, "lon": 31.2357},
    {"id": "giza", "name_ar": "الجيزة", "lat": 30.0131, "lon": 31.2089},
    {"id": "alexandria", "name_ar": "الإسكندرية", "lat": 31.2001, "lon": 29.9187},
    {"id": "qalyubia", "name_ar": "القليوبية", "lat": 30.4667, "lon": 31.1833},
    {"id": "port_said", "name_ar": "بورسعيد", "lat": 31.2653, "lon": 32.3019},
    {"id": "suez", "name_ar": "السويس", "lat": 29.9668, "lon": 32.5498},
    {"id": "ismailia", "name_ar": "الإسماعيلية", "lat": 30.6043, "lon": 32.2715},
    {"id": "dakahlia", "name_ar": "الدقهلية", "lat": 31.0409, "lon": 31.3785},
    {"id": "sharqia", "name_ar": "الشرقية", "lat": 30.5877, "lon": 31.5020},
    {"id": "gharbia", "name_ar": "الغربية", "lat": 30.7865, "lon": 31.0004},
    {"id": "monufia", "name_ar": "المنوفية", "lat": 30.5586, "lon": 31.0100},
    {"id": "kafr_el_sheikh", "name_ar": "كفر الشيخ", "lat": 31.1117, "lon": 30.9398},
    {"id": "beheira", "name_ar": "البحيرة", "lat": 31.0341, "lon": 30.4682},
    {"id": "damietta", "name_ar": "دمياط", "lat": 31.4165, "lon": 31.8133},
    {"id": "matrouh", "name_ar": "مطروح", "lat": 31.3543, "lon": 27.2373},
    {"id": "north_sinai", "name_ar": "شمال سيناء", "lat": 31.1316, "lon": 33.7984},
    {"id": "south_sinai", "name_ar": "جنوب سيناء", "lat": 28.2417, "lon": 33.6222},
    {"id": "red_sea", "name_ar": "البحر الأحمر", "lat": 27.2579, "lon": 33.8116},
    {"id": "new_valley", "name_ar": "الوادي الجديد", "lat": 25.4514, "lon": 30.5464},
    {"id": "fayoum", "name_ar": "الفيوم", "lat": 29.3084, "lon": 30.8428},
    {"id": "beni_suef", "name_ar": "بني سويف", "lat": 29.0661, "lon": 31.0994},
    {"id": "minya", "name_ar": "المنيا", "lat": 28.0871, "lon": 30.7618},
    {"id": "asyut", "name_ar": "أسيوط", "lat": 27.1783, "lon": 31.1859},
    {"id": "sohag", "name_ar": "سوهاج", "lat": 26.5591, "lon": 31.6957},
    {"id": "qena", "name_ar": "قنا", "lat": 26.1551, "lon": 32.7160},
    {"id": "luxor", "name_ar": "الأقصر", "lat": 25.6872, "lon": 32.6396},
    {"id": "aswan", "name_ar": "أسوان", "lat": 24.0889, "lon": 32.8998},
]
GOV_BY_ID = {g["id"]: g for g in GOVERNORATES}
SEVERITIES = {
    "low": {"name_ar": "خفيف", "weight": 1},
    "medium": {"name_ar": "متوسط", "weight": 2},
    "high": {"name_ar": "جامد / خطير", "weight": 3},
}


def haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def nearest_governorate(lat: float, lon: float) -> str:
    return min(GOVERNORATES, key=lambda g: haversine(lat, lon, g["lat"], g["lon"]))["id"]


class ReportIn(BaseModel):
    lat: float = Field(ge=22.0, le=31.8)
    lon: float = Field(ge=24.5, le=37.0)
    severity: Literal["low", "medium", "high"]
    source: Literal["sensor", "manual"] = "manual"
    governorate: Optional[str] = None
    peak_g: float = Field(default=0.0, ge=0.0, le=50.0)
    accuracy_m: Optional[float] = Field(default=None, ge=0.0, le=5000.0)
    speed_kmh: Optional[float] = Field(default=None, ge=0.0, le=300.0)
    note: Optional[str] = Field(default=None, max_length=280)


app = FastAPI(title="Matbat API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts TEXT NOT NULL,
                lat REAL NOT NULL,
                lon REAL NOT NULL,
                severity TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'manual',
                governorate TEXT NOT NULL,
                peak_g REAL NOT NULL DEFAULT 0,
                accuracy_m REAL,
                speed_kmh REAL,
                note TEXT
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_reports_ts ON reports(ts)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_reports_gov ON reports(governorate)")


init_db()


@app.get("/")
def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "service": "matbat", "version": app.version}


@app.get("/api/meta")
def meta() -> dict:
    return {
        "governorates": GOVERNORATES,
        "severities": [{"id": k, **v} for k, v in SEVERITIES.items()],
    }


@app.post("/api/reports", status_code=201)
def create_report(report: ReportIn) -> dict:
    gov = report.governorate or nearest_governorate(report.lat, report.lon)
    if gov not in GOV_BY_ID:
        raise HTTPException(status_code=422, detail="unknown governorate")
    # Only the road point is stored — never a user id, IP, or continuous GPS track.
    ts = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with db() as conn:
        cur = conn.execute(
            """INSERT INTO reports
               (ts, lat, lon, severity, source, governorate, peak_g, accuracy_m, speed_kmh, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                ts,
                round(float(report.lat), 6),
                round(float(report.lon), 6),
                report.severity,
                report.source,
                gov,
                round(float(report.peak_g), 2),
                None if report.accuracy_m is None else round(float(report.accuracy_m), 1),
                None if report.speed_kmh is None else round(float(report.speed_kmh), 1),
                (report.note or "").strip()[:280] or None,
            ),
        )
        rid = cur.lastrowid
    return {"ok": True, "id": rid, "ts": ts, "governorate": gov}


@app.get("/api/stats")
def stats(days: int = Query(default=30, ge=1, le=365), cluster_deg: float = Query(default=0.0012, ge=0.0003, le=0.01)) -> dict:
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")
    with db() as conn:
        rows = [dict(r) for r in conn.execute(
            "SELECT id, ts, lat, lon, severity, source, governorate, peak_g, accuracy_m, speed_kmh, note "
            "FROM reports WHERE ts >= ? ORDER BY ts ASC", (cutoff,)
        ).fetchall()]
        total = conn.execute("SELECT COUNT(*) AS c FROM reports WHERE ts >= ?", (cutoff,)).fetchone()["c"]

    by_sev = {k: 0 for k in SEVERITIES}
    by_gov: dict[str, int] = {}
    # greedy spatial clustering (~radius derived from cluster_deg); avoids grid-boundary splits
    radius_km = max(0.08, cluster_deg * 111.0)
    clusters: list[dict] = []
    for r in rows:
        by_sev[r["severity"]] = by_sev.get(r["severity"], 0) + 1
        by_gov[r["governorate"]] = by_gov.get(r["governorate"], 0) + 1
        best = None
        best_d = 1e9
        for c in clusters:
            d = haversine(r["lat"], r["lon"], c["lat"], c["lon"])
            if d <= radius_km and d < best_d:
                best, best_d = c, d
        if best is None:
            clusters.append({"lat": r["lat"], "lon": r["lon"], "rows": [r]})
        else:
            best["rows"].append(r)
            n = len(best["rows"])
            best["lat"] = sum(x["lat"] for x in best["rows"]) / n
            best["lon"] = sum(x["lon"] for x in best["rows"]) / n

    hotspots = []
    for c in clusters:
        rs = c["rows"]
        score = sum(SEVERITIES.get(x["severity"], {}).get("weight", 1) for x in rs)
        gov = rs[-1]["governorate"]
        hotspots.append({
            "lat": round(c["lat"], 6),
            "lon": round(c["lon"], 6),
            "count": len(rs),
            "score": score,
            "severity": "high" if any(x["severity"] == "high" for x in rs) else
                        "medium" if any(x["severity"] == "medium" for x in rs) else "low",
            "governorate": gov,
            "governorate_ar": GOV_BY_ID.get(gov, {}).get("name_ar", gov),
            "last_ts": rs[-1]["ts"],
        })
    hotspots.sort(key=lambda x: (-x["score"], -x["count"], x["lat"]))

    by_governorate = []
    for g in GOVERNORATES:
        c = by_gov.get(g["id"], 0)
        if c:
            by_governorate.append({"id": g["id"], "name_ar": g["name_ar"], "count": c})
    by_governorate.sort(key=lambda x: -x["count"])

    recent = []
    for r in rows[-15:][::-1]:
        recent.append({
            "id": r["id"],
            "ts": r["ts"],
            "lat": r["lat"],
            "lon": r["lon"],
            "severity": r["severity"],
            "severity_ar": SEVERITIES.get(r["severity"], {}).get("name_ar", r["severity"]),
            "source": r["source"],
            "governorate": r["governorate"],
            "governorate_ar": GOV_BY_ID.get(r["governorate"], {}).get("name_ar", r["governorate"]),
            "peak_g": round(r["peak_g"], 1),
            "note": r["note"],
        })

    return {
        "days": days,
        "total": total,
        "by_severity": by_sev,
        "by_governorate": by_governorate,
        "hotspots": hotspots,
        "recent": recent,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


if __name__ == "__main__":
    import uvicorn

    ssl_cert = os.environ.get("MATBAT_TLS_CERT")
    ssl_key = os.environ.get("MATBAT_TLS_KEY")
    uvicorn.run(
        app,
        host=os.environ.get("MATBAT_HOST", "127.0.0.1"),
        port=int(os.environ.get("MATBAT_PORT", "8790")),
        log_level="info",
        ssl_certfile=ssl_cert or None,
        ssl_keyfile=ssl_key or None,
    )
