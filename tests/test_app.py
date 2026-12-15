import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend import main, narration, savant, store
from backend.svg import validate_svg


SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><circle cx="50" cy="50" r="20" fill="#ff0000"><animate attributeName="opacity" from="0" to="1" dur="1s" fill="freeze"/></circle></svg>'
HTML = '<!doctype html><html><head></head><body><svg></svg><script>window.renderAt = function(t) {};</script></body></html>'


class FakeFiles:
    def __init__(self):
        self.fail_delete = False
        self.uploads = []
        self.deleted = []

    def create(self, **kwargs):
        self.uploads.append(kwargs)
        return SimpleNamespace(id="file_123")

    def retrieve(self, _file_id):
        return SimpleNamespace(status="processed")

    def delete(self, file_id):
        if self.fail_delete:
            raise RuntimeError("delete failed")
        self.deleted.append(file_id)
        return SimpleNamespace(deleted=True)


class FakeResponses:
    def __init__(self):
        self.calls = []
        self.invalid = False
        self.result = None

    def create(self, **kwargs):
        self.calls.append(kwargs)
        html = "" if self.invalid else HTML
        result = self.result if self.result is not None else {
            "title": "Test", "scenes": [{"narration": "A test scene.", "html": html, "duration": 8}],
        }
        return SimpleNamespace(status="completed", id=f"response_{len(self.calls)}", output_text=json.dumps(result))


@pytest.fixture
def api(monkeypatch, tmp_path):
    monkeypatch.setenv("SAVANT_DB_PATH", str(tmp_path / "sessions.sqlite3"))
    fake = SimpleNamespace(files=FakeFiles(), responses=FakeResponses())
    monkeypatch.setattr(savant, "client", lambda: fake)
    with TestClient(main.app) as test_client:
        yield test_client, fake


def create_session(client, name="source.pdf", content=b"document", style="vector"):
    return client.post("/api/sessions", files={"file": (name, content)}, data={"style": style})


def test_persistent_session_and_followup_context(api):
    client, fake = api
    response = create_session(client)
    assert response.status_code == 201
    sid = response.json()["id"]
    initial = client.post(f"/api/sessions/{sid}/generate", json={})
    assert initial.status_code == 200
    assert fake.responses.calls[0]["input"][0] == {"type": "input_file", "file_id": "file_123"}
    answer = client.post(f"/api/sessions/{sid}/generate", json={"question": "Why?", "scene_index": 0, "scene_time": 3.5})
    assert answer.status_code == 200
    assert fake.responses.calls[1]["previous_response_id"] == "response_1"
    assert "scene 1, 3.50 seconds" in fake.responses.calls[1]["input"]
    assert "A test scene." in fake.responses.calls[1]["input"]
    assert initial.json()["turns"][0]["version"] == 1
    assert len(client.get(f"/api/sessions/{sid}").json()["turns"]) == 2
    with TestClient(main.app) as restarted:
        assert restarted.get(f"/api/sessions/{sid}").json()["turns"][1]["question"] == "Why?"
    assert fake.responses.calls[1]["instructions"] == fake.responses.calls[0]["instructions"]
    followup = client.post(f"/api/sessions/{sid}/generate", json={
        "question": "And then?", "turn_index": 1, "scene_index": 0, "scene_time": 2,
    })
    assert followup.status_code == 200
    assert "an animated answer to: Why? at scene 1, 2.00 seconds" in fake.responses.calls[2]["input"]


