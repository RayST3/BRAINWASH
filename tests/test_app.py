import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agno.media import File
from agno.models.google import Gemini
from agno.models.groq import Groq

from backend import agents, bundles, corpus, main, narration, pipeline, records, tools
from backend.agents import SavantResponses
from backend.schemas import Beat, CurriculumPlan, FauxComment, ReelScript, SourceRef, Topic


VALID_HTML = (
    "<!doctype html><html><head><meta charset='utf-8'><style>"
    "html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0a0d16}"
    "</style></head><body><svg viewBox='0 0 720 1280'><g id='card'><rect x='60' y='240' width='600' height='320'/></g></svg>"
    "<script src='/api/animation-assets/gsap.min.js'></script><script>"
    "const tl=gsap.timeline({paused:true});tl.from('#card',{opacity:0,duration:1});"
    "window.renderAt=function(t){tl.seek(t);};"
    "window.addEventListener('message',function(e){if(e.data&&e.data.type==='seek')window.renderAt(e.data.time);});"
    "window.renderAt(0);"
    "</script></body></html>"
)


@pytest.fixture
def db(monkeypatch, tmp_path):
    monkeypatch.setenv("SAVANT_DB_PATH", str(tmp_path / "test.sqlite3"))
    monkeypatch.setattr(narration, "synthesize", lambda text, voice=None: b"RIFFfake")
    monkeypatch.setattr(narration, "wav_duration", lambda wav: 4.5)
    records.list_documents()
    return tmp_path


class FakeAgent:
    def __init__(self, content):
        self.content = content

    async def arun(self, *args, **kwargs):
        return SimpleNamespace(content=self.content, metrics=None)


def seed_library():
    records.add_document("notes.md", b"# Notes\nNyquist requires 2x max frequency sampling.")
    records.add_document("slides.md", b"# Slides\nPCM voice uses 8kHz sampling.")


def make_topic(chapter="Ch. 4 · Signals", title="Why 8kHz captures every voice"):
    return Topic(
        chapter_ref=chapter,
        title=title,
        concept_summary="Imagine photographing a spinning wheel fast enough that it never looks backwards.",
        key_facts=[
            "Voiceband max frequency is ~4kHz.",
            "Nyquist theorem requires sampling at least 2 * f_max = 8000 samples/sec.",
        ],
        faux_comments=[
            FauxComment(
                author="@maya_notes",
                kind="contradiction",
                text="Wait—the clock example on slide 9 samples right at 2f and hits ambiguity!",
                receipts=[
                    SourceRef(source="notes.md", location="page 1", quote="Nyquist requires 2x max frequency sampling."),
                    SourceRef(source="slides.md", location="slide 3", quote="PCM voice uses 8kHz sampling."),
                ],
            )
        ],
    )


def test_library_bundle_roundtrip_and_feed(db):
    seed_library()
    topics = records.replace_topics([make_topic().model_dump()], initial_batch=4)
    records.set_topic_skill(topics[0]["id"], "graph")
    bundle = bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(topics[0]["id"]),
        "Why 8kHz works",
        [{"narration": "Imagine a strobe light.", "start": 0.0, "duration": 5.0}],
        {"input_tokens": 1200, "cache_read_tokens": 900},
        html=VALID_HTML,
    )
    assert bundles.get_bundle(bundle["id"])["usage"]["cache_read_tokens"] == 900
    assert len(bundles.get_bundle(bundle["id"])["faux_comments"]) == 1
    assert bundles.toggle_like(topics[0]["id"]) is True
    items = bundles.feed_items()
    assert len(items) == 1
    assert items[0]["skill"] == "graph"
    assert items[0]["faux_comment_count"] == 1
    assert items[0]["comment_count"] == 1
    assert items[0]["likes"] == 1
    assert bundles.toggle_like(topics[0]["id"]) is False
    assert records.library_stats()["chars"] == len(b"# Notes\nNyquist requires 2x max frequency sampling.") + len(b"# Slides\nPCM voice uses 8kHz sampling.")


