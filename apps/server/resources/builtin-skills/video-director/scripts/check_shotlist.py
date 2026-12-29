#!/usr/bin/env python3
"""镜头映射表检查。只读，不改任何文件；只用 Python 自带库。

  check_shotlist.py --rules                      打印必读规则和规则版本（开工、接着做、规则变了都先跑）
  check_shotlist.py 表.md --project 工程目录       写动画前跑：表填全了没、库查全了没、配色单不单调
  check_shotlist.py 表.md --project 工程目录 --final  交样片和预览前跑：再比对代码和表是否一致、是不是真搬了源码

有源码库时加 --library 素材库、--shotcraft 目录、--openmotion 目录，会一起核对「查过」的组件；没有就不写。

通过返回 0，不通过返回 1 并逐条说明怎么改。
"""
import argparse, hashlib, os, re, sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
# 用户手上有的源码库，由命令行传入；没有就是 None，不核对
LIB = SHOT = OPEN = None

COLS = ['镜头与时长', '角色', '要讲清什么', '画面来源标签', '现成源码', '工程文件', '底色／主色／版式', '要改什么', '衔接物']
VISUAL = ['底色', '主色', '辅色', '强调色', '字体', '材质与光影', '动画手感']
ASSET_TAGS = ('录屏', '静图', 'Flow', '原片')      # 这几类填素材，不比对代码
CODE_TAGS = ('网页动效', 'Three.js', 'Blender', 'Godot')
KEEP = 0.25        # 搬来的代码至少保留原件的比例。实测真搬的 32%–82%，自己写的都不到 17%
RULE_SECTIONS = '二四五六'


def rules():
    text = (SKILL / 'SKILL.md').read_text(encoding='utf-8')
    parts = re.split(r'(?m)^(?=## )', text)
    body = ''.join(p for p in parts if re.match(rf'## [{RULE_SECTIONS}]、', p))
    return body, hashlib.sha256(body.encode()).hexdigest()[:8]


def split_row(line):
    return [c.strip() for c in re.split(r'(?<!\\)\|', line.strip().strip('|'))]


def ticks(cell):
    return re.findall(r'`([^`]+)`', cell)


def resolve(name, roots):
    name = os.path.expanduser(name.strip())
    for base in [Path('/')] if name.startswith('/') else [r for r in roots if r]:
        for ext in ('', '.tsx', '.jsx', '.ts', '.js'):
            p = base / (name + ext)
            if p.exists():
                return p
    return None


_names = {}
def in_library(root, name):
    """写进「查过」的名字必须真在库里，防止随手编。"""
    if root not in _names:
        _names[root] = [str(Path(d, n).relative_to(root)).lower() for d, ds, fs in os.walk(root)
                        if 'node_modules' not in d for n in ds + fs]
    return any(name.strip().lower() in n for n in _names[root])


def grams(path, n=6):
    s = path.read_text(encoding='utf-8', errors='ignore')
    s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
    s = re.sub(r'(?m)(^|\s)//.*$', '', s)
    s = re.sub(r'import .*?;', '', s)
    t = re.findall(r'[A-Za-z_]\w*|\d+\.?\d*|[^\s\w]', s)
    return {tuple(t[i:i + n]) for i in range(len(t) - n)}


