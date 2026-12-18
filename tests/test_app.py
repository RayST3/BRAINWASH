import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agno.media import File
from agno.models.deepseek import DeepSeek

from backend import agents, bundles, corpus, main, narration, pipeline, records, tools, verifier
from backend.agents import SavantResponses
from backend.schemas import (
    Beat,
    CurriculumOutline,
    CurriculumPlan,
    FauxComment,
    GroundedReelScript,
    ReelScript,
    SourceRef,
    Topic,
    TopicOutline,
)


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
    monkeypatch.setenv("SAVANT_SKIP_VISUAL_VERIFY", "1")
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
    monkeypatch.delenv("SAVANT_DEBUG", raising=False)
    monkeypatch.delenv("SAVANT_DEBUG_LEVEL", raising=False)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "ds-key")
    primary, fallbacks = agents.reel_html_models()
    assert isinstance(primary, DeepSeek) and primary.id == "deepseek-flash"
    assert len(fallbacks) == 2
    assert isinstance(fallbacks[0], DeepSeek) and fallbacks[0].id == "deepseek-v4-pro"
    assert isinstance(fallbacks[1], SavantResponses)

    agent = agents.reel_html_agent(agents.tools.available_skills()[0], "test")
    assert isinstance(agent.model, DeepSeek) and agent.model.id == "deepseek-flash"
    assert agent.debug_mode is True
    assert agent.debug_level == 2

    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    fallback_primary, empty_fallbacks = agents.reel_html_models()
    assert isinstance(fallback_primary, SavantResponses)
    assert empty_fallbacks == []


def test_backoff_honors_short_retry_hints_and_bails_on_daily_quota(monkeypatch):
    from agno.exceptions import ModelProviderError

    sleeps = []

    async def fake_sleep(delay):
        sleeps.append(delay)

    monkeypatch.setattr(agents.asyncio, "sleep", fake_sleep)

    attempts = []

    async def rpm_flaky():
        attempts.append(1)
        if len(attempts) == 1:
            raise ModelProviderError(message='429 Too Many Requests. "retryDelay": "8s"', status_code=429)
        return "ok"

    assert asyncio.run(agents.with_backoff(rpm_flaky)) == "ok"
    assert sleeps and sleeps[0] >= 9.0

    async def daily_exhausted():
        raise ModelProviderError(
            message='429 GenerateRequestsPerDayPerProjectPerModel-FreeTier, retryDelay: "49170s"',
            status_code=429,
        )

    with pytest.raises(ModelProviderError):
        asyncio.run(agents.with_backoff(daily_exhausted))


