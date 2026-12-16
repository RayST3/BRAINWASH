import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agno.media import File

from backend import bundles, corpus, main, narration, pipeline, records, tools
from backend.agents import SavantResponses
from backend.schemas import Insight, InsightList, Reel, Scene, SourceRef


@pytest.fixture
def db(monkeypatch, tmp_path):
    monkeypatch.setenv("SAVANT_DB_PATH", str(tmp_path / "test.sqlite3"))
    records.list_packs()
    return tmp_path


class FakeAgent:
    def __init__(self, content):
        self.content = content

    async def arun(self, *args, **kwargs):
        return SimpleNamespace(content=self.content, metrics=None)


def make_pack():
    pack = records.create_pack("Study pack")
    records.add_source(pack["id"], "notes.md", b"# Notes\nA tiny detail from week 2.")
    records.add_source(pack["id"], "slides.md", b"# Slides\nWeek 2 is not covered here.")
    return pack


def make_insight(kind="contradiction", title="Slides disagree"):
    return Insight(
        kind=kind,
        title=title,
        summary="The notes include a detail the slides drop.",
        receipts=[
            SourceRef(source="notes.md", location="page 1", quote="A tiny detail from week 2."),
            SourceRef(source="slides.md", location="slide 3", quote="Week 2 is not covered here."),
        ],
    )


def test_pack_bundle_roundtrip_and_feed(db):
    pack = make_pack()
    insights = records.replace_insights(pack["id"], [make_insight().model_dump()])
    records.set_insight_skill(insights[0]["id"], "graph")
    bundle = bundles.save_bundle(
        records.get_pack(pack["id"]),
        records.get_insight(insights[0]["id"]),
        "Reel",
        [{"narration": "n", "html": "<html></html>", "duration": 5}],
        {"input_tokens": 1200, "cache_read_tokens": 900},
    )
    assert bundles.get_bundle(bundle["id"])["usage"]["cache_read_tokens"] == 900
    assert bundles.toggle_like(insights[0]["id"]) is True
    items = bundles.feed_items()
    assert len(items) == 1
    assert items[0]["skill"] == "graph"
    assert items[0]["receipt_count"] == 2
    assert items[0]["likes"] == 1
    assert bundles.toggle_like(insights[0]["id"]) is False
    assert records.get_pack(pack["id"])["corpus"]["chars"] == len(b"# Notes\nA tiny detail from week 2.") + len(b"# Slides\nWeek 2 is not covered here.")


