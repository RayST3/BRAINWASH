import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend import main, savant
from backend.svg import validate_svg


SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><circle cx="50" cy="50" r="20" fill="#ff0000"><animate attributeName="opacity" from="0" to="1" dur="1s" fill="freeze"/></circle></svg>'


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

    def create(self, **kwargs):
        self.calls.append(kwargs)
        svg = "<script/>" if self.invalid else SVG
        result = {"title": "Test", "scenes": [{"narration": "A test scene.", "svg": svg}]}
        return SimpleNamespace(status="completed", id=f"response_{len(self.calls)}", output_text=json.dumps(result))


@pytest.fixture
def api(monkeypatch, tmp_path):
    monkeypatch.setenv("SAVANT_DB_PATH", str(tmp_path / "sessions.sqlite3"))
    fake = SimpleNamespace(files=FakeFiles(), responses=FakeResponses())
    monkeypatch.setattr(savant, "client", lambda: fake)
    with TestClient(main.app) as test_client:
        yield test_client, fake


def create_session(client, name="source.pdf", content=b"document"):
    return client.post("/api/sessions", files={"file": (name, content)}, data={"style": "vector"})


def test_persistent_session_and_followup_context(api):
    client, fake = api
    response = create_session(client)
    assert response.status_code == 201
    sid = response.json()["id"]
    initial = client.post(f"/api/sessions/{sid}/generate", json={})
    assert initial.status_code == 200
    assert fake.responses.calls[0]["input"][0] == {"type": "input_file", "file_id": "file_123"}
    answer = client.post(f"/api/sessions/{sid}/generate", json={"question": "Why?"})
    assert answer.status_code == 200
    assert fake.responses.calls[1]["previous_response_id"] == "response_1"
    assert len(client.get(f"/api/sessions/{sid}").json()["turns"]) == 2
    with TestClient(main.app) as restarted:
        assert restarted.get(f"/api/sessions/{sid}").json()["turns"][1]["question"] == "Why?"
    assert fake.responses.calls[1]["instructions"] == fake.responses.calls[0]["instructions"]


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