def test_reel_html_models_wiring(monkeypatch):
    monkeypatch.setenv("GOOGLE_API_KEY", "g-key")
    monkeypatch.setenv("GROQ_API_KEY", "q-key")
    primary, fallbacks = agents.reel_html_models()
    assert isinstance(primary, Gemini)
    assert primary.id == "gemini-4-hydrogen"
    assert len(fallbacks) == 2
    assert isinstance(fallbacks[0], Gemini) and fallbacks[0].id == "gemini-3.8-flash"
    assert isinstance(fallbacks[1], Groq) and fallbacks[1].id == "qwen/qwen3.8-27b"

    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    fallback_primary, empty_fallbacks = agents.reel_html_models()
    assert isinstance(fallback_primary, SavantResponses)
    assert empty_fallbacks == []


def test_library_curriculum_and_rolling_batch_generation(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    monkeypatch.setenv("INITIAL_REEL_BATCH", "2")
    seed_library()
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="Networking", topics=[
            make_topic(title="Topic One"),
            make_topic(title="Topic Two"),
            make_topic(title="Topic Three"),
        ])),
    )
    seen_skills = []

    def fake_script(skill, topic_id):
        seen_skills.append(skill)
        return FakeAgent(ReelScript(title="Hook title", beats=[
            Beat(narration="Hook line.", visual_cue="Strobe wheel analogy"),
            Beat(narration="Mechanism line.", visual_cue="Show 8kHz wave"),
            Beat(narration="Aha payoff.", visual_cue="Summary card"),
        ]))

    monkeypatch.setattr(pipeline.agents, "reel_script_agent", fake_script)
    monkeypatch.setattr(pipeline.agents, "reel_html_agent", lambda skill, topic_id: FakeAgent(VALID_HTML))
    asyncio.run(pipeline.sync_library())

    topics = records.list_topics()
    assert [t["status"] for t in topics] == ["ready", "ready", "pending"]
    assert set(seen_skills) <= set(tools.available_skills())
    assert records.get_library_state()["status"] == "ready"
    assert records.get_library_state()["title"] == "Networking"
    items = bundles.feed_items()
    assert len(items) == 2
    assert all(item["skill"] in tools.available_skills() for item in items)


def test_invalid_reel_is_retried_once(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    seed_library()
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="Networking", topics=[make_topic()])),
    )
    monkeypatch.setattr(
        pipeline.agents, "reel_script_agent",
        lambda skill, topic_id: FakeAgent(ReelScript(title="Good Hook", beats=[
            Beat(narration="Hook.", visual_cue="Metaphor"),
            Beat(narration="Mechanism.", visual_cue="Diagram"),
            Beat(narration="Payoff.", visual_cue="Takeaway"),
        ])),
    )
    outputs = ["<html><body>...</body></html>", VALID_HTML]
    calls = []

    def html_sequence(skill, topic_id):
        calls.append(1)
        return FakeAgent(outputs[len(calls) - 1])

    monkeypatch.setattr(pipeline.agents, "reel_html_agent", html_sequence)
    asyncio.run(pipeline.sync_library())

    topics = records.list_topics()
    assert len(calls) == 2
    assert topics[0]["status"] == "ready"
    assert bundles.get_bundle(topics[0]["id"])["title"] == "Good Hook"
    assert bundles.get_bundle(topics[0]["id"])["html"] == VALID_HTML


def test_library_isolates_reel_failures(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    seed_library()
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="Networking", topics=[
            make_topic(title="One"),
            make_topic(title="Two"),
        ])),
    )
    calls = []

    def flaky_script(skill, topic_id):
        calls.append(topic_id)
        if len(calls) == 1:
            raise RuntimeError("model exploded")
        return FakeAgent(ReelScript(title="Clip", beats=[
            Beat(narration="Hook.", visual_cue="Metaphor"),
            Beat(narration="Payoff.", visual_cue="Takeaway"),
        ]))

    monkeypatch.setattr(pipeline.agents, "reel_script_agent", flaky_script)
    monkeypatch.setattr(pipeline.agents, "reel_html_agent", lambda skill, topic_id: FakeAgent(VALID_HTML))
    asyncio.run(pipeline.sync_library())

    statuses = sorted(t["status"] for t in records.list_topics())
    assert statuses == ["failed", "ready"]
    assert records.get_library_state()["status"] == "ready"


