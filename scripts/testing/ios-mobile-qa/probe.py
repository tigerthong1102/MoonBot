"""Probe a running synthetic fixture over verified loopback TLS, without the simulator."""
import json
import ssl
import sys
import uuid
from urllib.request import HTTPSHandler, ProxyHandler, Request, build_opener

port = int(sys.argv[1])
origin = f"https://127.0.0.1:{port}"
client = build_opener(ProxyHandler({}), HTTPSHandler(context=ssl.create_default_context(cafile=sys.argv[2])))
headers = {"Content-Type": "application/json", "Origin": origin}

def call(path, data=None):
    body = None if data is None else json.dumps(data).encode()
    with client.open(Request(origin + path, data=body, headers=headers), timeout=10) as response:
        return json.load(response)

email = "iosqa@example.test"
call("/mobile/code", {"email": email})
auth = call("/mobile/login", {"client": "companion", "desktopDrafts": "deny", "email": email, "otp": "12345678"})
headers["Authorization"] = "Bearer " + auth["token"]
thread = call("/api/bots")["bots"][0]["id"]
turn = str(uuid.uuid4())
call(f"/api/bots/{thread}/messages", {"sendId": turn, "threadId": thread, "text": "Fixture QA"})
scope = call("/api/mobile-history")
owner = scope["account"]
call("/api/today?since=0")
prior = call("/api/reminders")
rid = str(uuid.uuid4())
saved = call("/api/reminders/create", {"id": rid, "account": owner, "revision": prior["revision"],
                                      "title": "Fixture QA", "time": "08:05", "timeZone": "Asia/Ho_Chi_Minh"})
assert any(x["id"] == rid for x in call("/api/reminders")["reminders"])
call("/api/reminders/remove", {"id": rid, "account": owner, "revision": saved["revision"]})
source = {"thread": thread, "turn": turn, "part": "answer"}

def excerpt(action, fields):
    return call("/api/excerpts/" + action, {"account": owner, "historyGeneration": scope["historyGeneration"], **fields})

prepared = excerpt("prepare", source)
assert prepared["content"] == "Xin chào"
saved = excerpt("save", {**source, **{k: prepared[k] for k in ("instance", "fingerprint", "revision")},
                         "start": 4, "end": 8, "consent": "save-selected-excerpt"})
assert excerpt("citation", {"id": saved["id"]})["quote"] == "chào"
excerpt("forget", saved)
print("Passed HTTPS OTP, chat, Today, reminder create/remove and excerpt save/citation/forget")

def schedule(action, fields):
    return call("/api/ai-routines/" + action, {"account": owner, **fields})

instruction = {"prompt": "QA synthetic routine", "time": "09:00", "timeZone": "Asia/Ho_Chi_Minh", "runs": 1}
schedule_id = str(uuid.uuid4())
quote = schedule("quote", instruction)
assert quote["model"] == "openai/gpt-4.1-mini"
assert quote["expires"] > quote["nextAt"]
assert quote["totalMicros"] == quote["perRunMicros"] > 0
assert all(row["id"] != schedule_id for row in schedule("list", {})["schedules"])
enabled = schedule("enable", {**instruction, **quote, "id": schedule_id, "consent": "schedule-managed-ai"})
row = next(row for row in enabled["schedules"] if row["id"] == schedule_id)
assert row["active"] == 1 and row["expires"] == quote["expires"]
schedule("revoke", {"id": schedule_id, "version": row["version"]})
assert next(row for row in schedule("list", {})["schedules"] if row["id"] == schedule_id)["active"] == 0
print("Passed synthetic wallet schedule quote, enable, revoke and readback")