def test_html_pacing_enforces_min_interval_for_free_tier(monkeypatch):
    monkeypatch.setenv("REEL_HTML_MIN_INTERVAL_S", "4.0")
    sleeps = []

    async def fake_sleep(delay):
        sleeps.append(delay)

    monkeypatch.setattr(pipeline.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(pipeline, "_last_html_request_at", 100.0)
    monkeypatch.setattr(pipeline.time, "monotonic", lambda: 101.5)

    asyncio.run(pipeline._pace_html_request())
    assert len(sleeps) == 1 and pytest.approx(sleeps[0], abs=0.05) == 2.5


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
        assert len(feed[0]["faux_comments"]) == 1
        assert lib["cache_stats"]["context_limit"] == 4_000_000
        exported = client.get(f"/api/bundles/{bundle['id']}/export")
        assert exported.status_code == 200
        assert "text/html" in exported.headers["content-type"]
        assert 'attachment; filename="reel.html"' == exported.headers["content-disposition"]
        assert "/api/animation-assets/gsap.min.js" not in exported.text
        assert "data:audio/wav;base64," in exported.text
        assert "Nyquist requires 2x max frequency sampling." in exported.text
        assert client.get("/api/bundles/does-not-exist/export").status_code == 404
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
    with pytest.raises(ValueError, match="External URL"):
        pipeline._validate_html(VALID_HTML.replace("</style>", "@import 'https://fonts.example.com/css';</style>"))
    with pytest.raises(ValueError, match="Unknown animation asset"):
        pipeline._validate_html(VALID_HTML.replace("gsap.min.js", "NonExistent-Font.woff2"))


def test_outline_and_grounded_reel_script_caches_library(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "ds-key")
    monkeypatch.setenv("INITIAL_REEL_BATCH", "1")
    seed_library()

    curr_agent = agents.curriculum_agent("test")
    assert curr_agent.output_schema is CurriculumPlan
    assert curr_agent.model.extra_body == {"prompt_cache_key": "library"}

    script_fast = agents.reel_script_agent("graph", "t1")
    assert script_fast.output_schema is ReelScript
    assert isinstance(script_fast.model, DeepSeek) and script_fast.model.id == "deepseek-flash"
    assert script_fast.use_json_mode is True

    grounded_a = agents.grounded_reel_script_agent("graph", "t1")
    grounded_b = agents.grounded_reel_script_agent("vox", "t2")
    assert grounded_a.output_schema is GroundedReelScript
    assert grounded_a.model.extra_body == {"prompt_cache_key": "library"}
    assert grounded_a.instructions == grounded_b.instructions

    # Seeded CurriculumPlan topic skips re-sending the library during reel script generation.
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="Signals", topics=[
            make_topic(title="Nyquist Limit"),
            make_topic(title="Quantization Noise"),
        ])),
    )

    seeded_calls = []

    class CapturingFastScriptAgent:
        async def arun(self, prompt, **kwargs):
            seeded_calls.append({"prompt": prompt, "files": kwargs.get("files")})
            return SimpleNamespace(
                content=ReelScript(
                    title="Stop spinning wheels backwards",
                    beats=[
                        Beat(narration="Hook.", visual_cue="Wheel strobe"),
                        Beat(narration="Mechanism.", visual_cue="8kHz wave"),
                        Beat(narration="Payoff.", visual_cue="Clear signal"),
                    ],
                ),
                metrics=None,
            )

    monkeypatch.setattr(pipeline.agents, "reel_script_agent", lambda skill, topic_id: CapturingFastScriptAgent())
    monkeypatch.setattr(pipeline.agents, "reel_html_agent", lambda skill, topic_id: FakeAgent(VALID_HTML))

    asyncio.run(pipeline.sync_library())

    assert len(seeded_calls) == 1
    assert seeded_calls[0]["files"] is None
    assert "Voiceband max frequency is ~4kHz." in seeded_calls[0]["prompt"]
    assert "Nyquist requires 2x max frequency sampling." not in seeded_calls[0]["prompt"]
    topics = records.list_topics()
    assert [t["status"] for t in topics] == ["ready", "pending"]
    bundle = bundles.get_bundle(topics[0]["id"])
    assert len(bundle["faux_comments"]) == 1
    assert bundle["faux_comments"][0]["receipts"][0]["source"] == "notes.md"

    # Legacy/unseeded topics without key_facts still ground against the full cached library once.
    monkeypatch.setattr(
        pipeline.agents, "grounded_reel_script_agent",
        lambda skill, topic_id: CapturingFastScriptAgent(),
    )
    unseeded = records.replace_topics(
        [TopicOutline(chapter_ref="Ch. 6", title="Aliasing", concept_summary="Why undersampling folds signals.").model_dump()],
        initial_batch=1,
    )
    seen_prompts = []

    class CapturingGroundedScriptAgent:
        async def arun(self, prompt, **kwargs):
            seen_prompts.append(prompt)
            return SimpleNamespace(
                content=GroundedReelScript(
                    title="Folding frequencies",
                    key_facts=["Voiceband max frequency is 4 kHz."],
                    faux_comments=[],
                    beats=[
                        Beat(narration="Hook.", visual_cue="Wheel"),
                        Beat(narration="Payoff.", visual_cue="Wave"),
                    ],
                ),
                metrics=None,
            )

    monkeypatch.setattr(
        pipeline.agents, "grounded_reel_script_agent",
        lambda skill, topic_id: CapturingGroundedScriptAgent(),
    )
    asyncio.run(pipeline.generate_reel(unseeded[0]["id"]))
    assert len(seen_prompts) == 1
    assert "Nyquist requires 2x max frequency sampling." in seen_prompts[0]