def test_api_library_feed_audio_comments_dms_and_upload(db, monkeypatch):
    seed_library()
    topics = records.replace_topics([make_topic().model_dump(), make_topic(title="Second").model_dump()], initial_batch=1)
    records.set_topic_skill(topics[0]["id"], "graph")
    records.set_topic_status(topics[0]["id"], "ready")
    bundle = bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(topics[0]["id"]),
        "Reel",
        [{"narration": "Hello.", "start": 0.0, "duration": 5.0}],
        html=VALID_HTML,
    )
    scheduled = []
    monkeypatch.setattr(pipeline, "schedule_library", lambda: scheduled.append("sync"))
    monkeypatch.setattr(pipeline, "schedule_topic", lambda tid: scheduled.append(tid))

    async def fake_doubt(bundle_id, question):
        return "Because Nyquist needs >2f for phase.", {"input_tokens": 100, "cache_read_tokens": 80}

    monkeypatch.setattr(pipeline, "answer_doubt", fake_doubt)

    async def fake_dm(thread_id, question):
        return {"question": question, "answer": "From your library.", "usage": None, "created_at": "now"}

    monkeypatch.setattr(pipeline, "answer_dm", fake_dm)

    with TestClient(main.app) as client:
        assert client.get("/api/health").json() == {"ok": True}
        skills = client.get("/api/skills").json()
        assert {skill["id"] for skill in skills} == set(tools.available_skills())
        lib = client.get("/api/library").json()
        assert len(lib["documents"]) == 2
        assert len(lib["topics"]) == 2
        feed = client.get("/api/feed").json()
        assert feed[0]["bundle_id"] == bundle["id"]
        assert feed[0]["faux_comment_count"] == 1
        audio = client.get(f"/api/bundles/{bundle['id']}/scenes/0/audio")
        assert audio.status_code == 200
        assert audio.content == b"RIFFfake"
        comment = client.post(f"/api/bundles/{bundle['id']}/comments", json={"question": "Why?"}).json()
        assert comment["answer"] == "Because Nyquist needs >2f for phase."
        comments_payload = client.get(f"/api/bundles/{bundle['id']}/comments").json()
        assert len(comments_payload["faux_comments"]) == 1
        assert comments_payload["comments"] == [comment]
        thread = client.post("/api/dms").json()
        reply = client.post(f"/api/dms/{thread['id']}/messages", json={"question": "What is Nyquist?"}).json()
        assert reply["answer"] == "From your library."
        gen = client.post(f"/api/topics/{topics[1]['id']}/generate")
        assert gen.status_code == 200
        upload = client.post(
            "/api/library",
            files=[
                ("files", ("one.md", b"# One", "text/markdown")),
                ("files", ("two.txt", b"# Two", "text/plain")),
            ],
        )
        assert upload.status_code == 201
        assert len(upload.json()["added"]) == 2
        assert "sync" in scheduled
        bad = client.post("/api/library", files=[("files", ("evil.exe", b"x", "application/octet-stream"))])
        assert bad.status_code == 400


def test_pdf_sources_use_files_api_and_cache_ids(db, monkeypatch):
    records.add_document("doc.pdf", b"%PDF-1.4 fake")
    calls = []

    def fake_upload(filename, raw):
        calls.append(filename)
        return "file_test123"

    monkeypatch.setattr(records, "upload_provider_file", fake_upload)
    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: None)
    _, files, _ = corpus.library_payload("go")
    assert files[0].id == "file_test123"
    corpus.library_payload("again")
    assert calls == ["doc.pdf"]
    assert SavantResponses._format_file_for_input(File(id="file_test123")) == {
        "type": "input_file", "file_id": "file_test123",
    }


