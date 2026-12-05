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


def lark(args, field):
    try:
        p = subprocess.run(["lark-cli", *args, "--format", "json"], capture_output=True, text=True, timeout=180)
    except Exception as e:  # noqa: BLE001
        return [], f"run failed: {e}"
    try:
        reply = json.loads(p.stdout)
    except ValueError:
        reply = None
    if not isinstance(reply, dict):
        return [], (p.stderr.strip() or p.stdout.strip() or "飞书未返回 JSON 对象")[-300:]
    if p.returncode != 0 or reply.get("ok", True) is not True or reply.get("code", 0) != 0 or reply.get("error") is not None:
        err = reply.get("error")
        reason = (err.get("message") or err.get("code")) if isinstance(err, dict) else err
        fallback = f"飞书命令退出（{p.returncode}）" if p.returncode else "飞书未确认请求成功"
        return [], str(reason or p.stderr.strip() or fallback)[-300:]

    data = reply.get("data", reply)
    rows = data.get(field) if isinstance(data, dict) else data
    if not isinstance(rows, list):
        return [], f"飞书返回缺少 {field} 列表"
    problem = None
    for part in (reply, data):
        if not isinstance(part, dict):
            continue
        meta = part.get("meta") or {}
        pagination = meta.get("pagination", {}) if isinstance(meta, dict) else {}
        if part.get("has_more", False) is not False or (isinstance(pagination, dict) and pagination.get("complete", True) is not True):
            problem = "飞书仅返回部分结果"
    valid = []
    for row in rows:
        if not isinstance(row, dict):
            problem = f"飞书 {field} 列表含无效记录"
            continue
        if field == "shortcuts":
            # Other feed card types are valid shortcuts, but are not Lark chats.
            if row.get("type", 1) not in (1, "1", "CHAT") and row.get("feed_card_id"):
                continue
            detail = row.get("detail", row)
            if isinstance(detail, dict) and isinstance(detail.get("chat_id"), str) and detail["chat_id"]:
                valid.append(detail)
                continue
            problem = "飞书置顶会话缺少详情"
            if isinstance(row.get("feed_card_id"), str) and row["feed_card_id"]:
                valid.append({"chat_id": row["feed_card_id"]})
        elif isinstance(row.get("message_id"), str) and row["message_id"]:
            valid.append(row)
        else:
            problem = "飞书消息缺少编号"
    return valid, problem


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
    s = m.get("sender") if isinstance(m.get("sender"), dict) else {}
    text = m.get("content") or ""
    if not isinstance(text, str):
        text = json.dumps(text, ensure_ascii=False)
    sender_ids = [v for k in ("id", "open_id", "sender_id") if isinstance(v := s.get(k), str) and v.startswith("ou_")]
    return {
        "id": m.get("message_id"),
        "chatId": m.get("chat_id") or (chat or {}).get("id"),
        "chat": m.get("chat_name") or (chat or {}).get("name") or "",
        "chatType": m.get("chat_type") or (chat or {}).get("mode") or "",
        "sender": s.get("name") or "",
        "senderType": s.get("sender_type") or "",
        **({"fromSelf": SELF_ID in sender_ids} if SELF_ID and sender_ids else {}),
        "at": m.get("create_time") or "",
        "text": text[:TEXT_MAX],
        "link": m.get("message_app_link") or "",
        "replyTo": m.get("reply_to") or m.get("parent_id") or "",
        "deleted": bool(m.get("deleted")),
    }


gaps, messages, chats = [], {}, []

pinned, err = lark(["im", "+feed-shortcut-list", "--as", "user"], "shortcuts")
if err:
    gaps.append({"scope": "pinned", "error": err})
seen = set()
for c in pinned:
    cid = c["chat_id"]
    if cid not in seen:
        seen.add(cid)
        chats.append({"id": cid, "name": c.get("name") or "", "mode": c.get("chat_mode") or ""})


def chat_messages(c):
    data, e = lark(["im", "+chat-messages-list", "--as", "user", "--chat-id", c["id"], "--start", START, "--end", END,
                    "--order", "asc", "--page-all", "--page-limit", "20", "--no-reactions"], "messages")
    return c, data, e


with cf.ThreadPoolExecutor(max_workers=6) as pool:
    for c, data, e in pool.map(chat_messages, chats):
        if e:
            gaps.append({"scope": "chat", "chatId": c["id"], "chat": c["name"], "error": e})
        for m in walk(data, "message_id"):
            row = compact(m, c)
            row["pinned"] = True
            if row["id"]:
                messages[row["id"]] = row

for scope, extra in (("at_me", ["--is-at-me"]), ("p2p", ["--chat-type", "p2p"])):
    data, e = lark(["im", "+messages-search", "--as", "user", "--query", "", *extra, "--start", START, "--end", END,
                    "--page-size", "50", "--page-all"], "messages")
    if e:
        gaps.append({"scope": scope, "error": e})
    for m in walk(data, "message_id"):
        row = compact(m)
        if row["id"] and row["id"] not in messages:
            row[scope] = True
            messages[row["id"]] = row
        elif row["id"]:
            messages[row["id"]][scope] = True

rows = sorted(messages.values(), key=lambda r: r["at"])
with open(os.path.join(HERE, "facts.json"), "w", encoding="utf-8") as f:
    json.dump({"start": START, "end": END, "chats": chats, "messages": rows, "gaps": gaps, "selfIdentityKnown": bool(SELF_ID)}, f, ensure_ascii=False)
print(f"VIBEBOSS_FETCH_DONE messages={len(rows)} chats={len(chats)} gaps={len(gaps)}")
`;
