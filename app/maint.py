"""Обслуживание (systemd-таймеры): python -m app.maint backup | cleanup.

backup  — копия БД в backups/polit-ГГГГ-ММ-ДД.db (онлайн-бэкап SQLite), копии старше 14 дней удаляются;
cleanup — незавершённые сессии старше 30 дней удаляются вместе с ответами и событиями.
"""
import sqlite3
import sys
import time
from datetime import date
from pathlib import Path

from . import db

BACKUPS = Path(__file__).resolve().parent.parent / "backups"


def backup():
    BACKUPS.mkdir(exist_ok=True)
    dst = BACKUPS / f"polit-{date.today():%Y-%m-%d}.db"
    src = sqlite3.connect(db.path())
    out = sqlite3.connect(dst)
    with out:
        src.backup(out)
    out.close(); src.close()
    cutoff = time.time() - 14 * 86400
    for f in BACKUPS.glob("polit-*.db"):
        if f.stat().st_mtime < cutoff:
            f.unlink()
    print("backup", dst.name)


def cleanup():
    cutoff = int(time.time()) - 30 * 86400
    with db.tx() as c:
        old = "SELECT id FROM sessions WHERE finished_at IS NULL AND created_at < ?"
        c.execute(f"DELETE FROM answers WHERE session_id IN ({old})", (cutoff,))
        c.execute(f"DELETE FROM events WHERE session_id IN ({old})", (cutoff,))
        n = c.execute("DELETE FROM sessions WHERE finished_at IS NULL AND created_at < ?", (cutoff,)).rowcount
    # события «open» (без сессии) остаются: это голый счётчик посещений для воронки
    print("removed sessions:", n)


if __name__ == "__main__":
    {"backup": backup, "cleanup": cleanup}[sys.argv[1]]()