def test_slow_file_upload_does_not_block_the_event_loop(db, monkeypatch):
    import time

    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    records.add_document("doc.pdf", b"%PDF-1.4 fake")

    def slow_upload(filename, raw):
        time.sleep(1.0)
        return "file_slow"

    monkeypatch.setattr(records, "upload_provider_file", slow_upload)
    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: None)
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="PDF", topics=[make_topic()])),
    )
    monkeypatch.setattr(
        pipeline.agents, "reel_script_agent",
        lambda skill, topic_id: FakeAgent(ReelScript(title="Clip", beats=[
            Beat(narration="Hook.", visual_cue="Visual"),
            Beat(narration="Payoff.", visual_cue="Takeaway"),
        ])),
    )
    monkeypatch.setattr(pipeline.agents, "reel_html_agent", lambda skill, topic_id: FakeAgent(VALID_HTML))

    async def scenario():
        task = asyncio.create_task(pipeline.sync_library())
        started = time.perf_counter()
        await asyncio.sleep(0.1)
        elapsed = time.perf_counter() - started
        await task
        return elapsed

    elapsed = asyncio.run(scenario())
    assert elapsed < 0.5
    assert records.get_library_state()["status"] == "ready"


def test_backoff_retries_connection_errors(monkeypatch):
    from agno.exceptions import ModelProviderError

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


def test_run_content_error_surfaces_and_is_transient(db):
    from agno.exceptions import ModelProviderError
    from agno.run.base import RunStatus

    class ContentErrorAgent:
        async def arun(self, *args, **kwargs):
            return SimpleNamespace(
                content="Connection error.",
                status=RunStatus.error,
                error_cause=None,
                metrics=None,
            )

    with pytest.raises(ModelProviderError) as exc_info:
        asyncio.run(pipeline._run_agent(ContentErrorAgent(), "hi"))
    assert "Connection error." in str(exc_info.value)
    assert agents.is_transient(exc_info.value) is True


@pytest.mark.parametrize("failure", ["error", "timeout"])
def test_failed_provider_processing_falls_back_to_local_text(db, monkeypatch, failure):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    records.add_document("book.pdf", b"%PDF-1.4 fake")
    monkeypatch.setattr(records, "upload_provider_file", lambda filename, raw: "file_broken")

    def broken(file_id, deadline):
        if failure == "error":
            raise records.ProviderFileError(file_id)
        raise TimeoutError(file_id)

    monkeypatch.setattr(records, "wait_for_provider_file", broken)
    monkeypatch.setattr(records, "delete_provider_file", lambda file_id: None)
    monkeypatch.setattr(records, "extract_pdf_text", lambda path: "Extracted textbook text. " * 50)
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="Book", topics=[make_topic()])),
    )
    monkeypatch.setattr(
        pipeline.agents, "reel_script_agent",
        lambda skill, topic_id: FakeAgent(ReelScript(title="Clip", beats=[
            Beat(narration="Hook.", visual_cue="Visual"),
            Beat(narration="Payoff.", visual_cue="Takeaway"),
        ])),
    )
    monkeypatch.setattr(pipeline.agents, "reel_html_agent", lambda skill, topic_id: FakeAgent(VALID_HTML))

    asyncio.run(pipeline.sync_library())

    docs = records.list_documents()
    assert [doc["filename"] for doc in docs] == ["book.txt"]
    assert docs[0]["kind_type"] == "text"
    assert records.get_library_state()["status"] == "ready"


def test_large_text_sources_upload_via_files_api(db, monkeypatch):
    records.add_document("book.txt", b"x" * (corpus.INLINE_TEXT_BYTES + 1000))
    uploads = []
    monkeypatch.setattr(records, "upload_provider_file", lambda filename, raw: uploads.append((filename, len(raw))) or "file_bigtxt")
    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: None)
    prompt, files, _ = corpus.library_payload("go")
    assert len(uploads) == 1
    assert files[0].id == "file_bigtxt"
    assert len(prompt) < 2000


def test_html_validator_rejects_external_urls_and_unknown_assets():
    with pytest.raises(ValueError, match="External URL"):
        pipeline._validate_html(VALID_HTML.replace("</head>", "<script src='https://cdn.example.com/a.js'></script></head>"))
    with pytest.raises(ValueError, match="Unknown animation asset"):
        pipeline._validate_html(VALID_HTML.replace("gsap.min.js", "NonExistent-Font.woff2"))
