"""VibeBoss: 查 PR 说明有没有按模板写全五节。

check    没写全就失败（VibeBoss PR 说明检查）
comment  没写全就在 PR 下留言，补全后改成已写全（VibeBoss PR 说明留言）

标题清单和 .github/pull_request_template.md 保持一致。需要环境变量 GH_TOKEN、REPO、PR。
"""

import json
import os
import re
import subprocess
import sys

SECTIONS = {
    "问题": "谁在什么情况下遇到了什么，为什么要改",
    "改动": "改完后有什么不同，再简单说怎么做到的",
    "影响范围": "影响哪些页面或功能，哪些相关的地方没动",
    "验证": "怎么操作的、看到什么结果、哪些没测",
    "合并上游注意": "改了哪些上游原有的文件，以后合并上游要保留什么，没有就写“无”",
}
MARKER = "<!-- vibeboss-pr-description -->"


def gh(*args, data=None):
    result = subprocess.run(
        ["gh", "api", *args, *(["--input", "-"] if data else [])],
        input=json.dumps(data) if data else None,
        stdout=subprocess.PIPE,
        text=True,
        check=True,
    )
    return result.stdout


def find_problems(title, body):
    """返回 [(节名, 问题)]。发版和合并上游的 PR 有自己的格式，不查。"""
    if re.match(r"chore\((release|upstream)\):", title):
        return []
    body = re.sub(r"<!--.*?(-->|\Z)", "", body or "", flags=re.S)
    found, current, fenced = {}, None, False
    for line in body.splitlines():
        if re.match(r"\s*(```|~~~)", line):
            fenced = not fenced
        heading = None if fenced else re.match(r"##\s+(.+?)[\s#]*$", line)
        if heading:
            current = heading[1]
            found.setdefault(current, "")
        elif current and "Generated with" not in line:
            found[current] += line + "\n"

    problems = []
    for name in SECTIONS:
        text = re.sub(r"[\W_]+", "", found.get(name, ""))
        if name not in found:
            problems.append((name, "缺少这一节"))
        elif not text:
            problems.append((name, "是空的"))
        elif name != "合并上游注意" and text.lower() in ("无", "na", "none", "todo"):
            problems.append((name, "要写具体内容"))
    return problems


def check(problems):
    if not problems:
        print("PR 说明没有问题。")
        return
    for name, problem in problems:
        print(f"::error::「## {name}」{problem}")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
        out.write("## PR 说明没写全\n\n")
        out.write("".join(f"- 「## {name}」{problem}\n" for name, problem in problems))
        out.write("\n直接在 PR 页面编辑说明，保存后会自动重新检查，不用再推送。\n\n")
        out.write("Edit the PR description to fill in the sections above. The check reruns when you save.\n")
    sys.exit(1)


def comment(repo, pr, problems):
    if pr["state"] != "open":
        return
    comments = gh(
        f"repos/{repo}/issues/{pr['number']}/comments",
        "--paginate",
        "--jq",
        f'.[] | select(.body | startswith("{MARKER}")) | {{id, body}}',
    )
    old = json.loads(comments.splitlines()[0]) if comments.strip() else None
    if problems:
        rows = "".join(f"- **{name}**：{problem}。写{SECTIONS[name]}。\n" for name, problem in problems)
        text = (
            f"{MARKER}\n@{pr['user']['login']} PR 说明还没写全，补齐后才能合并：\n\n{rows}\n"
            f"标题要写成 `## 问题` 这样。直接编辑 PR 说明，保存后会自动重新检查，不用再推送。"
            f"例子见[模板](https://github.com/{repo}/blob/main/.github/pull_request_template.md?plain=1)。\n\n"
            "Please fill in the sections above in the PR description. English is fine; keep the headings as they are."
        )
    elif old:
        text = f"{MARKER}\n✅ PR 说明已写全。"
    else:
        return
    if not old:
        gh(f"repos/{repo}/issues/{pr['number']}/comments", data={"body": text})
        print("已留言。")
    elif old["body"] != text:
        gh("-X", "PATCH", f"repos/{repo}/issues/comments/{old['id']}", data={"body": text})
        print("已更新留言。")


if __name__ == "__main__":
    repo = os.environ["REPO"]
    # 读最新的标题和正文，这样点「重新运行」也能查到刚改的内容。
    pr = json.loads(gh(f"repos/{repo}/pulls/{int(os.environ['PR'])}"))
    problems = find_problems(pr["title"], pr["body"])
    if sys.argv[1] == "comment":
        comment(repo, pr, problems)
    else:
        check(problems)