def test_provider_file_ready_skips_redundant_polling(db, monkeypatch):
    records.add_document("doc.pdf", b"%PDF-1.4 fake")
    uploads = []
    polls = []

    monkeypatch.setattr(records, "upload_provider_file", lambda filename, raw: uploads.append(filename) or "file_ready1")
    monkeypatch.setattr(records, "wait_for_provider_file", lambda file_id, deadline: polls.append(file_id))

    corpus.library_payload("one")
    corpus.library_payload("two")
    corpus.library_payload("three")

    assert uploads == ["doc.pdf"]
    assert polls == ["file_ready1"]


def test_analyze_beat_frames_detects_blank_static_and_animated():
    import numpy as np
    import pymupdf

    def to_png(arr: np.ndarray) -> bytes:
        h, w, _ = arr.shape
        pix = pymupdf.Pixmap(pymupdf.csRGB, w, h, arr.tobytes(), False)
        return pix.tobytes("png")

    blank = np.zeros((200, 120, 3), dtype=np.uint8)
    vis_blank, mot_blank = verifier.analyze_beat_frames([to_png(blank), to_png(blank), to_png(blank)])
    assert vis_blank == 0 and mot_blank == 0

    static = blank.copy()
    static[50:120, 20:90] = [255, 255, 255]
    vis_static, mot_static = verifier.analyze_beat_frames([to_png(static), to_png(static), to_png(static)])
    assert vis_static > 250 and mot_static == 0

    anim1 = blank.copy()
    anim1[50:90, 20:50] = [255, 255, 255]
    anim2 = blank.copy()
    anim2[80:120, 40:70] = [255, 255, 255]
    anim3 = blank.copy()
    anim3[100:140, 60:90] = [255, 255, 255]
    vis_anim, mot_anim = verifier.analyze_beat_frames([to_png(anim1), to_png(anim2), to_png(anim3)])
    assert vis_anim > 250 and mot_anim > 80


def test_visual_verifier_retries_broken_beat_and_saves_verified(db, monkeypatch):
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    monkeypatch.delenv("SAVANT_SKIP_VISUAL_VERIFY", raising=False)
    seed_library()
    monkeypatch.setattr(
        pipeline.agents, "curriculum_agent",
        lambda run_key: FakeAgent(CurriculumPlan(library_title="Signals", topics=[make_topic()])),
    )
    monkeypatch.setattr(
        pipeline.agents, "reel_script_agent",
        lambda skill, topic_id: FakeAgent(ReelScript(title="Hook", beats=[
            Beat(narration="One.", visual_cue="Scene 1"),
            Beat(narration="Two.", visual_cue="Scene 2"),
        ])),
    )
    prompts_seen = []

    class RecordingHtmlAgent:
        async def arun(self, prompt, **kwargs):
            prompts_seen.append(prompt)
            return SimpleNamespace(content=VALID_HTML, metrics=None)

    monkeypatch.setattr(pipeline.agents, "reel_html_agent", lambda skill, topic_id: RecordingHtmlAgent())

    verify_calls = []

    async def flaky_verify(html, scenes):
        verify_calls.append(len(scenes))
        if len(verify_calls) == 1:
            raise ValueError("Beat 2 rendered blank/invisible (visible_pixels=0)")

    monkeypatch.setattr(pipeline.verifier, "verify_scenes", flaky_verify)
    asyncio.run(pipeline.sync_library())

    assert len(verify_calls) == 2
    assert "Beat 2 rendered blank/invisible" in prompts_seen[1]
    topics = records.list_topics()
    assert topics[0]["status"] == "ready"
    assert bundles.get_bundle(topics[0]["id"])["verified"] is True