def check(sheet, project, final):
    bad, note = [], []
    text = sheet.read_text(encoding='utf-8')
    _, ver = rules()

    m = re.search(r'(?m)^[-*\s]*规则版本[：:]\s*`?(\w+)', text)
    if not m or m.group(1) != ver:
        bad.append(f'规则版本是「{m.group(1) if m else "没写"}」，现在是「{ver}」。先跑 --rules 把规则读完，对照改表，再更新这一行。')

    visual = {}
    for k in VISUAL:
        v = re.search(rf'(?m)^[-*\s]*{k}[：:][ \t]*(.*\S)', text)
        if not v or v.group(1).startswith('（'):
            bad.append(f'视觉系统缺「{k}」。')
        else:
            visual[k] = [x for x in re.split(r'[、,，]', re.sub(r'（[^）]*）|\([^)]*\)', '', v.group(1)).replace(' ', '')) if x]

    lines = text.split('\n')
    start = next((i for i, l in enumerate(lines) if l.startswith('|') and '现成源码' in l and '衔接物' in l), None)
    if start is None:
        return bad + ['找不到镜头表。照 references/镜头映射表模板.md 的表头写。'], note, 0
    head = split_row(lines[start])
    if head != COLS:
        return bad + [f'表头要和模板一致：{" | ".join(COLS)}'], note, 0
    rows = []
    for l in lines[start + 2:]:
        if not l.startswith('|'):
            break
        rows.append(split_row(l))
    if not rows:
        return bad + ['镜头表是空的。'], note, 0

    roots = [SHOT / 'demos' if SHOT else None, SHOT, LIB, OPEN, project, sheet.parent.parent, sheet.parent]
    looks, used = [], set()
    for r in rows:
        name = f'「{r[0]}」'
        if len(r) != len(COLS):
            bad.append(f'{name}有 {len(r)} 格，应该是 {len(COLS)} 格。')
            continue
        row = dict(zip(COLS, r))
        for k in COLS:
            if not row[k]:
                bad.append(f'{name}「{k}」空着。没有就写「无」和原因。')
        tag, src, dst = row['画面来源标签'], row['现成源码'], row['工程文件']
        asset = any(t in tag for t in ASSET_TAGS) and not any(t in tag for t in CODE_TAGS)
        if not asset and not any(t in tag for t in CODE_TAGS):
            bad.append(f'{name}标签「{tag}」不在 SKILL.md 第一节的标签表里。')
        targets = [(t, resolve(t, [project, sheet.parent.parent])) for t in ticks(dst)]
        used |= {p.resolve() for _, p in targets if p}

        if asset:
            if final:
                for t in ticks(src):
                    if not resolve(t, roots):
                        bad.append(f'{name}素材「{t}」不存在。')
            looks.append(None)
            continue

        if not targets:
            bad.append(f'{name}「工程文件」没写文件路径（用反引号包起来）。')
        fresh = src.startswith('新写')
        origins = []
        if fresh:
            # 原因：单独写一句，或写在查过的组件后面的括号里
            parts = [x.strip() for x in re.split(r'[；;]', re.sub(r'^新写[：:；;\s]*', '', src))]
            if not any(re.search(r'（[^）]+）|\([^)]+\)', x) if re.match(r'(素材库|Shotcraft|OpenMotion)[：:]', x) else x for x in parts):
                bad.append(f'{name}写了新写，但没写原因。格式：新写：原因')
            for label, root in (('素材库', LIB), ('Shotcraft', SHOT), ('OpenMotion', OPEN)):
                if root is None:
                    continue
                seg = re.search(rf'{label}[：:]([^；;]*)', src)
                picks = ticks(seg.group(1)) if seg else []
                if not picks:
                    bad.append(f'{name}写了新写，但没写在「{label}」查过哪个组件。格式：{label}：`组件名`（为什么不能用）')
                elif not re.search(r'（[^）]{4,}）|\([^)]{4,}\)', seg.group(1)):
                    bad.append(f'{name}「{label}」查过的组件没写为什么不能用。')
                for x in picks:
                    if not in_library(root, x):
                        bad.append(f'{name}「{label}」里找不到「{x}」，核对名字。')
        else:
            if not ticks(src):
                bad.append(f'{name}「现成源码」没写文件路径，也没写「新写」。')
            for x in ticks(src):
                p = resolve(x, roots)
                if p is None:
                    bad.append(f'{name}源码「{x}」不存在，写完整路径。')
                elif p.is_dir() and SHOT and SHOT in p.parents:
                    bad.append(f'{name}源码「{x}」只写到文件夹，要写到具体文件。')
                else:
                    origins.append(p)

        look = [x.strip() for x in re.split(r'[／/]', row['底色／主色／版式'])]
        if len(look) != 3 or not all(look):
            bad.append(f'{name}「底色／主色／版式」要写三项，用／隔开。')
            looks.append(None)
        else:
            if visual.get('底色') and look[0] not in visual['底色']:
                bad.append(f'{name}底色「{look[0]}」不在视觉系统的底色里，像从别的片子拼来的。')
            palette = sum((visual.get(k, []) for k in ('主色', '辅色', '强调色')), [])
            if palette and look[1] not in palette:
                bad.append(f'{name}主色「{look[1]}」不在视觉系统的色板里，像从别的片子拼来的。')
            looks.append((r[0], *look))

        if final:
            for t, p in targets:
                if p is None:
                    bad.append(f'{name}工程文件「{t}」不存在。')
                    continue
                if not p.is_file():
                    continue
                if any(o.resolve() == p.resolve() for o in origins):
                    continue
                top = '\n'.join(p.read_text(encoding='utf-8', errors='ignore').split('\n')[:8])
                if fresh:
                    if '新写' not in top:
                        bad.append(f'{name}{p.name} 开头要写「// 新写：…」，和表一致。')
                    continue
                codes = [o for o in origins if o.is_file() and o.suffix in ('.tsx', '.jsx', '.ts', '.js')]
                hit = [o for o in codes if o.stem in top or o.parent.name in top]
                if '源：' not in top or (codes and not hit):
                    bad.append(f'{name}{p.name} 开头的「// 源：…」和表里写的源码对不上。做法变了就先改表。')
                    continue
                best = max(((len(grams(o) & grams(p)) / max(1, len(grams(o))), o) for o in hit), default=None, key=lambda x: x[0])
                if best and best[0] < KEEP and '大改：' not in row['要改什么']:
                    bad.append(f'{name}{p.name} 只保留了 {best[1].name} 的 {best[0]:.0%}。照印象重写的要重新搬；确实需要大改的，在「要改什么」写「大改：原因」。')
                elif best:
                    note.append(f'{name}{p.name} 保留原件 {best[0]:.0%}')

    # 单调：只看连着的动画镜头，录屏等素材镜头会打断
    run = []
    for x in looks + [None]:
        if x and run and x[1:3] == run[-1][1:3]:
            run.append(x)
        else:
            if len(run) >= 4:
                bad.append(f'「{run[0][0]}」到「{run[-1][0]}」连着 {len(run)} 镜都是{run[0][1]}底、{run[0][2]}主色，太单调。在色板里换辅色或换底色。')
            run = [x] if x else []
    for a, b in zip(looks, looks[1:]):
        if a and b and a[3] == b[3]:
            bad.append(f'「{a[0]}」和「{b[0]}」版式都是「{a[3]}」，换一个。')
    anim = [x for x in looks if x]
    if len(anim) >= 5 and len({x[1:3] for x in anim}) < 2:
        bad.append('全片动画只有一种底色和主色，太单调。')

    if final:
        for d in {p.parent for p in used if p.is_file() and project in p.parents and p.parent != project}:
            for p in sorted(d.glob('*.[tj]sx')):
                if p.resolve() not in used and re.search(r'//\s*(源：|新写)', p.read_text(encoding='utf-8', errors='ignore')[:600]):
                    bad.append(f'{p.name} 是动画镜头，但表里没有。先补表，或删掉没用的文件。')
    return bad, note, len(rows)


