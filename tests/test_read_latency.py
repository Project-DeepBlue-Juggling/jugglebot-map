"""Reads stay fast on a loaded box: the Runbook is built off the store lock and cached, and an
index rebuild re-parses only the files that changed.

2026-12-10: with the Jetson at load ~25 and the service at Nice 10, a /runbook build (every
Item parsed twice, 2.5 s idle) held the store lock for about a minute; every other request,
/health included, queued behind it, so the map page sat on "Loading the map..." for 56-84 s
and the Robot GUI's 3 s Map-tab probe and 8 s quick-capture POST timed out.
"""
from __future__ import annotations

import os
import threading
import time

from server import nightshift


def _touch_item(repo: str, name: str, extra: str) -> None:
    path = os.path.join(repo, "map", name)
    with open(path, "a") as fh:
        fh.write(extra)


def test_health_and_tasks_answer_while_the_runbook_builds(client, monkeypatch):
    started, release = threading.Event(), threading.Event()
    real = nightshift.runbook

    def slow_runbook(ix, repo_root):
        started.set()
        assert release.wait(20), "test never released the runbook build"
        return real(ix, repo_root)

    monkeypatch.setattr(nightshift, "runbook", slow_runbook)
    out = {}
    t = threading.Thread(target=lambda: out.setdefault("r", client.get("/api/v1/runbook")))
    t.start()
    try:
        assert started.wait(20)
        t0 = time.monotonic()
        h = client.get("/api/v1/health")
        tasks = client.get("/api/v1/projects/%s/tasks" % client.get("/api/v1/projects").json()[0]["id"])
        elapsed = time.monotonic() - t0
        assert h.status_code == 200 and tasks.status_code == 200
        assert not out, "the runbook finished early: the test proved nothing"
        assert elapsed < 5.0, "reads waited %.1f s behind the runbook build" % elapsed
    finally:
        release.set()
        t.join(20)
    assert out["r"].status_code == 200


def test_runbook_rebuilt_only_when_items_or_sheets_change(client, repo, monkeypatch):
    calls = []
    real = nightshift.runbook

    def counting(ix, repo_root):
        calls.append(1)
        return real(ix, repo_root)

    monkeypatch.setattr(nightshift, "runbook", counting)
    first = client.get("/api/v1/runbook").json()
    assert client.get("/api/v1/runbook").json() == first
    assert len(calls) == 1

    _touch_item(repo, "bug-wobbly-leg.md", "\nA hand edit.\n")
    client.get("/api/v1/runbook")
    assert len(calls) == 2, "an Item change must rebuild the Runbook"

    sheets = os.path.join(repo, "map", "sheets")
    os.makedirs(sheets, exist_ok=True)
    with open(os.path.join(sheets, "unrelated.txt"), "w") as fh:
        fh.write("x")
    client.get("/api/v1/runbook")
    assert len(calls) == 3, "a change under map/sheets/ must rebuild the Runbook"
    client.get("/api/v1/runbook")
    assert len(calls) == 3


def test_rebuild_reparses_only_changed_files(app, repo, monkeypatch):
    import server.store as store_mod  # after create_app(): mapkit is importable now
    store = app.state.store
    calls = []
    real = store_mod.load_item

    def counting(path):
        calls.append(os.path.basename(path))
        return real(path)

    monkeypatch.setattr(store_mod, "load_item", counting)
    store.invalidate(publish=False)
    store.index()
    n_items = len(calls)
    assert n_items >= 5

    del calls[:]
    _touch_item(repo, "bug-wobbly-leg.md", "\nAnother line.\n")
    ix = store.index()
    assert calls == ["bug-wobbly-leg.md"]
    assert "Another line." in ix.items["bug-wobbly-leg"].body

    del calls[:]
    os.remove(os.path.join(repo, "map", "idea-shiny-thing.md"))
    ix = store.index()
    assert calls == []
    assert "idea-shiny-thing" not in ix.items
    assert "idea-shiny-thing.md" not in {os.path.basename(p) for p in store._parsed}


def test_a_write_through_the_api_is_read_back(client):
    pid = client.get("/api/v1/projects").json()[0]["id"]
    tasks = client.get("/api/v1/projects/%s/tasks" % pid).json()
    t = next(x for x in tasks if x["title"] == "Wobbly leg")
    r = client.patch("/api/v1/projects/%s/tasks/%s" % (pid, t["id"]),
                     json={"title": "Wobbly leg renamed", "updated_at": t["updated_at"]})
    assert r.status_code == 200, r.text
    titles = {x["title"] for x in client.get("/api/v1/projects/%s/tasks" % pid).json()}
    assert "Wobbly leg renamed" in titles and "Wobbly leg" not in titles
