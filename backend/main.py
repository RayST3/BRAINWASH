import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

if "pytest" not in sys.modules:
    try:
        from dotenv import load_dotenv

        load_dotenv(ROOT / ".env")
    except ImportError:
        pass

if __name__ != "__main__":
    from backend.app import app

__all__ = ["app"]


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    if host == "0.0.0.0":
        os.environ.setdefault("ALLOWED_HOSTS", "*")
        os.environ.setdefault("ALLOWED_ORIGINS", "*")

    from backend.app import app

    uvicorn.run(app, host=host, port=port)
