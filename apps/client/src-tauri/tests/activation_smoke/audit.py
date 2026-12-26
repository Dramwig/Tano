# SPDX-License-Identifier: Apache-2.0
"""Read only the disposable application fixture after the Wry child exits."""
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import sys


def check(value, label):
    if not value:
        raise ValueError(label)


def single_row(path, sql):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        check(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "SQLite integrity")
        rows = db.execute(sql).fetchall()
        check(len(rows) == 1, "record count")
        return rows[0]


def digest(raw):
    return sha256(raw).hexdigest()


def record(value):
    return digest(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode())


def audit(data, root, phase):
    check(phase in ("create", "restart"), "phase")
    check(re.fullmatch(r"app\.tano\.retention\.[a-zA-Z0-9]{16}", data.name), "must be a test application")
    marker = data.name.rsplit(".", 1)[1]
    message = "记录 " + marker
    expected = json.loads((root / "expected.json").read_bytes())
    workspace = root / "workspace"
    doc = (workspace / "sample.md").read_bytes()
    check(doc == "# 保留数据\n".encode(), "Markdown changed")
    check(json.loads((workspace / ".tano/config.json").read_bytes())["id"] == expected["workspaceId"],
          "workspace identity changed")
    event_id = expected["eventId"]
    check(re.fullmatch(r"[0-9a-f]{6}", event_id), "plan id")
    plan = (data / "unified-space/.tano/objects" / (event_id + ".tano.json")).read_bytes()
    check(json.loads(plan) == dict(version=1, id=event_id, type="event", name="个人计划 " + marker,
                                   description="离线测试", archived=False, properties={"checkable": True}), "personal plan")
    sync = (data / "planning-sync.json").read_bytes()
    accounts = (data / "planning-connections.json").read_bytes()
    calendar, = json.loads(sync)["connections"]
    account, = json.loads(accounts).values()
    check(account["id"] == calendar["accountId"] and calendar["id"] == "calendar-" + marker
          and not calendar["enabled"] and not calendar["uploadNew"] and calendar["direction"] == "pull"
          and account["provider"] == "ics" and account["label"] == "离线日历", "local calendar")
    draft = single_row(data / "mail.sqlite", """
        SELECT id, account_id, to_json, cc_json, bcc_json, subject,
               markdown_body, in_reply_to, references_json, updated_at FROM mail_drafts
    """)
    check(draft[:-1] == ("draft-" + marker, "offline", '["test@example.invalid"]', "[]", "[]",
                         "离线草稿", message, None, "[]") and draft[-1] > 0, "draft content")
    session_id = "8317be9a-722e-458f-bcc5-fa0c6afedfed"
    sessions = list((data / "assistant/sessions").glob("*/" + session_id + ".json"))
    check(len(sessions) == 1, "session count")
    raw = sessions[0].read_bytes()
    session = json.loads(raw)
    check(session["workspaceId"] == expected["workspaceId"] and session["id"] == session_id
          and session["title"] == message and session["revision"] == 1
          and session["messages"][0]["content"] == message, "session content")
    rev, payload = single_row(sessions[0].with_name("inbox.sqlite"), "SELECT revision,data FROM inbox")
    inbox = json.loads(payload)
    check(rev == inbox["revision"] == 1 and inbox["workspaceId"] == expected["workspaceId"]
          and len(inbox["tasks"]) == 1 and len(inbox["bindings"]) == 1, "inbox revision")
    task = inbox["tasks"][0]
    check(task["status"] == "cancelled" and task["event"]["body"] == message
          and task["sessionId"] == session_id and task["event"]["source"]["fileId"] == expected["fileId"],
          "task identity")
    stored = dict(document=digest(doc), plan=digest(plan), sync=digest(sync), accounts=digest(accounts), mail=record(draft),
                  session=digest(raw), inbox=digest(payload.encode()))
    print("offline retention " + json.dumps({"phase": phase, "stored": stored}), flush=True)


if __name__ == "__main__":
    audit(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True), sys.argv[3])
