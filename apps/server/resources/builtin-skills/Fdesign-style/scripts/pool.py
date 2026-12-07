#!/usr/bin/env python3
"""抽一手 impeccable 风格世界，存进 ~/.fdesign/styles/_pool/，按 SOURCE ID 去重。

用法：python3 pool.py <persuade|operate|read|experience> [--impeccable <脚本路径>]
需要联网，且要开着它的匿名上报（不能设 DO_NOT_TRACK）。
impeccable 命令默认用同目录 impeccable/ 里自带的启动器（第一次运行会自动下载并校验程序）。
"""
import argparse, datetime, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

POOL = Path.home() / ".fdesign/styles/_pool"
HERE = Path(__file__).resolve().parent
LAUNCHER = "impeccable.cmd" if os.name == "nt" else "impeccable"
DEFAULT_BINS = [os.environ.get("IMPECCABLE_BIN", ""), str(HERE / "impeccable" / LAUNCHER),
                str(Path.home() / ".fdesign/libraries/impeccable/cli" / LAUNCHER)]

def find_bin(arg):
    for c in [arg, *DEFAULT_BINS, shutil.which("impeccable")]:
        if c and Path(c).exists():
            return c
    sys.exit("找不到 impeccable 启动器：本脚本同目录的 impeccable/ 缺失。可用 --impeccable 指定路径，或设环境变量 IMPECCABLE_BIN")

def roll(bin_path, mode):
    with tempfile.TemporaryDirectory() as d:
        Path(d, "PRODUCT.md").write_text("# Product\n\n## Users\n\nPeople.\n")
        env = {k: v for k, v in os.environ.items() if k != "DO_NOT_TRACK"}
        # 内置安装时可能丢了可执行位，用 sh 调启动器
        cmd = [bin_path] if os.name == "nt" or os.access(bin_path, os.X_OK) else ["sh", bin_path]
        r = subprocess.run([*cmd, "concept-seed", "--scope", "direction", "--mode", mode],
                           cwd=d, env=env, capture_output=True, text=True, timeout=180)
        if r.returncode != 0:
            sys.exit("抽取失败：\n" + r.stderr[-2000:])
        return r.stdout

def parse(text):
    block = text.split("CHALLENGERS:", 1)[-1]
    items = re.split(r"\n  \d+\. ", "\n" + block)[1:]
    out = []
    for it in items:
        lines = it.rstrip().split("\n")
        title = lines[0].strip()
        body = "\n".join(l[5:] if l.startswith("     ") else l for l in lines[1:])
        m = re.search(r"SOURCE ID: (\S+)", body)
        if not m:
            continue
        sid = m.group(1)
        # 截到下一节为止（最后一个世界后面会跟着其他段落）
        qb = re.search(r"QUALITY BAR:[^\n]*", body)
        body = body[: qb.end()] if qb else body
        out.append({"id": sid, "title": title, "body": body.strip()})
    return out

def fetch(url, dest):
    r = subprocess.run(["curl", "-fsSL", "--max-time", "60", "-A", "fdesign-pool", "-o", str(dest), url],
                       capture_output=True, text=True)
    if r.returncode != 0:
        Path(dest).unlink(missing_ok=True)
        raise RuntimeError(r.stderr.strip() or f"curl 退出码 {r.returncode}")

def get_images(sid):
    d = POOL / sid
    base = f"https://impeccable.style/worlds/cards/{sid}"
    for name, url in [("board.webp", base + ".webp"), ("hero.webp", base + "-hero.webp")]:
        if (d / name).exists() and (d / name).stat().st_size > 0:
            continue
        try:
            fetch(url, d / name)
        except Exception as e:
            print(f"  图片下载失败 {sid}/{name}: {e}", file=sys.stderr)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["persuade", "operate", "read", "experience"])
    ap.add_argument("--impeccable", default="")
    a = ap.parse_args()
    POOL.mkdir(parents=True, exist_ok=True)
    idx_path = POOL / "index.json"
    idx = json.loads(idx_path.read_text()) if idx_path.exists() else {}
    worlds = parse(roll(find_bin(a.impeccable), a.mode))
    today = datetime.date.today().isoformat()
    new, seen = [], []
    for w in worlds:
        sid = w["id"]
        if sid in idx:
            if a.mode not in idx[sid]["modes"]:
                idx[sid]["modes"].append(a.mode)
            seen.append(sid)
            continue
        d = POOL / sid
        d.mkdir(exist_ok=True)
        (d / "world.md").write_text(
            f"# {sid}\n\n来源：impeccable 风格世界，SOURCE ID `{sid}`，{today} 抽到（{a.mode}）。仅本地参考，不外传；入库要按 Fdesign-style 改画。\n\n"
            f"## 一句话\n\n{w['title']}\n\n## 原文\n\n```\n{w['body']}\n```\n\n![规范板](board.webp)\n\n![首屏](hero.webp)\n")
        idx[sid] = {"title": w["title"], "modes": [a.mode], "added": today, "adopted": None}
        new.append(sid)
    for sid in idx:  # 补齐以前没下成的图
        get_images(sid)
    idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=2))
    write_readme(idx)
    print(f"本手 {len(worlds)} 个：新存 {len(new)}，已有 {len(seen)}。池里共 {len(idx)} 个。")
    for sid in new: print("  + " + sid)
    for sid in seen: print("  = " + sid)

def write_readme(idx):
    rows = ["# 抽样池", "",
            "impeccable 风格世界的原样缓存，按 SOURCE ID 去重。只供挑选参考；用户选中的按 `Fdesign-style` 改画成规范板后进风格库，并在 `adopted` 填风格名。", "",
            "| 编号 | 页面类型 | 抽到日期 | 已入库为 | 一句话 |", "| --- | --- | --- | --- | --- |"]
    for sid, v in sorted(idx.items(), key=lambda kv: kv[1]["added"], reverse=True):
        t = v["title"].replace("|", "/")
        t = t[:90] + ("…" if len(t) > 90 else "")
        rows.append(f"| [{sid}]({sid}/world.md) | {' '.join(v['modes'])} | {v['added']} | {v['adopted'] or ''} | {t} |")
    (POOL / "README.md").write_text("\n".join(rows) + "\n")

if __name__ == "__main__":
    main()
