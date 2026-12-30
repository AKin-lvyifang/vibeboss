#!/usr/bin/env python3
"""只读检查 Markdown 引用、旧称和改稿范围。"""
import argparse
import difflib
import html
import re
import sys
from itertools import zip_longest
from pathlib import Path
from textwrap import dedent
from typing import NamedTuple
from urllib.parse import unquote

NUMBER = r"\d+(?:\.\d+)*"
HEADING = re.compile(r"^ {0,3}(#{1,6})\s+(.+)")
LABEL = re.compile(rf"第\s*(\d+)\s*章|({NUMBER})(?=\s|[、．]|\.(?!\d)|$)")
CITE = r"(?:内|外)?\d+"
UNIT = "(?:[%％万亿元个秒天倍人次]|分钟|小时)"  # 后面跟单位的是业务数字，不是并列引用的章节
REF = re.compile(rf"第\s*\d+\s*章|(?<![常少罕可看意遇预听再偏])见\s*{NUMBER}"
                 rf"(?:\s*[、至到～~和与及或，,-]\s*\d+(?:\.\d+)+(?!\.?\d|\s*{UNIT}))*(?![\d%％年月日]|\.\d)")
IMAGE = re.compile(r'!\[[^\]]*\]\((<[^>]+>|(?:[^()\n]|\([^()]*\))*)\)')
SEPARATOR = re.compile(r"\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*")


def parse(lines):
    """保留行号和原文。代码示例不参与引用解析，仍计入正文和旧称搜索。"""
    titles, prose, fence = {}, [], ""
    for i, line in enumerate(lines):
        mark = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if fence or mark:
            if not fence:
                fence = mark[1]
            elif mark and mark[1].startswith(fence) and not line[mark.end():].strip():
                fence = ""
            prose.append("")
            continue
        heading = HEADING.match(line)
        if heading:
            title = heading[2].strip().strip("*")
            match = LABEL.match(title)
            titles[i] = (len(heading[1]), (match[1] or match[2]) if match else "", title)
        prose.append(re.sub(r"`[^`]*`", "", line))
    return titles, prose


def sources(prose, titles):
    """识别编号表和出处小节中的列表。"""
    in_list = table = False
    for i, line in enumerate(prose):
        if i in titles:
            in_list = bool(re.search(r"(?:出处|参考资料|参考文献|资料来源|^来源|引用|参考链接|注释)(?:清单)?[:：]?$", titles[i][2]))
            table = False
        header = re.match(r"\s*\|\s*(?:编号|出处编号|序号)\s*\|([^|]+)\|", line.replace("**", ""))
        if header or not line.lstrip().startswith("|"):
            table = header and header[1].strip() in {"资料", "资料名称", "出处", "文献", "参考链接", "来源"}
        if in_list or table:
            entry = re.match(rf"\s*(?:\||[-*+] |\d+[.、] )?\s*\**〔?({CITE})(?:〕|\**\s*\||[.、]\s+)", line)
            if entry:
                yield i, entry[1]


def refs(path, lines, banned):
    titles, prose = parse(lines)
    issues, numbers = [], {}
    for i, (level, num, _) in titles.items():
        if num and num in numbers:
            issues.append((i, f"标题编号 {num} 重复，首次在第 {numbers[num]+1} 行"))
        numbers[num] = i
        j = i + 1
        while j < len(lines) and lines[j].strip() in ("", "---", "***", "___"):
            j += 1
        if j == len(lines) or (j in titles and titles[j][0] <= level):
            issues.append((i, "空标题，没有内容或下级标题"))

    entries = dict(sources(prose, titles))
    used = set()
    for i, line in enumerate(prose):
        if i not in entries:
            for tag in re.findall(rf"〔({CITE})〕", line):
                used.add(tag)
                if tag not in entries.values():
                    issues.append((i, f"出处 〔{tag}〕 未列入清单"))
        text = re.sub(r"!?\[[^]]*\]\([^)]+\)", "《链接》", line).replace("**", "")
        for ref in REF.finditer(text):
            prefix = ref.string[:ref.start()].rstrip()
            external = re.search(r"(?:》|其他文档|外部文档|PRD|\.md)(?:的|中|中的)?$", prefix, re.I)
            if external and not re.search(r"本\s*PRD(?:的|中|中的)?$", prefix, re.I):
                continue
            for num in re.findall(NUMBER, ref.group()):
                if num not in numbers:
                    issues.append((i, f"找不到引用的章节 {num}"))
        for target in IMAGE.findall(line):
            url = re.split(r"""\s+["']""", target.strip())[0].strip("<>")
            if not re.match(r"^(?:[\w+.-]+:|//|#)", url):
                name = unquote(re.split("[?#]", url)[0])
                if not (path.parent / name).is_file():
                    issues.append((i, f"找不到本地图片 {name}"))
        for word in banned:
            count = re.sub(r"\s", "", lines[i]).count(word)
            if count:
                issues.append((i, f"仍有旧称「{word}」共 {count} 处"))
    for i, tag in entries.items():
        if tag not in used:
            issues.append((i, f"出处 〔{tag}〕 正文未引用"))
    for i, message in sorted(issues):
        print(f"第 {i+1} 行 {message}")
    return bool(issues)