def test_verify_and_retry_unverified_discards_broken_bundle(db, monkeypatch):
    monkeypatch.delenv("SAVANT_SKIP_VISUAL_VERIFY", raising=False)
    seed_library()
    topics = records.replace_topics([make_topic().model_dump()], initial_batch=1)
    tid = topics[0]["id"]
    records.set_topic_skill(tid, "minimalistic-graphics")
    records.set_topic_status(tid, "ready")
    bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(tid),
        "Broken Reel",
        [{"narration": "Beat 1.", "start": 0.0, "duration": 4.0}, {"narration": "Beat 2.", "start": 4.0, "duration": 4.0}],
        html=VALID_HTML,
        verified=False,
    )
    assert len(bundles.feed_items()) == 1

    async def fail_verify(html, scenes):
        raise ValueError("Beat 2 rendered blank/invisible")

    requeued_scheduled = []
    monkeypatch.setattr(pipeline.verifier, "verify_scenes", fail_verify)
    monkeypatch.setattr(pipeline, "schedule_topic", lambda topic_id: requeued_scheduled.append(topic_id))

    result = asyncio.run(pipeline.verify_and_retry_unverified())

    assert result == [tid]
    assert bundles.feed_items() == []
    assert records.get_topic(tid)["status"] == "queued"
    assert requeued_scheduled == [tid]


def test_allowed_hosts_and_origins_env_configuration(db, monkeypatch):
    from backend import app as backend_app

    monkeypatch.delenv("ALLOWED_HOSTS", raising=False)
    assert backend_app._allowed_hosts() == ["localhost", "127.0.0.1", "testserver"]

    monkeypatch.setenv("ALLOWED_HOSTS", "demo.example.com, *.trycloudflare.com")
    assert backend_app._allowed_hosts() == [
        "localhost", "127.0.0.1", "testserver", "demo.example.com", "*.trycloudflare.com"
    ]

    monkeypatch.setenv("ALLOWED_HOSTS", "*")
    assert backend_app._allowed_hosts() == ["*"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "https://demo.example.com/")
    with TestClient(main.app) as client:
        assert client.get("/api/health", headers={"Origin": "https://demo.example.com"}).status_code == 200
        assert client.get("/api/health", headers={"Origin": "https://evil.example.com"}).status_code == 403

    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    with TestClient(main.app) as client:
        assert client.get("/api/health", headers={"Origin": "https://any.example.com"}).status_code == 200


def test_cache_stats_prefers_script_usage_over_html_tokens(db):
    seed_library()
    topics = records.replace_topics([make_topic().model_dump()], initial_batch=1)
    tid = topics[0]["id"]
    records.set_topic_status(tid, "ready")
    bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(tid),
        "Cached Reel",
        [{"narration": "Beat 1.", "start": 0.0, "duration": 4.0}],
        html=VALID_HTML,
        usage={"input_tokens": 1000, "cache_read_tokens": 900, "output_tokens": 100},
        script_usage={"input_tokens": 500, "cache_read_tokens": 450, "output_tokens": 50},
    )
    stats = records.cache_stats()
    assert stats["input_tokens"] == 500
    assert stats["cache_read_tokens"] == 450
    assert stats["cache_pct"] == 90


def test_export_uses_strict_sandbox_and_self_scaling_script(db):
    from backend import export as bundle_export

    exported = bundle_export.build_standalone_html({
        "title": "Strict Sandbox Reel",
        "html": "<!doctype html><html><body><div id='stage'>hi</div></body></html>",
        "scenes": [{"narration": "Hello world.", "start": 0.0, "duration": 3.0}],
    })
    assert 'sandbox="allow-scripts"' in exported
    assert "allow-same-origin" not in exported
    assert "savantScaled" in exported
    assert "contentDocument" not in exported
    assert "/api/animation-assets/" not in exported


def test_feed_items_appends_new_reels_at_bottom(db):
    seed_library()
    topics = records.replace_topics([
        make_topic(title="Older Topic").model_dump(),
        make_topic(title="Newer Topic").model_dump(),
    ], initial_batch=2)
    older_id, newer_id = topics[0]["id"], topics[1]["id"]
    records.set_topic_skill(older_id, "graph")
    records.set_topic_skill(newer_id, "sims")

    bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(older_id),
        "Older Reel",
        [{"narration": "First.", "start": 0.0, "duration": 3.0}],
        html=VALID_HTML,
    )
    older = bundles.get_bundle(older_id)
    older["created_at"] = "2026-01-01T00:00:00+00:00"
    bundles._write_bundle(older)

    bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(newer_id),
        "Newer Reel",
        [{"narration": "Second.", "start": 0.0, "duration": 3.0}],
        html=VALID_HTML,
    )
    newer = bundles.get_bundle(newer_id)
    newer["created_at"] = "2026-01-02T00:00:00+00:00"
    bundles._write_bundle(newer)

    items = bundles.feed_items()
    assert [item["bundle_id"] for item in items] == [older_id, newer_id]


