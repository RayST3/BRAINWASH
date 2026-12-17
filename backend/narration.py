import hashlib
import io
import os
import random
import threading
from functools import lru_cache
from pathlib import Path

import soundfile

_lock = threading.Lock()

FALLBACK_VOICES = (
    "cosette", "marius", "javert", "alba", "jean", "anna", "vera", "fantine",
    "charles", "paul", "eponine", "azelma", "george", "mary", "jane", "michael",
    "eve", "bill_boerst", "peter_yearsley", "stuart_bell", "caro_davy",
    "giovanni", "lola", "juergen", "rafael", "daan", "estelle",
)


def _cache_file(text: str, voice: str) -> Path:
    db_parent = Path(os.environ.get("SAVANT_DB_PATH", "data/sessions.sqlite3")).parent
    digest = hashlib.sha256(f"{voice}\0{text}".encode("utf-8")).hexdigest()
    return db_parent / "audio_cache" / f"{digest}.wav"


@lru_cache(maxsize=1)
def _engine():
    from pocket_tts import TTSModel

    return TTSModel.load_model()


@lru_cache(maxsize=32)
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


def available_voices() -> list[str]:
    custom = (os.environ.get("POCKET_TTS_VOICES") or "").strip()
    if custom:
        voices = [item.strip() for item in custom.split(",") if item.strip()]
        if voices:
            return voices
    try:
        from pocket_tts.utils.utils import _ORIGINS_OF_PREDEFINED_VOICES

        return list(_ORIGINS_OF_PREDEFINED_VOICES.keys())
    except Exception:
        return list(FALLBACK_VOICES)


def default_voice() -> str:
    return os.environ.get("POCKET_TTS_VOICE", "alba")


def random_voice() -> str:
    return random.choice(available_voices())


def synthesize(text: str, voice: str | None = None) -> bytes:
    return _synthesize_cached(text, voice or default_voice())


def wav_duration(wav: bytes) -> float:
    info = soundfile.info(io.BytesIO(wav))
    return float(info.frames) / float(info.samplerate or 1)
