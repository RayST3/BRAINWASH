import hashlib
import io
import os
import threading
from functools import lru_cache
from pathlib import Path

import espeakng_loader
import soundfile
from kokoro_onnx import EspeakConfig, Kokoro

_lock = threading.Lock()


def _cache_file(text: str, voice: str) -> Path:
    db_parent = Path(os.environ.get("SAVANT_DB_PATH", "data/sessions.sqlite3")).parent
    digest = hashlib.sha256(f"{voice}\0{text}".encode("utf-8")).hexdigest()
    return db_parent / "audio_cache" / f"{digest}.wav"


@lru_cache(maxsize=1)
def _engine() -> Kokoro:
    directory = Path(os.environ.get("KOKORO_MODEL_DIR", "data/kokoro"))
    model = directory / "kokoro-v1.0.onnx"
    voices = directory / "voices-v1.0.bin"
    if not model.is_file() or not voices.is_file():
        raise RuntimeError(f"Kokoro model files are missing from {directory}")
    espeak = EspeakConfig(
        lib_path=espeakng_loader.get_library_path(),
        data_path=espeakng_loader.get_data_path(),
    )
    return Kokoro(str(model), str(voices), espeak_config=espeak)


@lru_cache(maxsize=64)
def _synthesize_cached(text: str, voice: str) -> bytes:
    cached = _cache_file(text, voice)
    if cached.is_file():
        return cached.read_bytes()
    with _lock:
        samples, rate = _engine().create(
            text, voice=voice, speed=1.0, lang="en-us"
        )
    audio = io.BytesIO()
    soundfile.write(audio, samples, rate, format="WAV")
    wav = audio.getvalue()
    try:
        cached.parent.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(wav)
    except OSError:
        pass
    return wav


def synthesize(text: str) -> bytes:
    voice = os.environ.get("KOKORO_VOICE", "af_heart")
    return _synthesize_cached(text, voice)