def test_decoupled_api_root_cors_and_vendored_assets(db, monkeypatch):
    assets = tools.animation_assets()
    for name in ("gsap.min.js", "three.min.js", "three.module.js"):
        assert assets[name].is_file()
        assert assets[name].parent.name == "vendor"

    monkeypatch.setenv("ALLOWED_ORIGINS", "https://web.example.com")
    with TestClient(main.app) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert root.json()["service"] == "brainwash-api"
        assert root.json()["ok"] is True

        preflight = client.options(
            "/api/library",
            headers={
                "Origin": "https://web.example.com",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type",
            },
        )
        assert preflight.status_code == 204
        assert preflight.headers["access-control-allow-origin"] == "https://web.example.com"
        assert "Content-Disposition" in preflight.headers["access-control-expose-headers"]

        api_res = client.get("/api/health", headers={"Origin": "https://web.example.com"})
        assert api_res.status_code == 200
        assert api_res.headers["access-control-allow-origin"] == "https://web.example.com"

        disallowed_preflight = client.options(
            "/api/library",
            headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "POST"},
        )
        assert disallowed_preflight.status_code == 403


def test_streaming_dm_and_comment_endpoints_persist_messages(db, monkeypatch):
    seed_library()
    topics = records.replace_topics([make_topic().model_dump()], initial_batch=1)
    tid = topics[0]["id"]
    records.set_topic_status(tid, "ready")
    bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        records.get_topic(tid),
        "Streamed Reel",
        [{"narration": "Test.", "start": 0.0, "duration": 3.0}],
        html=VALID_HTML,
    )

    class StreamAgent:
        def arun(self, *args, **kwargs):
            async def gen():
                yield type("RunContentEvent", (), {"content": "Hello "})()
                yield type("RunContentEvent", (), {"content": "world!"})()
                yield SimpleNamespace(
                    content="Hello world!",
                    metrics=SimpleNamespace(input_tokens=100, cache_read_tokens=80, output_tokens=12, reasoning_tokens=0),
                )

            return gen()

    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    monkeypatch.setattr(agents, "doubt_agent", lambda _cid: StreamAgent())
    monkeypatch.setattr(agents, "dm_agent", lambda _tid: StreamAgent())

    with TestClient(main.app) as client:
        dm = client.post("/api/dms", json={}).json()
        dm_stream = client.post(f"/api/dms/{dm['id']}/messages/stream", json={"question": "Why?"})
        assert dm_stream.status_code == 200
        body = dm_stream.text
        assert '"type": "delta", "delta": "Hello "' in body
        assert '"type": "done"' in body
        saved_dm = client.get(f"/api/dms/{dm['id']}").json()
        assert [m["role"] for m in saved_dm["messages"]] == ["user", "assistant"]
        assert saved_dm["messages"][0]["text"] == "Why?"
        assert saved_dm["messages"][1]["text"] == "Hello world!"

        c_stream = client.post(f"/api/bundles/{tid}/comments/stream", json={"question": "Clarify"})
        assert c_stream.status_code == 200
        assert '"type": "delta", "delta": "world!"' in c_stream.text
        saved_comments = client.get(f"/api/bundles/{tid}/comments").json()["comments"]
        assert len(saved_comments) == 1
        assert saved_comments[0]["answer"] == "Hello world!"


