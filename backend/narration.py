import io
import os
import threading
from functools import lru_cache
from pathlib import Path

import espeakng_loader
import soundfile
from kokoro_onnx import EspeakConfig, Kokoro

_lock = threading.Lock()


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


def synthesize(text: str) -> bytes:
    with _lock:
        samples, rate = _engine().create(
            text, voice=os.environ.get("KOKORO_VOICE", "af_heart"), speed=1.0, lang="en-us"
        )
    audio = io.BytesIO()
    soundfile.write(audio, samples, rate, format="WAV")
    return audio.getvalue()
