import os
import tempfile

os.environ.setdefault(
    "SAVANT_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="savant-test-"), "test.sqlite3"),
)