def normalize(line, tokens):
    line = re.sub(r"\\([^\w\s])", r"\1", html.unescape(line))
    line = IMAGE.sub(lambda m: "<图片>" if tokens else m[0].split("](", 1)[0] + "](图片)", line)
    line = re.sub(r"<image\b[^>]*>", "<图片>", line)
    line = re.sub(r"\]\(([^)]+)\)", lambda m: unquote(m[0]), line)
    if line.lstrip().startswith("|"):
        line = re.sub(r"\s*\|\s*", "|", line)
    def compact(item):
        indent = re.match(r"^\s*(?=(?:[-+*]|\d+\.)\s)", item)
        return (indent[0] if indent else "") + " ".join(item.split())
    return "<br>".join(map(compact, line.split("<br>")))


BOARD = "<画板>"


def export_lines(lines, collapse=True):
    """保留行号。只折叠已转成画板的图，普通代码块保持原样。"""
    out, fence, diagram, quote = [], "", False, False
    for line in lines:
        tag = line.strip()
        if fence:
            out.append("" if diagram else line)
            if tag.startswith(fence) and not tag.strip(fence[0]):
                fence = ""
            continue
        mark = re.match(r"^(`{3,}|~{3,})(.*)", tag)
        if mark:
            fence = mark[1]
            diagram = collapse and mark[2].strip().lower() == "mermaid"
            out.append(BOARD if diagram else line)
            continue
        line = re.sub(r"</?(?:view|text)\b[^>]*>", "", line)
        if line.strip() in ("<quote-container>", "</quote-container>"):
            quote = line.strip() == "<quote-container>"
            line = ""
        if quote and line.strip():
            line = "> " + line.strip()
        elif tag.startswith(">"):
            line = re.sub(r"^\s*>\s*", "> ", line) if tag != ">" else ""
        if HEADING.match(line):
            line = re.sub(r'\s+\{(?:[\w-]+="[^"]*"\s*)+\}\s*$', "", line)
        line = re.sub(r"((?:^|<br\s*/?>|\|)\s*(?:>\s*)?)\d+\.\s+", r"\g<1>1. ", line)
        line = re.sub(r"\*\*[^*]+(?:\*{4}[^*]+)+\*\*", lambda m: m[0].replace("****", ""), line)
        out.append(BOARD if re.fullmatch(r"<whiteboard\b[^>]*/>", line.strip()) else line)
    if fence and diagram:
        raise ValueError("Mermaid 代码块未闭合")
    return out


def readback(lines):
    """将飞书导出的简单表格还原为逐行文本，保留原始行号。"""
    start, row, cell = None, [], None
    for i, line in enumerate(lines):
        tag = line.strip()
        if re.fullmatch(r"</?lark-table\b[^>]*>", tag) or SEPARATOR.fullmatch(tag):
            continue
        if tag == "<lark-tr>":
            start, row = i, []
        elif start is not None and re.fullmatch(r"<lark-td\b[^>]*>", tag):
            cell = []
        elif tag == "</lark-td>" and cell is not None:
            row.append(dedent("\n".join(cell)).replace("\n", "<br>"))
            cell = None
        elif tag == "</lark-tr>" and start is not None and cell is None:
            yield start, "|" + "|".join(row) + "|"
            start = None
        elif tag and cell is not None:
            cell.append(line.expandtabs().rstrip())
        elif tag:
            yield i, line
    if start is not None:
        raise ValueError("飞书表格不完整")


class Section(NamedTuple):
    key: str
    inside: bool
    rows: list