def main():
    global LIB, SHOT, OPEN
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('sheet', nargs='?', type=Path)
    ap.add_argument('--project', type=Path)
    ap.add_argument('--final', action='store_true')
    ap.add_argument('--rules', action='store_true')
    for x in ('library', 'shotcraft', 'openmotion'):
        ap.add_argument('--' + x, type=Path)
    a = ap.parse_args()
    if a.rules:
        body, ver = rules()
        print(body + f'\n规则版本：{ver}\n读完上面全部内容，再把这一行抄进镜头映射表。')
        return 0
    if not a.sheet or not a.project:
        ap.error('要写镜头映射表路径和 --project 工程目录')
    if not a.sheet.is_file() or not a.project.is_dir():
        ap.error('镜头映射表或工程目录不存在')
    for label, p in (('--library', a.library), ('--shotcraft', a.shotcraft), ('--openmotion', a.openmotion)):
        if p and not p.is_dir():
            ap.error(f'{label} 目录不存在：{p}')
    LIB, SHOT, OPEN = (p and p.resolve() for p in (a.library, a.shotcraft, a.openmotion))
    bad, note, n = check(a.sheet.resolve(), a.project.resolve(), a.final)
    for x in note:
        print('  ' + x)
    if bad:
        print(f'不通过，{len(bad)} 处要改：')
        for i, x in enumerate(bad, 1):
            print(f'{i}. {x}')
        return 1
    print(f'通过：{n} 个镜头，' + ('表和工程代码一致。' if a.final else '可以开始写动画。'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
