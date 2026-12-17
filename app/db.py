"""SQLite (WAL): одно соединение на процесс (uvicorn с одним воркером), доступ под замком."""
import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, bank_version INTEGER NOT NULL,
  device TEXT, country TEXT, referrer_host TEXT, started_at INTEGER, finished_at INTEGER,
  root TEXT, answer_writes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS answers (
  session_id TEXT NOT NULL REFERENCES sessions(id), item_id TEXT NOT NULL,
  value INTEGER NOT NULL CHECK (value BETWEEN -2 AND 2), ord INTEGER NOT NULL,
  answered_at INTEGER NOT NULL, PRIMARY KEY (session_id, ord)
);
CREATE TABLE IF NOT EXISTS results (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id),
  econ REAL, auth REAL, cult REAL, glob REAL,
  econ_sd REAL, auth_sd REAL, cult_sd REAL, glob_sd REAL,
  top1 TEXT, top2 TEXT, top3 TEXT, n_questions INTEGER, duration_s INTEGER,
  early_finish INTEGER DEFAULT 0, tensions TEXT
);
CREATE TABLE IF NOT EXISTS events (session_id TEXT, type TEXT NOT NULL, ts INTEGER NOT NULL, meta TEXT);
CREATE INDEX IF NOT EXISTS idx_answers_item ON answers(item_id);
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(type, ts);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_root ON sessions(root);
CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at);
"""

_lock = threading.RLock()
_conn = None


def path():
    return os.environ.get("DB_PATH") or str(Path(__file__).resolve().parent.parent / "data" / "polit.db")


def connect(p=None):
    conn = sqlite3.connect(p or path(), check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.executescript(SCHEMA)
    return conn


def conn():
    global _conn
    with _lock:
        if _conn is None:
            _conn = connect()
        return _conn


@contextmanager
def tx():
    """Транзакция под общим замком: BEGIN IMMEDIATE … COMMIT/ROLLBACK."""
    c = conn()
    with _lock:
        c.execute("BEGIN IMMEDIATE")
        try:
            yield c
        except BaseException:
            c.execute("ROLLBACK")
            raise
        c.execute("COMMIT")


def query(sql, args=()):
    with _lock:
        return conn().execute(sql, args).fetchall()