def test_random_voice_selection_persists_and_drives_audio_and_export(db, monkeypatch):
    voices = narration.available_voices()
    assert len(voices) == 27
    monkeypatch.setenv("POCKET_TTS_VOICES", "cosette,marius")
    assert narration.available_voices() == ["cosette", "marius"]

    seed_library()
    topics = records.replace_topics([make_topic().model_dump()], initial_batch=1)
    tid = topics[0]["id"]

    recorded_voices = []

    def fake_synth(text, voice=None):
        recorded_voices.append(voice)
        return b"RIFFfake"

    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    monkeypatch.setattr(narration, "synthesize", fake_synth)
    monkeypatch.setattr(narration, "random_voice", lambda: "marius")

    script_payload = GroundedReelScript(
        title="Why 8kHz captures every voice",
        key_facts=["Voiceband max is 4 kHz", "Nyquist rate is 8 kHz"],
        faux_comments=[],
        beats=[
            Beat(narration="First beat.", visual_cue="Wave"),
            Beat(narration="Second beat.", visual_cue="Samples"),
            Beat(narration="Third beat.", visual_cue="Rebuild"),
        ],
    )
    monkeypatch.setattr(agents, "reel_script_agent", lambda *_a, **_k: FakeAgent(script_payload))
    monkeypatch.setattr(agents, "reel_html_agent", lambda *_a, **_k: FakeAgent(VALID_HTML))

    asyncio.run(pipeline.generate_reel(tid))
    bundle = bundles.get_bundle(tid)
    assert bundle is not None
    assert bundle["voice"] == "marius"
    assert recorded_voices and all(v == "marius" for v in recorded_voices)

    recorded_voices.clear()
    with TestClient(main.app) as client:
        audio_res = client.get(f"/api/bundles/{tid}/scenes/0/audio")
        assert audio_res.status_code == 200
        exp_res = client.get(f"/api/bundles/{tid}/export")
        assert exp_res.status_code == 200
    assert recorded_voices and all(v == "marius" for v in recorded_voices)


def test_topic_and_batch_endpoints_accept_explicit_or_unknown_style(db, monkeypatch):
    seed_library()
    topics = records.replace_topics(
        [make_topic(title="Topic A").model_dump(), make_topic(title="Topic B").model_dump()],
        initial_batch=0,
    )
    t_a, t_b = topics[0]["id"], topics[1]["id"]
    scheduled_calls = []

    monkeypatch.setattr(pipeline, "schedule_topic", lambda tid, skill=None: scheduled_calls.append(("topic", tid, skill)))
    monkeypatch.setattr(
        pipeline,
        "schedule_batch",
        lambda count, skill=None: scheduled_calls.append(("batch", count, skill)) or [t_b],
    )

    with TestClient(main.app) as client:
        bad = client.post(f"/api/topics/{t_a}/generate", json={"skill": "nonexistent-style"})
        assert bad.status_code == 400

        ok = client.post(f"/api/topics/{t_a}/generate", json={"skill": "vox"})
        assert ok.status_code == 200
        assert ok.json() == {"scheduled": True, "skill": "vox"}
        assert records.get_topic(t_a)["skill"] == "vox"

        batch = client.post("/api/library/more", json={"skill": "ps2"})
        assert batch.status_code == 200
        assert batch.json() == {"scheduled": [t_b], "skill": "ps2"}

    assert scheduled_calls == [("topic", t_a, "vox"), ("batch", pipeline.initial_batch_size(), "ps2")]


