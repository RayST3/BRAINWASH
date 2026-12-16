import hashlib
import io
import os
import threading
from functools import lru_cache
from pathlib import Path

import soundfile

_lock = threading.Lock()


def _cache_file(text: str, voice: str) -> Path:
    db_parent = Path(os.environ.get("SAVANT_DB_PATH", "data/sessions.sqlite3")).parent
    digest = hashlib.sha256(f"{voice}\0{text}".encode("utf-8")).hexdigest()
    return db_parent / "audio_cache" / f"{digest}.wav"


@lru_cache(maxsize=1)
def _engine():
    from pocket_tts import TTSModel

    return TTSModel.load_model()


@lru_cache(maxsize=8)
def _voice_state(voice: str):
    return _engine().get_state_for_audio_prompt(voice)


@lru_cache(maxsize=128)
def _synthesize_cached(text: str, voice: str) -> bytes:
    cached = _cache_file(text, voice)
    if cached.is_file():
        return cached.read_bytes()
    with _lock:
        engine = _engine()
        audio = engine.generate_audio(_voice_state(voice), text)
    samples = audio.detach().cpu().numpy() if hasattr(audio, "detach") else audio.numpy()
    buffer = io.BytesIO()
    soundfile.write(buffer, samples, engine.sample_rate, format="WAV")
    wav = buffer.getvalue()
    try:
        cached.parent.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(wav)
    except OSError:
        pass
    return wav


def default_voice() -> str:
    return os.environ.get("POCKET_TTS_VOICE", "alba")


def synthesize(text: str, voice: str | None = None) -> bytes:
    return _synthesize_cached(text, voice or default_voice())


def wav_duration(wav: bytes) -> float:
    info = soundfile.info(io.BytesIO(wav))
    return float(info.frames) / float(info.samplerate or 1)