def stream_events(response):
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def test_chapter_outline_generation_and_branch_context(api, monkeypatch):
    client, _ = api
    sid = create_session(client).json()["id"]
    chapters = [{"title": "First", "scope": "Opening"}, {"title": "Second", "scope": "Ending"}]
    requests = []

    async def outline(session):
        requests.append(savant.chapter_arguments(session))
        yield {"type": "result", "response_id": "outline", "result": chapters}

    async def generate(session, question, scene_index, scene_time, turn_index, chapter_index=None):
        requests.append(savant.request_arguments(session, question, scene_index, scene_time, turn_index, chapter_index))
        yield {"type": "result", "response_id": f"result_{len(requests)}", "result": {
            "version": 1, "title": "Test", "scenes": [{"narration": "Test", "html": HTML, "duration": 8}],
        }}

    monkeypatch.setattr(savant, "stream_chapters", outline)
    monkeypatch.setattr(savant, "stream_generate", generate)
    planned = stream_events(client.post(f"/api/sessions/{sid}/chapters/stream"))[-1]["session"]
    assert planned["chapters"] == chapters
    assert requests[0]["reasoning"] == {"effort": "low"}
    assert requests[0]["input"][0]["file_id"] == "file_123"
    assert client.get(f"/api/sessions/{sid}").json()["chapters"] == chapters
    second = stream_events(client.post(f"/api/sessions/{sid}/generate/stream", json={"chapter_index": 1}))[-1]["session"]
    assert second["turns"][0]["chapter_index"] == 1
    assert "_response_id" not in second["turns"][0]
    assert requests[1]["previous_response_id"] == "outline"
    assert "Second" in requests[1]["input"] and "Ending" in requests[1]["input"]
    first = stream_events(client.post(f"/api/sessions/{sid}/generate/stream", json={"chapter_index": 0}))[-1]["session"]
    assert first["turns"][1]["chapter_index"] == 0
    assert requests[2]["previous_response_id"] == "outline"
    answer = stream_events(client.post(f"/api/sessions/{sid}/generate/stream", json={
        "question": "Why?", "turn_index": 0, "scene_index": 0, "scene_time": 2,
    }))[-1]["session"]
    assert answer["turns"][2]["chapter_index"] == 1
    assert requests[3]["previous_response_id"] == "result_2"
    assert requests[3]["reasoning"] == {"effort": "low"}
    assert "chapter 2, Second" in requests[3]["input"]
    duplicate = stream_events(client.post(f"/api/sessions/{sid}/generate/stream", json={"chapter_index": 1}))
    assert duplicate[-1]["type"] == "error"
    assert len(client.get(f"/api/sessions/{sid}").json()["turns"]) == 3


def test_chapter_outline_failure_can_be_retried(api, monkeypatch):
    client, _ = api
    sid = create_session(client).json()["id"]

    async def broken(_session):
        yield {"type": "delta", "text": "partial"}
        raise RuntimeError("outline failed")

    monkeypatch.setattr(savant, "stream_chapters", broken)
    assert stream_events(client.post(f"/api/sessions/{sid}/chapters/stream"))[-1]["type"] == "error"
    assert client.get(f"/api/sessions/{sid}").json()["chapters"] is None

    async def fixed(_session):
        yield {"type": "result", "response_id": "outline", "result": [{"title": "One", "scope": "All"}]}

    monkeypatch.setattr(savant, "stream_chapters", fixed)
    assert stream_events(client.post(f"/api/sessions/{sid}/chapters/stream"))[-1]["type"] == "complete"


def test_chapter_output_must_be_nonempty():
    with pytest.raises(ValueError):
        savant.parse_chapters("id", '{"chapters":[]}')
    assert savant.parse_chapters("id", '{"chapters":[{"title":"One","scope":"Start"}]}')[1][0]["title"] == "One"


