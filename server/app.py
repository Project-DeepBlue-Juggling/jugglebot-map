"""FastAPI app: the 14 real endpoints of #24, the quiet stubs, ``/health``, ``/events``
and the built frontend.

Every API route is served under ``/api/v1`` (what the frontend calls) and at
the bare path (what the prototype also accepted). A browser navigation (GET
with ``Accept: text/html``) to a non-``/api/`` path is answered with the SPA's
``index.html`` instead, so a reload of a client-side route never lands on JSON.
"""
from __future__ import annotations

import datetime
import hashlib
import logging
import os
import re
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from server.config import MapConfig, setup
from server.events import Broker
from server.history import HistoryCache
from server import nightshift
from server.nightly import NightlyCache
from server.gitwriter import DEFAULT_BATCH_MS, DEFAULT_DEBOUNCE_MS, Banner, GitWriter, has_origin
from server.watcher import DEFAULT_WATCH_MS, Watcher
from server.models import (Count, Dependency, Glossary, Health, Membership, NightShiftQuestion,
                           NightShiftReport, NightShiftRun, NightShiftSummary, Project, Runbook, Task, TaskDetail, User)

log = logging.getLogger("jugglebot_map")

NO_CACHE = {"Cache-Control": "no-cache"}
BUILD_HINT = "Frontend not built: run `npm run build` in frontend/ (then restart the server)."
DEFAULT_DIST = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                            "frontend", "dist")