def test_push_registration_relay_and_pipeline_triggers(db, monkeypatch):
    import httpx
    from backend import notifications

    pushed = []

    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "data": [
                    {"status": "ok", "id": "ticket-1"},
                    {"status": "error", "details": {"error": "DeviceNotRegistered"}},
                ]
            }

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            pushed.append((url, json))
            return FakeResponse()

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)

    with TestClient(main.app) as client:
        bad = client.post("/api/push/register", json={"token": "not-an-expo-token"})
        assert bad.status_code == 400

        r1 = client.post(
            "/api/push/register",
            json={"token": "ExponentPushToken[good-token]", "platform": "android", "device_name": "Pixel"},
        )
        assert r1.status_code == 200
        assert r1.json()["devices"] == 1

        r2 = client.post(
            "/api/push/register",
            json={"token": "ExponentPushToken[stale-token]", "platform": "ios", "device_name": "iPhone"},
        )
        assert r2.json()["devices"] == 2

        test_res = client.post("/api/push/test", json={"title": "Test", "body": "Ping"})
        assert test_res.status_code == 200
        assert test_res.json() == {"sent": 1, "removed": 1}
        assert len(records.list_push_tokens()) == 1
        assert records.list_push_tokens()[0]["token"] == "ExponentPushToken[good-token]"

    # Verify pipeline events schedule notifications for curriculum_ready, reel_ready, comment_reply, dm_reply
    triggers = []
    monkeypatch.setattr(notifications, "schedule_push", lambda title, body, data=None: triggers.append((title, body, data)))

    seed_library()
    topics = records.replace_topics([make_topic().model_dump()], initial_batch=1)
    tid = topics[0]["id"]
    script_payload = GroundedReelScript(
        title="Signal Trap",
        key_facts=["Fact 1"],
        faux_comments=[],
        beats=[Beat(narration="Beat 1.", visual_cue="Wave"), Beat(narration="Beat 2.", visual_cue="Grid")],
    )
    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    monkeypatch.setattr(agents, "reel_script_agent", lambda *_a, **_k: FakeAgent(script_payload))
    monkeypatch.setattr(agents, "reel_html_agent", lambda *_a, **_k: FakeAgent(VALID_HTML))
    asyncio.run(pipeline.generate_reel(tid))
    assert any(d.get("type") == "reel_ready" and d.get("bundle_id") == tid for _, _, d in triggers)

    triggers.clear()
    monkeypatch.setattr(agents, "doubt_agent", lambda _cid: FakeAgent("Answer to doubt"))
    monkeypatch.setattr(agents, "dm_agent", lambda _tid: FakeAgent("Answer in DM"))
    dm = records.create_dm()
    asyncio.run(pipeline.answer_doubt(tid, "Explain"))
    asyncio.run(pipeline.answer_dm(dm["id"], "Hello"))
    assert [d["type"] for _, _, d in triggers] == ["comment_reply", "dm_reply"]


def test_replace_topics_preserves_existing_feed_reels(db):
    seed_library()
    initial = records.replace_topics(
        [make_topic(title="Keep Me").model_dump(), make_topic(title="Old Extra").model_dump()],
        initial_batch=2,
    )
    keep_id, extra_id = initial[0]["id"], initial[1]["id"]
    for t_id, title in [(keep_id, "Keep Me"), (extra_id, "Old Extra")]:
        records.set_topic_skill(t_id, "graph")
        records.set_topic_status(t_id, "ready")
        bundles.save_bundle(
            records.get_library_state(),
            records.library_stats(),
            {**records.get_topic(t_id), "skill": "graph"},
            title,
            [{"narration": "Line.", "start": 0.0, "duration": 2.0}],
            html=VALID_HTML,
            verified=True,
        )

    updated = records.replace_topics(
        [make_topic(title="keep me").model_dump(), make_topic(title="Brand New").model_dump()],
        initial_batch=1,
    )
    assert updated[0]["id"] == keep_id
    assert updated[0]["status"] == "ready"
    assert updated[1]["title"] == "Brand New"
    assert updated[1]["status"] == "queued"
    # Existing feed bundles (including topics omitted from the updated outline) are preserved.
    feed_ids = {item["bundle_id"] for item in bundles.feed_items()}
    assert feed_ids == {keep_id, extra_id}


def test_stop_generation_and_selective_topic_batch_endpoints(db, monkeypatch):
    seed_library()
    topics = records.replace_topics(
        [
            make_topic(title="Topic One").model_dump(),
            make_topic(title="Topic Two").model_dump(),
            make_topic(title="Topic Three").model_dump(),
        ],
        initial_batch=1,
    )
    t1, t2, t3 = topics[0]["id"], topics[1]["id"], topics[2]["id"]

    with TestClient(main.app) as client:
        records.set_topic_status(t1, "generating")
        records.set_library_status("generating")
        stop_one = client.post(f"/api/topics/{t1}/stop")
        assert stop_one.status_code == 200
        assert records.get_topic(t1)["status"] == "pending"
        assert records.get_library_state()["status"] == "idle"

        records.set_topic_status(t1, "generating")
        records.set_topic_status(t2, "queued")
        records.set_library_status("generating")
        stop_all = client.post("/api/library/stop")
        assert stop_all.status_code == 200
        assert records.get_topic(t1)["status"] == "pending"
        assert records.get_topic(t2)["status"] == "pending"
        assert records.get_library_state()["status"] == "idle"

        scheduled = []
        monkeypatch.setattr(pipeline, "schedule_topic", lambda tid, skill=None: scheduled.append((tid, skill)))
        batch = client.post("/api/topics/generate", json={"topic_ids": [t2, t3], "skill": "vox"})
        assert batch.status_code == 200
        assert batch.json() == {"scheduled": [t2, t3], "skill": "vox"}
        assert scheduled == [(t2, "vox"), (t3, "vox")]
        assert records.get_topic(t2)["status"] == "queued"
        assert records.get_topic(t3)["status"] == "queued"


