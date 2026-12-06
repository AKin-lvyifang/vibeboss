// Runs in the same fixed Python process as the Lark CLI calls, under the server's sync lock.
export const LARK_MESSAGE_SYNC = String.raw`
from datetime import datetime

def minute(value):
    return int(datetime.fromisoformat(value).timestamp()) // 60 * 60


def iso(stamp):
    return datetime.fromtimestamp(stamp).astimezone().isoformat(timespec="seconds")


def merge(intervals):
    merged = []
    for left, right in sorted(intervals):
        if left >= right:
            continue
        if merged and left <= merged[-1][1]:
            merged[-1][1] = max(right, merged[-1][1])
        else:
            merged.append([left, right])
    return merged


def missing(left, right, covered):
    result = []
    for a, b in covered:
        if b <= left or a >= right:
            continue
        if left < a:
            result.append([left, a])
        left = max(left, b)
    if left < right:
        result.append([left, right])
    return result


def subtract(intervals, left, right):
    result = []
    for a, b, *detail in intervals:
        if a < left:
            result.append([a, min(b, left), *detail])
        if b > right:
            result.append([max(a, right), b, *detail])
    return result


def merge_message(previous, incoming):
    # Sparse listings can omit details even when the same message was already seen in full.
    merged = previous.copy()
    for field, value in incoming.items():
        if field not in merged or (value is not None and value != ""):
            merged[field] = value
    return merged


def sync(request, cache):
    start, end = minute(START), minute(END)
    sources = cache["sources"]
    messages = {m["id"]: m for m in cache["messages"]}
    roster, roster_error = lark(["im", "+feed-shortcut-list", "--as", "user"], "shortcuts")
    chats = {c["id"]: c for c in cache["chats"]} if roster_error else {}
    for c in roster:
        cid = c["chat_id"]
        old = chats.get(cid, {})
        chats[cid] = {"id": cid, "name": c.get("name") or old.get("name", ""),
                      "mode": c.get("chat_mode") or old.get("mode", "")}

    def state(key):
        return sources.setdefault(key, {"covered": [], "gaps": [], "ids": []})

    def fetch_source(key):
        source = state(key)
        covered = source["covered"]
        ranges = missing(start, end, covered)
        if not ranges:
            return None
        a, b = ranges[0][0], ranges[-1][1]
        if len(ranges) == 1 and covered and b == end and a == covered[-1][1]:
            a = max(start, a - 600)
        chat = chats.get(key)
        if chat:
            args = ["im", "+chat-messages-list", "--as", "user", "--chat-id", key,
                    "--order", "asc", "--page-all", "--page-limit", "20"]
        else:
            extra = ["--is-at-me"] if key == "at_me" else ["--chat-type", "p2p"]
            args = ["im", "+messages-search", "--as", "user", "--query", "", *extra,
                    "--page-size", "50", "--page-all"]
        data, error = lark([*args, "--start", iso(a), "--end", iso(b), "--no-reactions"], "messages")
        rows = []
        for m in walk(data, "message_id"):
            row = compact(m, chat)
            try:
                at = minute(row["at"])
            except (TypeError, ValueError, OverflowError):
                error = error or "飞书消息缺少有效时间"
                continue
            if row["id"] and a <= at < b:
                rows.append(row)
        return key, a, b, rows, error

    def apply(result):
        if result is None:
            return
        key, a, b, rows, error = result
        source = state(key)
        ids = dict.fromkeys(source["ids"])
        source["gaps"] = subtract(source["gaps"], a, b)
        if error:
            # A failed wider read leaves previously complete subwindows usable.
            source["gaps"].extend([left, right, error] for left, right in missing(a, b, source["covered"]))
        else:
            source["covered"] = merge([*source["covered"], [a, b]])
            ids = {i: None for i in ids if not a <= minute(messages[i]["at"]) < b}
        for row in rows:
            i = row["id"]
            messages[i] = merge_message(messages.get(i, {}), row)
            ids[i] = None
        source["ids"] = list(ids)

    def errors(key):
        return [err for a, b, err in state(key)["gaps"] if a < end and b > start]

    for key in ("at_me", "p2p"):
        apply(fetch_source(key))
    omit = set(request["skip"]) if not roster_error and not errors("at_me") else set()
    skipped = [cid for cid, c in chats.items() if cid in omit and c["mode"] in ("group", "topic")
               and not errors(cid) and missing(start, end, state(cid)["covered"])]
    read_chats = [cid for cid in chats if cid not in skipped]
    with cf.ThreadPoolExecutor(max_workers=6) as pool:
        for result in pool.map(fetch_source, read_chats):
            apply(result)

    rows = {}
    gaps = [{"scope": "pinned", "error": roster_error}] if roster_error else []
    for key in [*chats, "at_me", "p2p"]:
        chat = chats.get(key)
        if key not in skipped:
            for err in dict.fromkeys(errors(key)):
                gap = {"scope": key, "error": err}
                if chat:
                    gap.update(scope="chat", chatId=key, chat=chat["name"])
                gaps.append(gap)
        for i in state(key)["ids"]:
            message = messages[i]
            if start <= minute(message["at"]) < end:
                row = rows.setdefault(i, message.copy())
                row["pinned" if chat else key] = True
                current = chats.get(row["chatId"])
                if current:
                    row["pinned"] = True
                    row["chat"] = row["chat"] or current["name"]
                    row["chatType"] = row["chatType"] or current["mode"]

    # Concurrent consumers can have different windows; retain just the spans needed to slice issues.
    issues = [["pinned", start, end, roster_error]] if roster_error else []
    for key in [*chats, "at_me", "p2p"]:
        if key in skipped:
            issues.extend([key, a, b, None] for a, b in missing(start, end, state(key)["covered"]))
        else:
            issues.extend([key, a, b, err] for a, b, err in state(key)["gaps"] if a < end and b > start)
    facts = {"issues": issues, "start": START, "end": END, "chats": list(chats.values()), "gaps": gaps,
             "messages": sorted(rows.values(), key=lambda r: r["at"]),
             "selfIdentityKnown": bool(SELF_ID), "skippedChatIds": skipped}
    if request["retainFrom"] is not None:
        cutoff = request["retainFrom"]
        retained = set()
        for key, source in list(sources.items()):
            source["covered"] = [[max(a, cutoff), b] for a, b in source["covered"] if b > cutoff]
            source["gaps"] = [[max(a, cutoff), b, e] for a, b, e in source["gaps"] if b > cutoff]
            source["ids"] = [i for i in source["ids"] if minute(messages[i]["at"]) >= cutoff]
            retained.update(source["ids"])
            if not any(source.values()):
                del sources[key]
        cache.update(chats=list(chats.values()), messages=[messages[i] for i in sorted(retained)])
        write_json("updated.json", cache)
    write_json("facts.json", facts)
    print(f"VIBEBOSS_FETCH_DONE messages={len(rows)} chats={len(chats)} gaps={len(gaps)}")


def write_json(name, data):
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))


with open(os.path.join(HERE, "request.json"), encoding="utf-8") as f:
    request = json.load(f)
cache = {"version": 1, "owner": SELF_ID, "chats": [], "sources": {}, "messages": []}
if request.get("cache"):
    with open(os.path.join(HERE, "cache.json"), encoding="utf-8") as f:
        saved = json.load(f)
    if saved["owner"] == SELF_ID:
        cache = saved
sync(request, cache)
`;