def test_pack_generates_insights_then_reels(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    pack = make_pack()
    monkeypatch.setattr(
        pipeline.agents, "analyst_agent",
        lambda pack_id: FakeAgent(InsightList(pack_title="Semester pack", insights=[
            make_insight(title="One"),
            make_insight(kind="gap", title="Two"),
        ])),
    )
    seen_skills = []

    def fake_reel(skill, insight_id):
        seen_skills.append(skill)
        return FakeAgent(Reel(title="Clip", scenes=[
            Scene(narration="Narration.", html="<html><script>window.renderAt=function(t){}</script></html>", duration=6),
        ]))

    monkeypatch.setattr(pipeline.agents, "reel_agent", fake_reel)
    asyncio.run(pipeline.process_pack(pack["id"]))

    insights = records.list_insights(pack["id"])
    assert [insight["status"] for insight in insights] == ["ready", "ready"]
    assert set(seen_skills) <= set(tools.available_skills())
    assert records.get_pack(pack["id"])["status"] == "ready"
    assert records.get_pack(pack["id"])["title"] == "Semester pack"
    assert len(bundles.feed_items()) == 2


def test_invalid_reel_is_retried_once(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    pack = make_pack()
    monkeypatch.setattr(
        pipeline.agents, "analyst_agent",
        lambda pack_id: FakeAgent(InsightList(pack_title="Pack", insights=[make_insight()])),
    )
    outputs = [
        Reel(title="Empty", scenes=[]),
        Reel(title="Good", scenes=[Scene(narration="Narration.", html="<html></html>", duration=6)]),
    ]
    calls = []

    def reel_sequence(skill, insight_id):
        calls.append(1)
        return FakeAgent(outputs[len(calls) - 1])

    monkeypatch.setattr(pipeline.agents, "reel_agent", reel_sequence)
    asyncio.run(pipeline.process_pack(pack["id"]))

    insights = records.list_insights(pack["id"])
    assert len(calls) == 2
    assert insights[0]["status"] == "ready"
    assert bundles.get_bundle(insights[0]["id"])["title"] == "Good"


def test_pack_isolates_reel_failures(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    pack = make_pack()
    monkeypatch.setattr(
        pipeline.agents, "analyst_agent",
        lambda pack_id: FakeAgent(InsightList(pack_title="Pack", insights=[
            make_insight(title="One"),
            make_insight(title="Two"),
        ])),
    )
    calls = []

    def flaky_reel(skill, insight_id):
        calls.append(insight_id)
        if len(calls) == 1:
            raise RuntimeError("model exploded")
        return FakeAgent(Reel(title="Clip", scenes=[
            Scene(narration="Narration.", html="<html></html>", duration=6),
        ]))

    monkeypatch.setattr(pipeline.agents, "reel_agent", flaky_reel)
    asyncio.run(pipeline.process_pack(pack["id"]))

    statuses = sorted(insight["status"] for insight in records.list_insights(pack["id"]))
    assert statuses == ["failed", "ready"]
    assert records.get_pack(pack["id"])["status"] == "ready"


def test_api_feed_audio_comments_dms_and_upload(db, monkeypatch):
    monkeypatch.setattr(narration, "synthesize", lambda text, voice=None: b"RIFFfake")
    pack = make_pack()
    insights = records.replace_insights(pack["id"], [make_insight().model_dump()])
    records.set_insight_skill(insights[0]["id"], "graph")
    bundle = bundles.save_bundle(
        records.get_pack(pack["id"]),
        records.get_insight(insights[0]["id"]),
        "Reel",
        [{"narration": "Hello.", "html": "<html></html>", "duration": 5}],
    )
    scheduled = []
    monkeypatch.setattr(pipeline, "schedule_pack", lambda pack_id: scheduled.append(pack_id))

    async def fake_doubt(bundle_id, question):
        return "Because the slides drop it.", {"input_tokens": 100, "cache_read_tokens": 80}

    monkeypatch.setattr(pipeline, "answer_doubt", fake_doubt)

    async def fake_dm(thread_id, question):
        return {"question": question, "answer": "From your library.", "usage": None, "created_at": "now"}

    monkeypatch.setattr(pipeline, "answer_dm", fake_dm)

    with TestClient(main.app) as client:
        assert client.get("/api/health").json() == {"ok": True}
        skills = client.get("/api/skills").json()
        assert {skill["id"] for skill in skills} == set(tools.available_skills())
        feed = client.get("/api/feed").json()
        assert feed[0]["bundle_id"] == bundle["id"]
        audio = client.get(f"/api/bundles/{bundle['id']}/scenes/0/audio")
        assert audio.status_code == 200
        assert audio.content == b"RIFFfake"
        comment = client.post(f"/api/bundles/{bundle['id']}/comments", json={"question": "Why?"}).json()
        assert comment["answer"] == "Because the slides drop it."
        assert client.get(f"/api/bundles/{bundle['id']}/comments").json() == [comment]
        thread = client.post("/api/dms").json()
        reply = client.post(f"/api/dms/{thread['id']}/messages", json={"question": "What is week 2?"}).json()
        assert reply["answer"] == "From your library."
        upload = client.post(
            "/api/packs",
            files=[
                ("files", ("one.md", b"# One", "text/markdown")),
                ("files", ("two.txt", b"# Two", "text/plain")),
            ],
        )
        assert upload.status_code == 201
        assert len(upload.json()["sources"]) == 2
        assert scheduled
        bad = client.post("/api/packs", files=[("files", ("evil.exe", b"x", "application/octet-stream"))])
        assert bad.status_code == 400


def test_pdf_sources_use_files_api_and_cache_ids(db, monkeypatch):
    pack = records.create_pack("PDF pack")
    records.add_source(pack["id"], "doc.pdf", b"%PDF-1.4 fake")
    calls = []

    def fake_upload(filename, raw):
        calls.append(filename)
        return "file_test123"

    monkeypatch.setattr(records, "upload_provider_file", fake_upload)
    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: None)
    _, files, _ = corpus.corpus_payload(records.get_pack(pack["id"]), "go")
    assert files[0].id == "file_test123"
    corpus.corpus_payload(records.get_pack(pack["id"]), "again")
    assert calls == ["doc.pdf"]
    assert SavantResponses._format_file_for_input(File(id="file_test123")) == {
        "type": "input_file", "file_id": "file_test123",
    }


def test_slow_file_upload_does_not_block_the_event_loop(db, monkeypatch):
    import time

    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    pack = records.create_pack("Slow PDF")
    records.add_source(pack["id"], "doc.pdf", b"%PDF-1.4 fake")

    def slow_upload(filename, raw):
        time.sleep(1.0)
        return "file_slow"

    monkeypatch.setattr(records, "upload_provider_file", slow_upload)
    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: None)
    monkeypatch.setattr(
        pipeline.agents, "analyst_agent",
        lambda pack_id: FakeAgent(InsightList(pack_title="Pack", insights=[make_insight()])),
    )
    monkeypatch.setattr(
        pipeline.agents, "reel_agent",
        lambda skill, insight_id: FakeAgent(Reel(title="Clip", scenes=[
            Scene(narration="Narration.", html="<html></html>", duration=6),
        ])),
    )

    async def scenario():
        task = asyncio.create_task(pipeline.process_pack(pack["id"]))
        started = time.perf_counter()
        await asyncio.sleep(0.1)
        elapsed = time.perf_counter() - started
        await task
        return elapsed

    elapsed = asyncio.run(scenario())
    assert elapsed < 0.5
    assert records.get_pack(pack["id"])["status"] == "ready"


def test_backoff_retries_connection_errors(monkeypatch):
    from agno.exceptions import ModelProviderError

    from backend import agents

    async def no_sleep(delay):
        return None

    monkeypatch.setattr(agents.asyncio, "sleep", no_sleep)
    attempts = []

    async def flaky():
        attempts.append(1)
        if len(attempts) < 3:
            raise ModelProviderError(message="Connection error.", status_code=502)
        return "ok"

    assert asyncio.run(agents.with_backoff(flaky)) == "ok"
    assert len(attempts) == 3


def test_errored_run_surfaces_provider_cause(db, monkeypatch):
    from agno.run.base import RunStatus

    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    pack = make_pack()

    class ErrorAgent:
        async def arun(self, *args, **kwargs):
            return SimpleNamespace(
                content=None,
                status=RunStatus.error,
                error_cause="Connection error.",
                metrics=None,
            )

    monkeypatch.setattr(pipeline.agents, "analyst_agent", lambda pack_id: ErrorAgent())

    async def directly(call, **kwargs):
        return await call()

    monkeypatch.setattr(pipeline.agents, "with_backoff", directly)
    asyncio.run(pipeline.process_pack(pack["id"]))

    pack = records.get_pack(pack["id"])
    assert pack["status"] == "failed"
    assert "Connection error." in pack["error"]
    assert "no insights" not in pack["error"]


def test_file_wait_timeout_keeps_file_id_for_retry(db, monkeypatch):
    pack = records.create_pack("PDF pack")
    records.add_source(pack["id"], "doc.pdf", b"%PDF-1.4 fake")
    uploads = []
    monkeypatch.setattr(records, "upload_provider_file", lambda filename, raw: uploads.append(filename) or "file_keep")

    def timeout(file_id, deadline):
        raise TimeoutError(file_id)

    monkeypatch.setattr(records, "wait_for_provider_file", timeout)
    with pytest.raises(TimeoutError):
        records.ensure_uploaded(pack["id"], "doc.pdf")
    assert records.get_pack(pack["id"])["sources"][0]["file_id"] == "file_keep"

    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: None)
    assert records.ensure_uploaded(pack["id"], "doc.pdf") == "file_keep"
    assert uploads == ["doc.pdf"]