def test_refresh_library_reports_failure_and_delete_last_doc_prunes_orphans(db, monkeypatch):
    seed_library()
    docs = records.list_documents()
    assert docs
    initial = records.replace_topics([make_topic(title="Old Topic").model_dump()], initial_batch=1)
    old_id = initial[0]["id"]
    records.set_topic_skill(old_id, "vox")
    records.set_topic_status(old_id, "ready")
    bundles.save_bundle(
        records.get_library_state(),
        records.library_stats(),
        {**records.get_topic(old_id), "skill": "vox"},
        "Old Topic",
        [{"narration": "Line.", "start": 0.0, "duration": 2.0}],
        html=VALID_HTML,
        verified=True,
    )

    # Replace with a brand-new topic that fails; orphaned old bundle must not mask the failure.
    new_topics = records.replace_topics([make_topic(title="New Topic").model_dump()], initial_batch=1)
    new_id = new_topics[0]["id"]
    records.set_library_status("generating")
    records.set_topic_status(new_id, "failed", "Provider error")
    pipeline._refresh_library()
    assert records.get_library_state()["status"] == "failed"

    # Deleting all remaining documents stops generation and removes orphaned bundles too.
    for d in docs:
        pipeline.delete_document(d["id"])
    assert records.list_documents() == []
    assert bundles.feed_items() == []
    assert records.get_library_state()["status"] == "idle"


def test_stopped_generation_ignores_stale_worker_completion(db, monkeypatch):
    seed_library()
    topics = records.replace_topics(
        [
            TopicOutline(chapter_ref="Ch. 1", title="Slow Topic", concept_summary="Slow concept").model_dump(),
            make_topic(title="Failed Topic").model_dump(),
        ],
        initial_batch=2,
    )
    t_slow, t_failed = topics[0]["id"], topics[1]["id"]
    records.set_topic_status(t_failed, "failed", "Earlier failure")
    records.set_topic_status(t_slow, "queued")
    records.set_library_status("generating")

    monkeypatch.setenv("SUBQ_API_KEY", "test-key")
    script_payload = GroundedReelScript(
        title="Slow Reel",
        key_facts=["Fact 1"],
        faux_comments=[],
        beats=[Beat(narration="Beat 1.", visual_cue="Wave")],
    )
    monkeypatch.setattr(agents, "grounded_reel_script_agent", lambda *_a, **_k: FakeAgent(script_payload))
    monkeypatch.setattr(agents, "reel_html_agent", lambda *_a, **_k: FakeAgent(VALID_HTML))

    async def scenario():
        started = asyncio.Event()
        release = asyncio.Event()
        orig_to_thread = asyncio.to_thread

        async def controlled_to_thread(fn, *args, **kwargs):
            if fn is corpus.library_payload:
                started.set()
                await release.wait()
                return ("prompt", [], [])
            return await orig_to_thread(fn, *args, **kwargs)

        monkeypatch.setattr(pipeline.asyncio, "to_thread", controlled_to_thread)
        task = pipeline.schedule_topic(t_slow)
        await started.wait()
        pipeline.stop_generation()
        release.set()
        try:
            await task
        except asyncio.CancelledError:
            pass

    asyncio.run(scenario())
    assert records.get_topic(t_slow)["status"] == "pending"
    assert bundles.get_bundle(t_slow) is None
    assert records.get_library_state()["status"] == "idle"

