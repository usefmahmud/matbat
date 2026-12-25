import os
import sys
import tempfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
_TMP_DB = Path(tempfile.mkstemp(prefix="matbat_test_", suffix=".sqlite3")[1])
os.environ["MATBAT_DB"] = str(_TMP_DB)

from fastapi.testclient import TestClient  # noqa: E402
import main as appmod  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(appmod.app) as c:
        yield c


def _report(**over):
    d = {"lat": 30.0444, "lon": 31.2357, "severity": "medium", "source": "manual"}
    d.update(over)
    return d


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["ok"] is True


def test_meta(client):
    r = client.get("/api/meta")
    assert r.status_code == 200
    body = r.json()
    assert len(body["governorates"]) == 27
    assert {x["id"] for x in body["severities"]} == {"low", "medium", "high"}


def test_auto_governorate(client):
    r = client.post("/api/reports", json=_report(lat=30.0444, lon=31.2357))
    assert r.status_code == 201
    assert r.json()["governorate"] == "cairo"


def test_manual_with_governorate(client):
    r = client.post("/api/reports", json=_report(lat=30.0131, lon=31.2089, governorate="giza", severity="high", source="sensor", peak_g=1.4))
    assert r.status_code == 201
    assert r.json()["governorate"] == "giza"


def test_rejects_outside_egypt(client):
    assert client.post("/api/reports", json=_report(lat=48.85, lon=2.35)).status_code == 422
    assert client.post("/api/reports", json=_report(lat=30.0, lon=10.0)).status_code == 422


def test_rejects_bad_severity(client):
    assert client.post("/api/reports", json=_report(severity="mega")).status_code == 422


def test_stats_clusters_and_counts(client):
    s = client.get("/api/stats?days=30").json()
    assert s["total"] >= 2
    assert s["by_severity"]["high"] >= 1
    assert s["by_severity"]["medium"] >= 1
    assert any(g["id"] == "cairo" and g["count"] >= 1 for g in s["by_governorate"])
    assert len(s["hotspots"]) >= 1
    assert s["hotspots"][0]["count"] >= s["hotspots"][-1]["count"]
    assert all("lat" in h and "lon" in h and "count" in h for h in s["hotspots"])
    # no personal fields
    blob = client.get("/api/stats?days=30").text.lower()
    for word in ("client_ip", "user_agent", "email", "user_id"):
        assert word not in blob


def test_cluster_merges_nearby_reports(client):
    before = client.get("/api/stats?days=30").json()
    # two reports ~40m apart, same grid cell
    r1 = client.post("/api/reports", json=_report(lat=31.2001, lon=29.9187, severity="low"))
    r2 = client.post("/api/reports", json=_report(lat=31.2004, lon=29.9190, severity="medium"))
    assert r1.status_code == 201 and r2.status_code == 201
    after = client.get("/api/stats?days=30").json()
    alex = [h for h in after["hotspots"] if h["governorate"] == "alexandria"]
    assert alex and alex[0]["count"] == 2
    assert alex[0]["severity"] == "medium"
    assert after["total"] == before["total"] + 2


def test_bad_days(client):
    assert client.get("/api/stats?days=0").status_code == 422
    assert client.get("/api/stats?days=999").status_code == 422