@pytest.mark.parametrize("failure", ["error", "timeout"])
def test_failed_provider_processing_falls_back_to_local_text(db, monkeypatch, failure):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    pack = records.create_pack("Broken PDF")
    records.add_source(pack["id"], "book.pdf", b"%PDF-1.4 fake")
    monkeypatch.setattr(records, "upload_provider_file", lambda filename, raw: "file_broken")

    def broken(file_id, deadline):
        if failure == "error":
            raise records.ProviderFileError(file_id)
        raise TimeoutError(file_id)

    monkeypatch.setattr(records, "wait_for_provider_file", broken)
    monkeypatch.setattr(records, "delete_provider_file", lambda file_id: None)
    monkeypatch.setattr(records, "extract_pdf_text", lambda path: "Extracted textbook text. " * 50)
    monkeypatch.setattr(
        pipeline.agents, "analyst_agent",
        lambda pack_id: FakeAgent(InsightList(pack_title="Pack", insights=[make_insight()])),
    )
    monkeypatch.setattr(
        pipeline.agents, "reel_agent",
        lambda skill, insight_id: FakeAgent(Reel(title="Clip", scenes=[
            Scene(narration="Narration.", html="<html></html>", duration=6),
        ])),
    )

    asyncio.run(pipeline.process_pack(pack["id"]))

    pack = records.get_pack(pack["id"])
    assert [source["filename"] for source in pack["sources"]] == ["book.txt"]
    assert pack["sources"][0]["kind"] == "text"
    assert pack["status"] == "ready"


def test_binary_sources_do_not_inflate_token_estimates(db):
    pack = records.create_pack("Mixed pack")
    records.add_source(pack["id"], "notes.md", b"x" * 400)
    records.add_source(pack["id"], "book.pdf", b"%PDF" + b"y" * 9996)
    corpus_stats = records.get_pack(pack["id"])["corpus"]
    assert corpus_stats["tokens"] == 100
    assert corpus_stats["files"] == 1
    assert corpus_stats["bytes"] == 10_400


def test_large_sources_are_accepted(db):
    pack = records.create_pack("Big pack")
    source = records.add_source(pack["id"], "big.md", b"x" * 100_000)
    assert source["chars"] == 100_000
    assert records.get_pack(pack["id"])["corpus"]["tokens"] == 25_000
