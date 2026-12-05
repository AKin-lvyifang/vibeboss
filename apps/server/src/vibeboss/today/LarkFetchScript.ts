// VibeBoss: the fixed Lark fetch. The Lark agent runs it once with its own identity; it writes
// facts.json (ids, senders, times, text, links) so the model never fetches or copies facts itself.
export const LARK_FETCH_SCRIPT = String.raw`#!/usr/bin/env python3
# VibeBoss: fixed Lark fetch. Run by an agent that holds the user's Lark identity (lark-cli --as user).
# Reads pinned chats in full, plus @me and private messages everywhere, within one time window.
# Writes facts.json next to this file. Facts only: ids, senders, times, text, links. No judgment.
import json, subprocess, sys, os, concurrent.futures as cf

HERE = os.path.dirname(os.path.abspath(__file__))
START, END = sys.argv[1], sys.argv[2]
TEXT_MAX = 800


def lark(args):
    try:
        p = subprocess.run(["lark-cli", *args, "--format", "json"], capture_output=True, text=True, timeout=180)
    except Exception as e:  # noqa: BLE001
        return None, f"run failed: {e}"
    out = p.stdout.strip()
    try:
        data = json.loads(out) if out else None
    except ValueError:
        return None, (p.stderr or out)[-300:]
    if isinstance(data, dict) and data.get("ok") is False:
        err = data.get("error") or {}
        return None, f"{err.get('code', '')} {err.get('message', '')}".strip()
    return data, None


def walk(o, key):
    if isinstance(o, dict):
        if key in o:
            yield o
        for v in o.values():
            yield from walk(v, key)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v, key)


def current_user_id():
    # The same CLI identity as the fetch; no network verification or extra permissions.
    try:
        p = subprocess.run(["lark-cli", "auth", "status", "--json"], capture_output=True, text=True, timeout=5)
        user = json.loads(p.stdout)["identities"]["user"]
        uid = user.get("openId")
        if p.returncode == 0 and user.get("available") is True and isinstance(uid, str) and uid.startswith("ou_"):
            return uid
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.TimeoutExpired):
        pass
    return None


SELF_ID = current_user_id()


def compact(m, chat=None):
    s = m.get("sender") or {}
    text = m.get("content") or ""
    if not isinstance(text, str):
        text = json.dumps(text, ensure_ascii=False)
    return {
        "id": m.get("message_id"),
        "chatId": m.get("chat_id") or (chat or {}).get("id"),
        "chat": m.get("chat_name") or (chat or {}).get("name") or "",
        "chatType": m.get("chat_type") or (chat or {}).get("mode") or "",
        "sender": s.get("name") or "",
        "senderType": s.get("sender_type") or "",
        "fromSelf": bool(SELF_ID and SELF_ID in (s.get("id"), s.get("open_id"), s.get("sender_id"))),
        "at": m.get("create_time") or "",
        "text": text[:TEXT_MAX],
        "link": m.get("message_app_link") or "",
        "replyTo": m.get("reply_to") or m.get("parent_id") or "",
        "deleted": bool(m.get("deleted")),
    }


gaps, messages, chats = [], {}, []

pinned, err = lark(["im", "+feed-shortcut-list", "--as", "user"])
if err:
    gaps.append({"scope": "pinned", "error": err})
else:
    seen = set()
    for c in walk(pinned, "chat_id"):
        cid = c.get("chat_id")
        if cid and cid not in seen:
            seen.add(cid)
            chats.append({"id": cid, "name": c.get("name") or "", "mode": c.get("chat_mode") or ""})


def chat_messages(c):
    data, e = lark(["im", "+chat-messages-list", "--as", "user", "--chat-id", c["id"], "--start", START, "--end", END,
                    "--order", "asc", "--page-all", "--page-limit", "20", "--no-reactions"])
    return c, data, e


with cf.ThreadPoolExecutor(max_workers=6) as pool:
    for c, data, e in pool.map(chat_messages, chats):
        if e:
            gaps.append({"scope": "chat", "chatId": c["id"], "chat": c["name"], "error": e})
            continue
        for m in walk(data, "message_id"):
            row = compact(m, c)
            row["pinned"] = True
            if row["id"]:
                messages[row["id"]] = row

for scope, extra in (("at_me", ["--is-at-me"]), ("p2p", ["--chat-type", "p2p"])):
    data, e = lark(["im", "+messages-search", "--as", "user", "--query", "", *extra, "--start", START, "--end", END,
                    "--page-size", "50", "--page-all"])
    if e:
        gaps.append({"scope": scope, "error": e})
        continue
    for m in walk(data, "message_id"):
        row = compact(m)
        if row["id"] and row["id"] not in messages:
            row[scope] = True
            messages[row["id"]] = row
        elif row["id"]:
            messages[row["id"]][scope] = True

rows = sorted(messages.values(), key=lambda r: r["at"])
with open(os.path.join(HERE, "facts.json"), "w", encoding="utf-8") as f:
    json.dump({"start": START, "end": END, "chats": chats, "messages": rows, "gaps": gaps}, f, ensure_ascii=False)
print(f"VIBEBOSS_FETCH_DONE messages={len(rows)} chats={len(chats)} gaps={len(gaps)}")
`;