def test_chapter_migration_preserves_legacy_sessions(monkeypatch, tmp_path):
    monkeypatch.setenv("SAVANT_DB_PATH", str(tmp_path / "legacy.sqlite3"))
    with store.connect() as db:
        db.execute("""CREATE TABLE sessions (
            id TEXT PRIMARY KEY, filename TEXT NOT NULL, file_id TEXT NOT NULL,
            is_image INTEGER NOT NULL, style TEXT NOT NULL, response_id TEXT,
            turns TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'ready',
            initial_prompt TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
        db.execute("INSERT INTO sessions (id, filename, file_id, is_image, style, response_id) VALUES ('old', 'a.txt', 'f', 0, 'graph', 'prior')")
    store.initialize()
    store.initialize()
    session = store.get_session("old")
    assert session["response_id"] == "prior"
    assert session["chapters"] is None


def test_streaming_generation_preserves_context_and_commits(api, monkeypatch):
    client, _ = api
    response = client.post(
        "/api/sessions?defer_processing=true",
        files={"file": ("source.pdf", b"document")},
        data={"style": "graph", "initial_prompt": "Focus on the conclusion"},
    )
    assert response.status_code == 201
    assert response.json()["status"] == "processing"
    sid = response.json()["id"]
    calls = []

    async def stream(session, question, scene_index, scene_time, turn_index):
        calls.append((session["response_id"], question, scene_index, scene_time, turn_index))
        yield {"type": "status", "stage": "reasoning"}
        yield {"type": "delta", "text": '{"scenes":'}
        yield {"type": "result", "response_id": f"response_{len(calls)}", "result": {
            "version": 1, "title": "Test",
            "scenes": [{"narration": "Test", "html": HTML, "duration": 8}],
        }}

    monkeypatch.setattr(savant, "stream_generate", stream)
    initial = client.post(f"/api/sessions/{sid}/generate/stream", json={})
    events = stream_events(initial)
    assert [event.get("stage") for event in events if event["type"] == "status"] == [
        "processing", "waiting", "reasoning", "saving",
    ]
    assert events[-1]["session"]["turns"][0]["scenes"][0]["html"] == HTML
    followup = client.post(f"/api/sessions/{sid}/generate/stream", json={
        "question": "Why?", "turn_index": 0, "scene_index": 0, "scene_time": 3,
    })
    assert stream_events(followup)[-1]["type"] == "complete"
    assert calls == [(None, None, None, None, 0), ("response_1", "Why?", 0, 3.0, 0)]
    assert len(client.get(f"/api/sessions/{sid}").json()["turns"]) == 2


def test_stream_failure_preserves_session_and_releases_lock(api, monkeypatch):
    client, _ = api
    sid = create_session(client).json()["id"]

    async def stream(*_args):
        yield {"type": "delta", "text": "partial"}
        raise RuntimeError("stream disconnected")

    monkeypatch.setattr(savant, "stream_generate", stream)
    events = stream_events(client.post(f"/api/sessions/{sid}/generate/stream", json={}))
    assert events[-2]["text"] == "partial"
    assert "stream disconnected" in events[-1]["message"]
    assert client.get(f"/api/sessions/{sid}").json()["turns"] == []
    lock = main.session_lock(sid)
    assert lock.acquire(blocking=False)
    try:
        busy = stream_events(client.post(f"/api/sessions/{sid}/generate/stream", json={}))
        assert "Another operation" in busy[0]["message"]
    finally:
        lock.release()


def test_savant_stream_uses_timeout_and_completed_response(monkeypatch):
    calls = {}
    data = json.dumps({
        "title": "Test", "scenes": [{"narration": "Test", "html": HTML, "duration": 8}],
    })

    class FakeStream:
        def __aiter__(self):
            async def events():
                yield SimpleNamespace(type="response.output_item.added", item=SimpleNamespace(type="reasoning"))
                yield SimpleNamespace(type="response.output_text.delta", delta=data[:20])
                yield SimpleNamespace(type="response.output_text.delta", delta=data[20:])
                yield SimpleNamespace(type="response.completed", response=SimpleNamespace(id="response_1", status="completed"))
            return events()

        async def close(self):
            calls["closed"] = True

    class FakeAsyncClient:
        def __init__(self, **kwargs):
            calls["client"] = kwargs
            self.responses = self

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def create(self, **kwargs):
            calls["request"] = kwargs
            return FakeStream()

    monkeypatch.setenv("SUBQ_API_KEY", "synthetic-test-key")
    monkeypatch.setattr(savant, "AsyncOpenAI", FakeAsyncClient)
    session = {"response_id": None, "file_id": "file_1", "is_image": False, "style": "graph", "initial_prompt": ""}

    async def collect():
        return [event async for event in savant.stream_generate(session, None)]

    events = asyncio.run(collect())
    assert calls["client"]["timeout"] == 600
    assert calls["client"]["max_retries"] == 0
    assert calls["request"]["stream"] is True
    assert calls["request"]["input"][0]["file_id"] == "file_1"
    assert calls["closed"]
    assert events[0]["stage"] == "reasoning"
    assert events[-1]["result"]["scenes"][0]["html"] == HTML


@pytest.mark.parametrize("event", [
    SimpleNamespace(type="response.incomplete", response=SimpleNamespace(
        incomplete_details=SimpleNamespace(reason="max_output_tokens")
    )),
    SimpleNamespace(type="response.failed", response=SimpleNamespace(
        error=SimpleNamespace(message="provider error")
    )),
    None,
])
def test_savant_stream_does_not_commit_incomplete_response(monkeypatch, event):
    class FakeStream:
        def __aiter__(self):
            async def events():
                yield SimpleNamespace(type="response.output_text.delta", delta="partial")
                if event is not None:
                    yield event
            return events()

        async def close(self):
            pass

    class FakeAsyncClient:
        def __init__(self, **_kwargs):
            self.responses = self

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def create(self, **_kwargs):
            return FakeStream()

    monkeypatch.setenv("SUBQ_API_KEY", "synthetic-test-key")
    monkeypatch.setattr(savant, "AsyncOpenAI", FakeAsyncClient)
    session = {"response_id": None, "file_id": "file_1", "is_image": False, "style": "graph", "initial_prompt": ""}

    async def collect():
        return [item async for item in savant.stream_generate(session, None)]

    with pytest.raises(ValueError):
        asyncio.run(collect())


def test_selected_skill_is_sent_with_document_and_followups(api):
    client, fake = api
    skills = client.get("/api/skills").json()
    assert {"id": "graph", "label": "Graph"} in skills
    assert len(skills) == 16
    sid = create_session(client, style="graph").json()["id"]
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 200
    first = fake.responses.calls[0]
    assert first["input"][0] == {"type": "input_file", "file_id": "file_123"}
    assert "One number, one line" in first["instructions"]
    assert client.post(f"/api/sessions/{sid}/generate", json={"question": "Explain it"}).status_code == 200
    assert "One number, one line" in fake.responses.calls[1]["instructions"]
    assert fake.responses.calls[1]["previous_response_id"] == "response_1"
    assert create_session(client, style="..\\graph").status_code == 400


def test_initial_prompt_is_persisted_and_only_sent_on_initial_turn(api):
    client, fake = api
    response = client.post(
        "/api/sessions",
        files={"file": ("source.pdf", b"document")},
        data={"style": "graph", "initial_prompt": "  Focus on the conclusion.  "},
    )
    assert response.status_code == 201
    sid = response.json()["id"]
    assert client.get(f"/api/sessions/{sid}").json()["initial_prompt"] == "Focus on the conclusion."
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 200
    assert "Focus on the conclusion." in fake.responses.calls[0]["input"][1]["text"]
    assert client.post(f"/api/sessions/{sid}/generate", json={"question": "Why?"}).status_code == 200
    assert "Focus on the conclusion." not in fake.responses.calls[1]["input"]


def test_existing_sessions_are_preserved_when_adding_initial_prompt(monkeypatch, tmp_path):
    monkeypatch.setenv("SAVANT_DB_PATH", str(tmp_path / "old.sqlite3"))
    with store.connect() as db:
        db.execute("""CREATE TABLE sessions (
            id TEXT PRIMARY KEY, filename TEXT NOT NULL, file_id TEXT NOT NULL,
            is_image INTEGER NOT NULL, style TEXT NOT NULL, response_id TEXT,
            turns TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'ready',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
        db.execute("INSERT INTO sessions (id, filename, file_id, is_image, style) VALUES ('old', 'a.txt', 'f', 0, 'graph')")
    store.initialize()
    store.initialize()
    assert store.get_session("old")["initial_prompt"] == ""


def test_alias_includes_target_skill_guidance():
    guidance = savant.style_instructions("zach-3d-films")
    assert "## The engine" in guidance
    assert "# /zach-3d-films" in guidance
    assert "zach-d-films/engine/src/main.js" in guidance


@pytest.mark.parametrize("skill", savant.available_skills())
def test_each_skill_includes_browser_reference(skill):
    guidance = savant.style_instructions(skill)
    assert f"Selected animation skill: {skill}." in guidance
    assert "Reference file:" in guidance


def test_image_input_and_failed_generation_does_not_commit(api):
    client, fake = api
    sid = create_session(client, "image.png").json()["id"]
    fake.responses.invalid = True
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 502
    assert client.get(f"/api/sessions/{sid}").json()["turns"] == []
    assert fake.responses.calls[0]["input"][0]["type"] == "input_image"
    fake.responses.invalid = False
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 200
    assert "previous_response_id" not in fake.responses.calls[1]


@pytest.mark.parametrize("scene", [
    {"narration": "Test", "html": "", "duration": 5},
    {"narration": "Test", "html": HTML, "duration": 0},
    {"narration": "Test", "html": HTML, "duration": 121},
    {"narration": "Test", "html": HTML, "duration": True},
])
def test_invalid_html_scenes_do_not_commit(api, scene):
    client, fake = api
    sid = create_session(client).json()["id"]
    fake.responses.result = {"title": "Test", "scenes": [scene]}
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 502
    assert client.get(f"/api/sessions/{sid}").json()["turns"] == []


def test_html_is_returned_without_rewriting_or_markup_validation(api):
    client, fake = api
    sid = create_session(client).json()["id"]
    html = '<div class="from-savant">Unchanged</div>'
    fake.responses.result = {"title": "Test", "scenes": [{"narration": "Test", "html": html, "duration": 5}]}
    response = client.post(f"/api/sessions/{sid}/generate", json={})
    assert response.status_code == 200
    assert response.json()["turns"][0]["scenes"][0]["html"] == html


def test_animation_assets_are_available_to_sandboxed_iframes(api):
    client, _ = api
    for name in ("gsap.min.js", "three.min.js", "inter-500-normal.woff2"):
        response = client.get(f"/api/animation-assets/{name}", headers={"Origin": "null"})
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == "*"
        assert response.content
    assert client.get("/api/animation-assets/other.js", headers={"Origin": "null"}).status_code == 404
    assert client.get("/api/sessions", headers={"Origin": "null"}).status_code == 403


def test_failed_delete_can_be_retried(api):
    client, fake = api
    sid = create_session(client).json()["id"]
    fake.files.fail_delete = True
    assert client.delete(f"/api/sessions/{sid}").status_code == 502
    assert client.get(f"/api/sessions/{sid}").json()["status"] == "deleting"
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 409
    fake.files.fail_delete = False
    assert client.delete(f"/api/sessions/{sid}").status_code == 200
    assert fake.files.deleted == ["file_123"]
    assert client.get(f"/api/sessions/{sid}").status_code == 404


def test_processing_failure_is_recoverable(api, monkeypatch):
    client, _ = api
    def fail_processing(*_args):
        raise RuntimeError("processing failed")

    original = savant.wait_for_file
    monkeypatch.setattr(savant, "wait_for_file", fail_processing)
    assert create_session(client).status_code == 502
    saved = client.get("/api/sessions").json()
    assert len(saved) == 1
    assert saved[0]["status"] == "processing"
    monkeypatch.setattr(savant, "wait_for_file", original)
    sid = saved[0]["id"]
    response = client.post(f"/api/sessions/{sid}/generate", json={})
    assert response.status_code == 200
    assert response.json()["status"] == "ready"


def test_file_validation_and_concurrent_operations(api):
    client, _ = api
    assert create_session(client, "bad.exe").status_code == 400
    assert create_session(client, "empty.txt", b"").status_code == 413
    assert create_session(client, "large.png", b"x" * (10 * 1024 * 1024 + 1)).status_code == 413
    sid = create_session(client).json()["id"]
    lock = main.session_lock(sid)
    lock.acquire()
    try:
        assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 409
        assert client.delete(f"/api/sessions/{sid}").status_code == 409
    finally:
        lock.release()


def test_invalid_playback_position_is_rejected(api):
    client, fake = api
    sid = create_session(client).json()["id"]
    assert client.post(f"/api/sessions/{sid}/generate", json={}).status_code == 200
    for position in (
        {"scene_index": 0},
        {"scene_index": 2, "scene_time": 0},
        {"scene_index": 0, "scene_time": 9},
        {"turn_index": 1, "scene_index": 0, "scene_time": 0},
        {"turn_index": 1},
    ):
        assert client.post(f"/api/sessions/{sid}/generate", json={"question": "Why?", **position}).status_code == 400
    assert len(fake.responses.calls) == 1


@pytest.mark.parametrize("svg", [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" onload="alert(1)"/>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><image href="https://example.com/a"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect fill="url(https://example.com)"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x "x">]><svg xmlns="http://www.w3.org/2000/svg"/>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><animate attributeName="href" from="0" to="1" dur="1s"/></svg>',
])
def test_unsafe_svg_rejected(svg):
    with pytest.raises(ValueError):
        validate_svg(svg)


def test_safe_svg_accepted():
    assert "animate" in validate_svg(SVG)


def test_missing_or_invalid_viewbox_rejected():
    with pytest.raises(ValueError):
        validate_svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 450"/>')


def test_scene_narration_and_failure(api, monkeypatch):
    client, _ = api
    sid = create_session(client).json()["id"]
    client.post(f"/api/sessions/{sid}/generate", json={})
    received = []
    monkeypatch.setattr(narration, "synthesize", lambda text: received.append(text) or b"wav")
    response = client.get(f"/api/sessions/{sid}/turns/0/scenes/0/audio")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content == b"wav"
    assert received == ["A test scene."]
    assert client.get(f"/api/sessions/{sid}/turns/-1/scenes/0/audio").status_code == 404
    assert client.get(f"/api/sessions/{sid}/turns/0/scenes/1/audio").status_code == 404

    def fail(_text):
        raise RuntimeError("model missing")

    monkeypatch.setattr(narration, "synthesize", fail)
    assert client.get(f"/api/sessions/{sid}/turns/0/scenes/0/audio").status_code == 503


def test_source_preview_and_cleanup(api):
    client, _ = api
    content = b"# Overview\nFirst paragraph of facts.\n\n# Conclusion\nFinal takeaway."
    res = create_session(client, name="notes.md", content=content, style="vector")
    assert res.status_code == 201
    sid = res.json()["id"]

    source = client.get(f"/api/sessions/{sid}/source").json()
    assert source["available"] is True
    assert source["kind"] == "text"
    assert len(source["sections"]) >= 1
    assert store.get_source_path(sid, "notes.md") is not None

    assert client.delete(f"/api/sessions/{sid}").status_code == 200
    assert store.get_source_path(sid, "notes.md") is None


def test_ingest_url_endpoint_and_ssrf_guard(api, monkeypatch):
    client, fake = api
    bad = client.post("/api/sessions/ingest-url", json={
        "url": "http://127.0.0.1:8000/secret",
        "style": "graph",
    })
    assert bad.status_code == 400

    monkeypatch.setattr(main.ingest, "ingest_url", lambda url, q="": ("owner-repo.md", b"# Repo\nOverview\n"))
    ok = client.post("/api/sessions/ingest-url?defer_processing=true", json={
        "url": "https://github.com/owner/repo",
        "style": "graph",
        "search_query": "routing",
    })
    assert ok.status_code == 201
    data = ok.json()
    assert data["filename"] == "owner-repo.md"
    assert data["status"] == "processing"
    assert fake.files.uploads[-1]["file"][0] == "owner-repo.md"


def test_fast_scene_graph_generation_compiles_to_html(api):
    client, fake = api
    sid = create_session(client, style="kurzgesagt").json()["id"]
    fake.responses.result = {
        "title": "Fast Routing",
        "scenes": [{
            "headline": "Soft-Gated Routing",
            "narration": "Each expert weights sentiment signals.",
            "duration": 12,
            "visual_type": "flow",
            "nodes": [
                {"id": "n1", "label": "Inputs", "detail": "News & cap weights"},
                {"id": "n2", "label": "Router", "detail": "Soft gate softmax"},
            ],
            "links": [{"from_id": "n1", "to_id": "n2", "label": "weights"}],
            "highlight": "y = sum(g_i * E_i(x))",
        }],
    }
    res = client.post(f"/api/sessions/{sid}/generate", json={"fast": True})
    assert res.status_code == 200
    scene = res.json()["turns"][0]["scenes"][0]
    assert "window.renderAt" in scene["html"]
    assert "Soft-Gated Routing" in scene["html"]
    assert fake.responses.calls[0]["text"]["format"]["name"] == "scene_graph"
