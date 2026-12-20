import { LARK_MESSAGE_SYNC } from "./LarkMessageSync.ts";

// VibeBoss: the fixed Lark fetch. The Lark agent runs it once with its own identity; it writes
// facts.json (ids, senders, times, text, links) so the model never fetches or copies facts itself.
export const LARK_FETCH_SCRIPT = String.raw`#!/usr/bin/env python3
# KevinHarness: fixed Lark fetch. Run by an agent that holds the user's Lark identity (lark-cli --as user).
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
    # Doubao's bundled lark-cli has no "auth" command; this is the documented way to read the signed-in user.
    try:
        p = subprocess.run(["lark-cli", "contact", "+get-user", "--as", "user", "--format", "json"], capture_output=True, text=True, timeout=20)
        reply = json.loads(p.stdout)
        uid = reply["data"]["user"]["open_id"]
        if p.returncode == 0 and reply.get("ok") is True and isinstance(uid, str) and uid.startswith("ou_"):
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
        **({"deleted": m["deleted"]} if isinstance(m.get("deleted"), bool) else {}),
    }


${LARK_MESSAGE_SYNC}
`;