def _build_id(dist: str) -> str:
    """The built frontend's identity: a hash of ``index.html``, which names the hashed bundles."""
    with open(os.path.join(dist, "index.html"), "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()[:12]


def _term_slug(term: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", term.lower()).strip("-") or "term"


def _glossary(repo_root: str) -> Dict[str, Any]:
    """``GLOSSARY.md`` through mapkit's parser, clusters and terms in file order."""
    from mapkit.gen_glossary import load_glossary  # importable once setup() has run
    from server.store import ApiError
    try:
        entries = load_glossary(repo_root)
    except FileNotFoundError:
        raise ApiError(404, {"detail": "GLOSSARY.md not found"})
    clusters: List[Dict[str, Any]] = []
    by_name: Dict[str, Dict[str, Any]] = {}
    seen: Dict[str, int] = {}
    for e in entries:
        if e.cluster not in by_name:
            by_name[e.cluster] = {"name": e.cluster, "terms": []}
            clusters.append(by_name[e.cluster])
        slug = _term_slug(e.term)
        seen[slug] = seen.get(slug, 0) + 1
        anchor = "term-" + slug + ("" if seen[slug] == 1 else "-%d" % seen[slug])
        by_name[e.cluster]["terms"].append({"term": e.term, "definition": e.definition,
                                            "avoid": list(e.avoid), "anchor": anchor})
    return {"clusters": clusters}


def _token(request: Request, body: Optional[Dict[str, Any]] = None) -> Any:
    q = request.query_params.get("if_unchanged_since")
    if q:
        return q
    return (body or {}).get("if_unchanged_since")


async def _json_body(request: Request) -> Dict[str, Any]:
    raw = await request.body()
    if not raw:
        return {}
    try:
        import json
        data = json.loads(raw)
    except ValueError:
        from server.store import ApiError
        raise ApiError(422, {"detail": "request body is not JSON"})
    return data if isinstance(data, dict) else {}


def _ends_launch_group(sheet: Dict[str, Any], n: int) -> bool:
    """True when step ``n`` is the last of its Launch group: the next step starts a launch, or
    there is no next step (a group is a ``new_launch`` step and the steps up to the next one)."""
    steps = [s for s in sheet.get("steps") or [] if isinstance(s, dict)]
    for i, st in enumerate(steps):
        if st.get("n") == n:
            return i + 1 >= len(steps) or steps[i + 1].get("new_launch") is True
    return False


def _results_json(results: Dict[str, Any]) -> Dict[str, Any]:
    """Results with step numbers as JSON string keys (YAML keeps them ints)."""
    return {"schema": results.get("schema"),
            "steps": {str(k): v for k, v in (results.get("steps") or {}).items()},
            "verdicts": {str(k): v for k, v in (results.get("verdicts") or {}).items()},
            # the debrief's, absent until it runs: derived[n][ID] = {verdict, evidence, criterion, by}
            "derived": {str(k): v for k, v in (results.get("derived") or {}).items()},
            "confirmed": results.get("confirmed"), "closed": results.get("closed")}


def create_app(repo: Union[str, MapConfig, None] = None, dist_dir: Optional[str] = None,
               git: Optional[bool] = None, debounce_ms: int = DEFAULT_DEBOUNCE_MS,
               watch_ms: int = DEFAULT_WATCH_MS, watch: bool = True,
               batch_ms: int = DEFAULT_BATCH_MS) -> FastAPI:
    """``git``: None = on when the checkout has an ``origin`` remote (``--no-git`` = False).

    The watcher and the git writer start with the app's lifespan (uvicorn, or a
    ``with TestClient(app)`` block); without it writes still publish directly.
    """
    cfg = repo if isinstance(repo, MapConfig) else setup(repo)
    from server.store import (MEMBERSHIPS, PROJECT, PROJECT_ID, USER_BY_NAME, USERS, ApiError,
                              Store)  # after setup(): mapkit is importable now

    dist = dist_dir if dist_dir is not None else DEFAULT_DIST
    have_dist = os.path.isfile(os.path.join(dist, "index.html"))
    broker = Broker(build=_build_id(dist) if have_dist else None)
    banner = Banner()
    store = Store(cfg, on_change=broker.publish)
    store.banner = banner
    if git is None:
        git = has_origin(cfg.repo_root)
    writer: Optional[GitWriter] = None
    if git:
        items_rel = os.path.relpath(cfg.items_dir, cfg.repo_root).replace(os.sep, "/")
        writer = GitWriter(cfg.repo_root, banner, items_rel=items_rel,
                           debounce_ms=debounce_ms, lock=store._lock,
                           on_repair=store.invalidate, batch_ms=batch_ms)
        if writer.start():
            store.writer = writer
        else:
            store.read_only = banner.get()["message"]
    history = HistoryCache(cfg.repo_root)
    runbook_cache = nightshift.RunbookCache()
    nightly = NightlyCache()
    watcher = Watcher(store, broker.publish, watch_ms=watch_ms) if watch else None

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> Any:
        nightly.start()
        if watcher is not None:
            try:
                watcher.start()
                store.watcher = watcher
            except Exception:  # no inotify: writes still publish directly
                log.exception("jugglebot-map: file watcher failed to start")
        try:
            yield
        finally:
            nightly.stop()
            store.watcher = None
            if watcher is not None:
                watcher.stop()
            if writer is not None:
                writer.stop()
                writer.flush()  # do not strand an edit inside the debounce window

    app = FastAPI(title="jugglebot-map", version="0.1.0", lifespan=lifespan)
    # The Jugglebot GUI (another origin) files items from the browser. Auth is the
    # same as everywhere: no credentials, only the optional X-Dev-User header, which
    # is why it is an allowed header. Default (env unset) = no CORS at all.
    origins = [o.strip() for o in (os.environ.get("MAP_CORS_ORIGINS") or "").split(",") if o.strip()]
    if origins:
        app.add_middleware(CORSMiddleware, allow_origins=origins,
                           allow_methods=["GET", "POST", "PATCH", "OPTIONS"], allow_headers=["*"])
    app.state.store = store
    app.state.broker = broker
    app.state.config = cfg
    app.state.banner = banner
    app.state.writer = writer
    app.state.watcher = watcher
    app.state.nightly = nightly
    app.state.history = history

    @app.exception_handler(ApiError)
    async def _api_error(_request: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(exc.payload, status_code=exc.status)

    r = APIRouter()
    P = "/projects/{project_id}"

    def _load_sheet(name: str) -> Dict[str, Any]:
        from mapkit import sheet as sheetlib
        if not sheetlib.valid_name(name) or not os.path.exists(sheetlib.sheet_path(cfg.repo_root, name)):
            raise ApiError(404, {"detail": "no sheet %s" % name})
        try:
            return sheetlib.load_sheet(sheetlib.sheet_path(cfg.repo_root, name))
        except sheetlib.SheetError as exc:
            raise ApiError(422, {"detail": str(exc)})

    sheet_cache: Dict[str, Any] = {}
    sheet_parse_cache: Dict[str, Any] = {}

    def _stat_sig(path: str) -> Any:
        try:
            st = os.stat(path)
        except OSError:
            return None
        return (st.st_mtime_ns, st.st_size)

    def _sheet_sig(name: str) -> Any:
        """Everything a sheet payload's slow part is computed from, as file stats (no reads).

        The sheet, every Item file under map/ (an in-place edit changes a file's mtime and size,
        not the directory's), every OTHER sheet file (the live check reads them all) and the
        firmware source the check reads. An Item edit, a new sheet or a flash therefore changes
        the key, so a cached payload is never stale.

        The results files are left out, and so is the ``map/sheets`` directory's own stat (a
        results write is an atomic replace inside it): a step save must not throw the cached
        payload away. The check costs seconds on a loaded Jetson (it parses every sheet), so
        recomputing it after every save made each refetch slow, and a save waiting on the store
        lock behind it landed after the operator's NEXT save and reopened that step (BUG-206).
        Results are read fresh on every request instead (:func:`_sheet_payload`).
        """
        from mapkit import sheet as sheetlib
        map_dir = os.path.join(cfg.repo_root, "map")
        sheets_dir = os.path.dirname(sheetlib.sheet_path(cfg.repo_root, name))
        items = []
        try:
            for ent in sorted(os.listdir(map_dir)):
                path = os.path.join(map_dir, ent)
                if path == sheets_dir:
                    continue
                sig = _stat_sig(path)
                if sig is not None:
                    items.append((ent, sig))
        except OSError:
            pass
        sheets = []
        try:
            for ent in sorted(os.listdir(sheets_dir)):
                if ent.endswith(".yaml") and not ent.endswith(".results.yaml"):
                    sig = _stat_sig(os.path.join(sheets_dir, ent))
                    if sig is not None:
                        sheets.append((ent, sig))
        except OSError:
            pass
        return (_stat_sig(sheetlib.sheet_path(cfg.repo_root, name)),
                _stat_sig(map_dir), tuple(items), tuple(sheets),
                _stat_sig(os.path.join(cfg.repo_root, getattr(sheetlib, "FW_SOURCE", ""))))

    def _load_sheet_ro(name: str) -> Dict[str, Any]:
        """``_load_sheet`` memoised on the file's stat (the pure-Python YAML parse is ~190 ms).

        Read-only callers only (the save handler looks a step up and never mutates it).
        """
        from mapkit import sheet as sheetlib
        if not sheetlib.valid_name(name):
            return _load_sheet(name)
        sig = _stat_sig(sheetlib.sheet_path(cfg.repo_root, name))
        hit = sheet_parse_cache.get(name)
        if sig is not None and hit is not None and hit[0] == sig:
            return hit[1]
        out = _load_sheet(name)
        sheet_parse_cache[name] = (sig, out)
        return out

    def _sheet_payload(ix: Any, name: str) -> Dict[str, Any]:
        from mapkit import sheet as sheetlib
        if not sheetlib.valid_name(name):
            return _sheet_payload_uncached(ix, name)  # the 404
        try:  # always fresh: a save never invalidates the cached part (BUG-206)
            results = sheetlib.load_results(cfg.repo_root, name)
        except (sheetlib.SheetError, TypeError, ValueError, AttributeError) as exc:
            raise ApiError(422, {"detail": "unreadable sheet: %s" % (exc,)})
        # A sheet the debrief closed is a past Sitting: checking it against today's Items and
        # firmware only says it is old, and the check costs seconds. The closed flag is in the
        # key, so a sheet cached while open is rebuilt once when it closes.
        closed = bool(results.get("closed"))
        sig = (_sheet_sig(name), closed)
        hit = sheet_cache.get(name)
        if hit is not None and hit[0] == sig:
            out = dict(hit[1])  # a shallow copy: the cached payload never carries results
        else:
            out = _sheet_payload_uncached(ix, name, check=not closed)
            sheet_cache[name] = (sig, dict(out))
        out["results"] = _results_json(results)
        return out

    def _sheet_payload_uncached(ix: Any, name: str, check: bool = True) -> Dict[str, Any]:
        from mapkit import sheet as sheetlib
        raw = _load_sheet(name)
        try:
            out = sheetlib.enrich(raw, cfg.repo_root)
        except (sheetlib.SheetError, TypeError, ValueError, AttributeError) as exc:
            raise ApiError(422, {"detail": "unreadable sheet: %s" % (exc,)})
        for st in out.get("steps") or []:
            for sv in st.get("serves") or []:
                hits = ix.by_short.get(sv.get("item"), [])
                sv["task_id"] = hits[0].id if len(hits) == 1 else None
        # Full-object rule: the lean-sheet fields are always present, null/empty where the sheet has none.
        out["rules"] = list(out.get("rules") or [])
        out["abort"] = out.get("abort") or None
        out["after"] = list(out.get("after") or [])
        out["omitted"] = list(out.get("omitted") or [])
        from mapkit import sitting as sittinglib
        for entry in out["after"] + out["omitted"]:
            # the footer lists link and colour like a serves row: the by-short-ID lookup, never Index.resolve
            hits = ix.by_short.get(entry.get("item"), [])
            node = hits[0] if len(hits) == 1 else None
            item = node.item if node is not None else None
            entry["task_id"] = node.id if item is not None else None
            entry["kind"] = item.kind if item is not None else None
            entry["stem"] = "%s-%s" % (item.kind, item.slug) if item is not None else None
            entry["title"] = item.title if item is not None else ""
            entry["is_open"] = bool(item is not None and item.status in sittinglib.OPEN_STATUSES)
        for st in out.get("steps") or []:
            st["stop_if"] = st.get("stop_if") or None
            st["record"] = st.get("record") or None
            # copies: enrich shares the action dicts with the raw sheet that check_sheet validates
            st["actions"] = [dict(a, label=a.get("label") or None, fallback=a.get("fallback") or None)
                             for a in st.get("actions") or []]
        out["name"] = name
        out["state_help"] = dict(getattr(sheetlib, "STATE_HELP", {}) or {})
        # The sheet against the Items and firmware as they are NOW: a flash or a new Sitting
        # section after the sheet was written shows as a banner, not as a silently stale step.
        checker = getattr(sheetlib, "check_sheet", None) if check else None
        try:
            out["check_errors"] = list(checker(raw, cfg.repo_root, live=True)) if checker is not None else []
        except Exception as exc:  # noqa: BLE001 - a check that cannot run is itself a warning
            out["check_errors"] = ["the sheet check could not run: %s" % (exc,)]
        return out

    def _project(project_id: str) -> None:
        if project_id != PROJECT_ID:
            raise ApiError(404, {"detail": "project not found"})

    def _me(request: Request) -> Dict[str, Any]:
        return USER_BY_NAME.get((request.headers.get("X-Dev-User") or "harrison").lower(), USERS[0])

    # --- users ----------------------------------------------------------------
    @r.get("/users", response_model=List[User])
    def list_users() -> Any:
        return USERS

    @r.get("/users/me", response_model=User)
    def get_me(request: Request) -> Any:
        return _me(request)

    @r.patch("/users/me", response_model=User)
    async def patch_me(request: Request) -> Any:
        me = _me(request)
        me.update({k: v for k, v in (await _json_body(request)).items() if k in ("color", "dark_mode")})
        return me

    # --- projects -------------------------------------------------------------
    @r.get("/projects", response_model=List[Project])
    def list_projects() -> Any:
        return [PROJECT]

    @r.get(P, response_model=Project)
    def get_project(project_id: str) -> Any:
        _project(project_id)
        return PROJECT

    @r.get(P + "/memberships", response_model=List[Membership])
    def memberships(project_id: str) -> Any:
        _project(project_id)
        return MEMBERSHIPS

    # --- tasks ------------------------------------------------------------------
    @r.get(P + "/tasks", response_model=List[Task])
    def list_tasks(project_id: str) -> Any:
        _project(project_id)
        return store.tasks()

    @r.post(P + "/tasks", response_model=Task, status_code=201)
    async def create_task(project_id: str, request: Request) -> Any:
        _project(project_id)
        user = (request.headers.get("X-Dev-User") or "harrison").lower()
        return store.create(await _json_body(request), user=user)

    @r.get(P + "/tasks/{task_id}", response_model=TaskDetail)
    def get_task(project_id: str, task_id: str) -> Any:
        _project(project_id)
        return store.task_detail(task_id)

    @r.get(P + "/tasks/{task_id}/history")
    def task_history(project_id: str, task_id: str) -> Any:
        _project(project_id)
        with store._lock:
            ix = store.index()
            node = store._node(ix, task_id)  # 404s an unknown id: nothing request-supplied reaches git
            path = node.path
            links = [str(x) for x in ((node.item.meta.get("links") or []) if node.item else [])]
        return history.get(node.id, path, links)  # canonical uuid: BUG-12 and its uuid share one entry

    @r.patch(P + "/tasks/{task_id}", response_model=Task)
    async def patch_task(project_id: str, task_id: str, request: Request) -> Any:
        _project(project_id)
        body = await _json_body(request)
        return store.update(task_id, body, token=request.query_params.get("if_unchanged_since"))

    @r.delete(P + "/tasks/{task_id}", status_code=204)
    async def delete_task(project_id: str, task_id: str, request: Request) -> Response:
        _project(project_id)
        store.delete(task_id, token=_token(request, await _json_body(request)))
        return Response(status_code=204)

    # --- dependencies -----------------------------------------------------------
    @r.get(P + "/dependencies", response_model=List[Dependency])
    def list_dependencies(project_id: str) -> Any:
        _project(project_id)
        return store.dependencies()

    @r.post(P + "/dependencies", response_model=Dependency, status_code=201)
    async def add_dependency(project_id: str, request: Request) -> Any:
        _project(project_id)
        b = await _json_body(request)
        return store.add_dependency(b.get("blocker_id"), b.get("blocked_id"))

    @r.delete(P + "/dependencies/{dep_id}", status_code=204)
    def delete_dependency(project_id: str, dep_id: str) -> Response:
        _project(project_id)
        store.delete_dependency(dep_id)
        return Response(status_code=204)

    # --- glossary (read-only: GLOSSARY.md changes only through the glossary skills) ---
    @r.get(P + "/glossary", response_model=Glossary)
    def get_glossary(project_id: str) -> Any:
        _project(project_id)
        return _glossary(cfg.repo_root)

    # --- quiet stubs (prototype parity) ----------------------------------------
    @r.get("/users/me/tasks")
    def my_tasks() -> Any:
        return []

    @r.get("/users/me/notifications")
    def notifications() -> Any:
        return []

    @r.get("/users/me/notifications/unread_count", response_model=Count)
    def unread_count() -> Any:
        return {"count": 0}

    @r.get("/users/me/notifications/stream")
    def notifications_stream() -> Any:
        raise ApiError(404, {"detail": "no notification stream"})

    @r.post(P + "/undo")
    def undo(project_id: str) -> Any:
        raise ApiError(404, {"detail": "Nothing to undo"})

    @r.get(P + "/tasks/{task_id}/comments")
    def comments(project_id: str, task_id: str) -> Any:
        return []

    # --- nightly status (cached; a request never touches the disk) -------------
    @r.get("/nightly")
    def nightly_status() -> Any:
        return nightly.status()

    @r.get("/nightly/latest")
    def nightly_latest() -> Any:
        text = nightly.latest()
        if text is None:
            raise ApiError(404, {"detail": "no latest.md"})
        return PlainTextResponse(text, media_type="text/markdown")

    # --- night shift (reports read on request; answers go through store.update) --
    @r.get("/night-shift/reports", response_model=List[NightShiftReport])
    def night_reports() -> Any:
        return nightshift.list_reports(cfg.repo_root)

    @r.get("/night-shift/runs", response_model=List[NightShiftRun])
    def night_runs() -> Any:
        return nightshift.list_runs(cfg.repo_root)

    @r.get("/night-shift/reports/{date}")
    def night_report(date: str) -> Any:
        try:
            text = nightshift.read_report(cfg.repo_root, date)
        except ValueError:
            raise ApiError(400, {"detail": "date must be YYYY-MM-DD"})
        if text is None:
            raise ApiError(404, {"detail": "no report for " + date})
        with store._lock:  # the questions table gains each ticket's live answer (BUG-46)
            text = nightshift.annotate_answers(text, store.index(), cfg.repo_root)
        return PlainTextResponse(text, media_type="text/markdown")

    @r.get("/night-shift/questions", response_model=List[NightShiftQuestion])
    def night_questions() -> Any:
        with store._lock:
            return nightshift.open_questions(store.index(), cfg.repo_root)

    @r.get("/night-shift/summary", response_model=NightShiftSummary)
    def night_summary() -> Any:
        reports = nightshift.list_reports(cfg.repo_root)
        with store._lock:
            n = len(nightshift.open_questions(store.index(), cfg.repo_root))
        return {"latest_date": reports[0]["date"] if reports else None, "open_questions": n}

    @r.post("/night-shift/questions/{task_id}/answer", response_model=Task)
    async def night_answer(task_id: str, request: Request) -> Any:
        from mapkit.items import has_answer
        body = await _json_body(request)
        answer = body.get("answer")
        if not isinstance(answer, str) or not answer.strip():
            raise ApiError(422, {"detail": "answer must be non-empty text"})
        with store._lock:  # check and write under one lock: no double answer
            ix = store.index()
            node = store._node(ix, task_id, write=True)
            t = ix.task(node, cfg.repo_root)
            if node.kind != "ticket" or t["ticket_type"] != "question":
                raise ApiError(422, {"detail": "not a question ticket"})
            if t["status"] != "open" or has_answer(node.item.body):
                raise ApiError(409, {"detail": "question already answered"})
            patch = {"status": "complete",
                     "description": t["description"] + "\n\n## Answer\n\n" + answer.strip()}
            if body.get("if_unchanged_since"):
                patch["if_unchanged_since"] = body["if_unchanged_since"]
            return store.update(node.id, patch)

    # --- next sitting runbook (hardware Items' ## Sitting sections) -------------
    @r.get("/runbook", response_model=Runbook)
    def runbook() -> Any:
        return runbook_cache.get(store, cfg.repo_root)  # off the store lock (RunbookCache)

    @r.post("/runbook/{task_id}/result", response_model=Task)
    async def runbook_result(task_id: str, request: Request) -> Any:
        """Append ``## Sitting result (<date>)`` (or ``(<date> HH:MM)``) to the Item through ``store.update``.

        A second result for the same date is allowed and appended as another section
        (a re-run the same day is real data); nothing is overwritten. The optional ``time``
        (``HH:MM``, the operator's local time at Save) goes into the heading when the checkout's
        ``append_sitting_result`` takes it; an older checkout drops it.
        """
        import inspect
        from mapkit import sitting
        from mapkit.sitting import append_sitting_result
        # The checkout's mapkit owns the verdict set (``pending`` = flown, the verdict needs the
        # logs); an older checkout without ``VERDICTS`` accepts pass and fail only.
        verdicts = tuple(getattr(sitting, "VERDICTS", ("pass", "fail")))
        body = await _json_body(request)
        date, verdict, notes = body.get("date"), body.get("verdict"), body.get("notes", "")
        if not isinstance(date, str) or not nightshift.DATE_RE.match(date):
            raise ApiError(422, {"detail": "date must be YYYY-MM-DD"})
        if verdict not in verdicts:
            raise ApiError(422, {"detail": "verdict must be one of: " + ", ".join(verdicts)})
        if not isinstance(notes, str):
            raise ApiError(422, {"detail": "notes must be text"})
        time = body.get("time")
        if time is not None and not (isinstance(time, str) and re.match(r"^\d{2}:\d{2}$", time)):
            raise ApiError(422, {"detail": "time must be HH:MM"})
        kwargs: Dict[str, Any] = {}
        if time is not None and "time" in inspect.signature(append_sitting_result).parameters:
            kwargs["time"] = time
        with store._lock:
            ix = store.index()
            node = store._node(ix, task_id, write=True)
            if node.item is None or node.item.meta.get("hardware") not in nightshift.RIGS:
                raise ApiError(422, {"detail": "not a hardware Item"})
            t = ix.task(node, cfg.repo_root)
            patch = {"description": append_sitting_result(t["description"], date, verdict, notes, **kwargs)}
            if body.get("if_unchanged_since"):
                patch["if_unchanged_since"] = body["if_unchanged_since"]
            return store.update(node.id, patch)

    # --- Sitting sheets (IDEA-19): one ordered page for one Sitting ---------------
    @r.get("/sheets")
    def sheets_list() -> Any:
        from mapkit import sheet as sheetlib
        rows = sheetlib.list_sheets(cfg.repo_root)
        for row in rows:  # full-object rule: a mapkit older than closed_at omits it
            row.setdefault("closed_at", None)
        return {"sheets": rows}

    @r.get("/sheets/{name}")
    def sheets_get(name: str) -> Any:
        with store._lock:
            return _sheet_payload(store.index(), name)

    @r.post("/sheets/{name}/steps/{n}")
    async def sheets_save_step(name: str, n: int, request: Request) -> Any:
        """Save step ``n``'s notes into the results file. Notes only: no verdict, and nothing is
        written into an Item (the debrief derives verdicts from the logs; C9). The results file's
        commit is batched; saving the step that completes a Launch group flushes it. ``time`` is HH:MM or
        HH:MM:SS (the app sends seconds since FEAT-75); the step's ``saved_at`` is ``<date> <time>``."""
        from mapkit import sheet as sheetlib
        body = await _json_body(request)
        date, time = body.get("date"), body.get("time")
        if not isinstance(date, str) or not nightshift.DATE_RE.match(date):
            raise ApiError(422, {"detail": "date must be YYYY-MM-DD"})
        # a step's saved_at may carry seconds (FEAT-75): the Sitting-times reader assigns steps to the second
        if time is not None and not (isinstance(time, str) and re.match(r"^\d{2}:\d{2}(:\d{2})?$", time)):
            raise ApiError(422, {"detail": "time must be HH:MM or HH:MM:SS"})
        status, comments, verdicts = body.get("status"), body.get("comments", ""), body.get("verdicts") or {}
        if status is not None and not isinstance(status, str):
            raise ApiError(422, {"detail": "status must be text"})
        if not isinstance(comments, str):
            raise ApiError(422, {"detail": "comments must be text"})
        if not isinstance(verdicts, dict) or not all(
                isinstance(k, str) and isinstance(v, dict) and isinstance(v.get("notes", ""), str)
                for k, v in verdicts.items()):
            raise ApiError(422, {"detail": "verdicts must map an Item ID to {notes}"})
        try:  # the range check, before anything is written
            datetime.date(int(date[:4]), int(date[5:7]), int(date[8:10]))
        except ValueError as exc:
            raise ApiError(422, {"detail": str(exc)})
        with store._lock:
            store._writable()
            sheet = _load_sheet_ro(name)
            results = sheetlib.load_results(cfg.repo_root, name)
            try:  # pure: a bad request writes nothing
                new = sheetlib.apply_step_result(sheet, results, n, status, comments, verdicts,
                                                 date if time is None else "%s %s" % (date, time))
            except sheetlib.SheetError as exc:
                raise ApiError(422, {"detail": str(exc)})
            ix = store.index()
            for item_id in verdicts:
                hits = ix.by_short.get(item_id, [])
                if len(hits) != 1 or hits[0].item is None:
                    raise ApiError(422, {"detail": "%s is not an Item" % item_id})
            path = sheetlib.write_results(cfg.repo_root, name, new)
            store._commit(path, "Sitting sheet %s" % name, batch=True, step=n)
            ends_group = _ends_launch_group(sheet, n)
            out = _results_json(new)
        if ends_group and store.writer is not None:
            store.writer.flush_async()  # a Launch group is done: commit the batch now
        return out

    @r.post("/sheets/{name}/close")
    async def sheets_close(name: str) -> Any:
        """End Sitting: commit and push whatever the batch holds, and answer when it has landed."""
        _load_sheet_ro(name)  # the 404
        if store.writer is None:
            return {"name": name, "flushed": False, "git": False}
        ok = await run_in_threadpool(store.writer.flush)
        return {"name": name, "flushed": bool(ok), "git": True, "error": store.writer.last_error}

    # --- health and events ----------------------------------------------------
    @r.get("/health", response_model=Health)
    def health() -> Any:
        return store.health()

    @r.get("/events")
    def events() -> StreamingResponse:
        return StreamingResponse(broker.stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    app.include_router(r, prefix="/api/v1")
    app.include_router(r)

    # --- the built frontend ---------------------------------------------------
    if have_dist:
        index_html = os.path.join(dist, "index.html")

        @app.middleware("http")
        async def spa_fallback(request: Request, call_next: Any) -> Any:
            path = request.url.path
            if request.method == "GET" and not path.startswith("/api/") \
                    and "text/html" in request.headers.get("accept", ""):
                candidate = os.path.normpath(os.path.join(dist, path.lstrip("/")))
                # no-cache: a page opening a newly deployed build must get the new index.html.
                if candidate.startswith(dist) and os.path.isfile(candidate):
                    return FileResponse(candidate, headers=NO_CACHE)
                return FileResponse(index_html, headers=NO_CACHE)
            return await call_next(request)

        app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
    else:
        log.warning(BUILD_HINT)

        @app.get("/", response_class=PlainTextResponse)
        def no_build() -> str:
            return BUILD_HINT

    app.state.have_dist = have_dist
    return app