def sections(lines, only, tokens, original=False):
    titles, _ = parse(lines)
    for key in only:
        hits = [str(i+1) for i, (_, num, title) in titles.items() if (num or title) == key]
        if original and not hits:
            raise ValueError("原稿没有指定章节 " + key)
        if len(hits) > 1:
            raise ValueError(f"{'原稿' if original else '新稿'}「{key}」有 {len(hits)} 处，在第 {'、'.join(hits)} 行")
    stack, parts = [], []
    for i, line in (enumerate(lines) if only else readback(lines)):
        if i in titles:
            level, num, title = titles[i]
            while stack and stack[-1][0] >= level:
                stack.pop()
            inside = (num or title) in only or any(num.startswith(x + ".") for x in only)
            inside |= any(named or (not num and allowed) for _, allowed, named in stack)
            stack.append((level, inside, not num and title in only))
            parts.append(Section(num or title, inside, []))
        elif not parts:
            parts.append(Section("", False, []))
        parts[-1].rows.append((i, line if only else normalize(line, tokens)))
    return parts


def describe(part, side, only):
    diagrams = []
    for k, (i, text) in enumerate(part.rows):
        if not only and text == BOARD:
            diagrams.append(str(i+1))
            continue
        header = k + 1 < len(part.rows) and SEPARATOR.fullmatch(part.rows[k+1][1])
        kind = "标题" if part.key and k == 0 else "表头" if header else "正文"
        shown = text if only else re.sub(r'(<file\b[^>]*?)\s+token="[^"]*"', r"\1", text)
        yield text, f"{side}第 {i+1} 行 {kind} {shown}"
    if diagrams:
        yield f"{BOARD}{len(diagrams)}", f"{side}第 {'、'.join(diagrams)} 行，共 {len(diagrams)} 张图"


def diff(before, after, only):
    boards = []
    if not only:
        after = export_lines(after, collapse=False)
        boards = [str(i) for i, line in enumerate(after, 1) if line == BOARD]
        has_source = any(re.match(r"^\s*(?:`{3,}|~{3,})\s*mermaid", s, re.I) for s in after)
        before = export_lines(before, collapse=bool(boards) or not has_source)
        first = next((i for i, s in enumerate(before) if s.strip()), None)
        if first is not None and re.match(r"^#\s+", before[first]) and not any(re.match(r"^#\s+", s) for s in after):
            before[first] = ""
    tokens = any("<image " in line for line in after)
    left = sections(before, only, tokens, original=True)
    right = sections(after, only, tokens)
    failed = changed = False
    matcher = difflib.SequenceMatcher(None, [p.key for p in left], [p.key for p in right], autojunk=False)
    empty = Section("", True, [])
    for _, a, b, c, d in matcher.get_opcodes():
        for old, new in zip_longest(left[a:b], right[c:d], fillvalue=empty):
            lhs = list(describe(old, "改前", only))
            rhs = list(describe(new, "改后", only))
            edits = difflib.SequenceMatcher(None, [x[0] for x in lhs], [x[0] for x in rhs], autojunk=False)
            blocks = [part for part in edits.get_opcodes() if part[0] != "equal"]
            if not blocks:
                continue
            changed = True
            outside = not (old.inside and new.inside)
            failed |= outside
            scope = ("范围外" if outside else "范围内") if only else ""
            kind = "新增" if old is empty else "删除" if new is empty else "内容变化"
            if old.key and new.key and lhs[0][0] != rhs[0][0]:
                kind = "标题改名或层级变化"
            print(f"{scope} {new.key or old.key or '文首'} {kind}".lstrip())
            for _, x, y, u, v in blocks:
                for _, message in lhs[x:y] + rhs[u:v]:
                    print("  " + message)
    if boards:
        print("读回稿第 " + "、".join(boards) + " 行包含画板，图内文字须另外核对")
    elif not changed:
        print("未发现文字差异")
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    check = commands.add_parser("refs", help="检查引用、图片和旧称")
    check.add_argument("draft", type=Path)
    check.add_argument("--ban", nargs="+", action="extend", default=[])
    compare = commands.add_parser("diff", help="比对两份稿件，可按编号或无编号标题限定范围")
    compare.add_argument("draft", type=Path)
    compare.add_argument("after", type=Path)
    compare.add_argument("--only", nargs="+", action="extend", default=[])
    args = parser.parse_args()
    try:
        lines = args.draft.read_text(encoding="utf-8-sig").splitlines()
        if args.action == "refs":
            terms = {re.sub(r"\s", "", w) for w in args.ban}
            if "" in terms:
                parser.error("旧称不能为空")
            failed = refs(args.draft, lines, terms)
            if not failed:
                print("未发现引用、标题、图片或指定旧称问题")
        else:
            failed = diff(lines, args.after.read_text(encoding="utf-8-sig").splitlines(), args.only)
        return int(failed)
    except (OSError, ValueError) as exc:
        print(f"无法检查文稿，{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
