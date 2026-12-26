"""VibeBoss: 外部 PR 的敏感路径提醒。只读取文件清单，不读取或执行 PR 中的代码。"""

import json
import os
import re
import subprocess

MARKER = "<!-- vibeboss-sensitive-files -->"
FILE_LIMIT = 3000
SHOW_PER_GROUP = 20

# 从仓库根目录匹配。依赖、检查和规则优先，避免把隧道的 package.json 等列两次。
RULES = {
    "依赖": (
        r"(.*/)?(package\.json|pnpm-workspace\.yaml|\.pnpmfile\.cjs|Cargo\.toml)\Z",
        r"(.*/)?[\w.-]+(-lock\.(yaml|json)|\.lockb?)\Z",
        r"(.*/)?deps/.*\.tgz\Z",
        r"patches/",
    ),
    "检查和规则": (
        r"(\.github|\.vite-hooks)/",
        r"(.*/)?(AGENTS|CLAUDE|SECURITY)\.md\Z",
        r"(.*/)?\.(agents|claude)/skills(/|\Z)",
        r"(skills|apps/server/resources/builtin-skills)/",
        r"(vite\.config\.ts|\.gitignore|\.task-cache\.json)\Z",
        r"((apps|packages|infra)/[^/]+/|evals/|scripts/)?tsconfig(\.[\w-]+)?\.json\Z",
        r"oxlint-plugin-t3code/",
        r"scripts/(check-changed|lint-staged|vibeboss-rebrand|vibeboss/)",
        # 根配置会直接加载这些模块，营销站的 typecheck 也在 PR 代码检查中。
        r"(infra/task-cache/src/remoteCache|scripts/lib/(cached-tests|cli-test-files))\.ts\Z",
        r"apps/marketing/(vite\.config\.ts|astro\.config\.mjs|src/i18n/locales\.ts)\Z",
    ),
    "登录和账号": (
        r"apps/desktop/src/(vibeboss/(VibeBossAccount|DailyActivity)|app/DesktopClerk|backend/DesktopLocalEnvironmentAuth)",
        r"apps/desktop/src/(electron/ElectronSafeStorage|linuxSecretStorage)",
        r"apps/server/src/(auth/|secrets/|persistence/Auth|peer/PeerClientPairing|vibeboss/TerminalAuth)",
        r"apps/server/src/(cli/(auth|pair)|mcp/McpClientOAuth)",
        r"apps/server/src/(settings|mcpServer)Secrets",
        r"apps/web/src/(environments/primary/|hostedPairing|cloud/(connectCliAuth|managedAuth))",
        r"apps/web/src/components/(auth/|settings/(VibeBossAccount|pairingUrls))",
        r"packages/(secret-provider-[^/]+/src/|client-runtime/src/(authorization/|connection/credentialStore))",
        r"packages/client-runtime/src/state/(auth|environmentHttpAuth|peerPairingCode)",
        r"packages/contracts/src/(auth|secret|settingsSecret|clientRpcPermissions)",
        r"packages/shared/src/(authScope|connectAuth|desktopBootstrapToken|oauth)",
    ),
    "自动更新和打包": (
        r"apps/(desktop|server|web)/vite(\.config\.ts\Z|/)",
        r"apps/desktop/(scripts/|src/(updates/|electron/ElectronUpdater|ipc/methods/updates))",
        r"apps/server/scripts/cli",
        r"apps/server/src/(desktopUpdate/|vibeboss/serviceSelfUpdate|cloud/(selfUpdate|npmRelease|updateHandoff))",
        r"scripts/(build-|install\.|sign-|npm-launcher/|[^/]*release|merge-update-)",
        r"scripts/([^/]+-after-pack|linux-glibc|prepare-server-compile-cache|apply-web-brand-assets)",
        r"scripts/lib/(brand-|build-|cli-|desktop-|[^/]*update-|windows-|linux-|[^/]*compile-cache)",
        r"scripts/lib/(public-config|resolve-catalog|tagged-source-version|third-party-licenses)",
    ),
    "远程线路": (
        r"infra/(vibeboss-tunnels|relay)/",
        r"apps/desktop/src/(vibeboss/(FreeTunnel|MobileAccess)|backend/DesktopServerExposure)",
        r"apps/desktop/src/ipc/methods/(serverExposure|vibebossMobileAccess)",
        r"apps/server/src/(server|requestUrl|http|ws)\.ts\Z",
        r"apps/server/src/(relay/|cloud/|vibeboss/(MobileIngress|TunnelProof|ConnectNetworkAccess|PeerHttpClient))",
        r"apps/web/src/components/settings/VibeBossMobile(Access|Pairing)",
        r"packages/client-runtime/src/relay/",
        r"packages/contracts/src/(relay|remoteAccess|environmentConnectHttp|peerLink|vibeboss(MobileAccess|Tunnel))",
        r"packages/shared/src/(relay|remote\.|hostClassification|vibeboss/(CloudflaredRuntime|TunnelProof))",
    ),
    "模型调用": (
        r"apps/desktop/src/(vibeboss/(NetworkEgress|DesktopProxyAuth)|app/CodexAuth|ipc/methods/providerAuth)",
        r"apps/server/src/(provider/|orchestration-v2/Adapters/|textGeneration/|cli/managedChatGptToken)",
        r"apps/server/src/vibeboss/([^/]*Egress|CodexRoute|AgentCliGuard|PacForwarder|SystemPac|UndiciFetch)",
        r"apps/server/src/(speech/CloudSpeech|usage/cliproxyApi|vibeboss/(GoogleTextGenerator|ImageGenerat))",
        r"apps/web/src/(providerAuth|textGenerators|vibeboss(GoogleTextGenerator|ImageGenerators))",
        r"apps/web/src/components/settings/(ProviderAuth|VibeBossClaudeEgress|(Text|Image)GeneratorsSettings)",
        r"packages/(provider-[^/]+|effect-acp|effect-codex-app-server)/src/",
        r"packages/contracts/src/(provider|vibebossClaudeEgress|settings\.ts\Z)",
        r"packages/shared/src/(codexAuth|providerAuth|imageGenerators|vendorCliInstall)",
        r"packages/shared/src/vibeboss/(Egress|ProxyAddress|AgentDownload)",
    ),
}


def classify(files):
    groups = {name: set() for name in RULES}
    paths = {file["filename"] for file in files}
    paths.update(file["previous_filename"] for file in files if file.get("previous_filename"))
    for path in paths:
        for name, patterns in RULES.items():
            if not any(re.match(pattern, path, re.S) for pattern in patterns):
                continue
            if name not in ("依赖", "检查和规则") and re.search(
                r"/(tests?|testkit|__tests__|fixtures)/|\.(test|spec|testkit)\.[^/]+\Z|TestHarness\.ts\Z", path
            ):
                break
            groups[name].add(path)
            break
    return {name: sorted(paths) for name, paths in groups.items() if paths}


def display_path(path):
    text = "".join(c if c.isprintable() and c not in "`@" else f"\\u{ord(c):04x}" for c in path)
    # 六类各 20 条，即使文件名全部是长 Unicode 字符串，也给评论正文留足空间。
    return text if len(text) <= 128 else text[:64] + "…" + text[-64:]


def render(files):
    groups = classify(files)
    if not groups and len(files) < FILE_LIMIT:
        return None

    lines = [MARKER, "## 敏感改动提醒", ""]
    if len(files) >= FILE_LIMIT:
        lines.extend(["**文件太多，没列全。** GitHub 最多返回 3,000 个文件，请核对完整改动。", ""])
    if groups:
        lines.extend(["以下文件涉及敏感功能或规则，命中路径不代表发现了安全问题。", ""])
    else:
        lines.extend(["已返回的文件中没有命中敏感路径，其余文件尚未检查。", ""])
    for name, paths in groups.items():
        lines.append(f"### {name}（{len(paths)}）")
        lines.extend(f"- `{display_path(path)}`" for path in paths[:SHOW_PER_GROUP])
        if len(paths) > SHOW_PER_GROUP:
            lines.append(f"- 另有 {len(paths) - SHOW_PER_GROUP} 条路径未展示")
        lines.append("")
    lines.extend([
        "请维护者合并前先查看这些文件的改动，并另发一条评论 `@codex security review` 触发安全评审。",
        "",
        "Please review the changes and request a security review before merging.",
    ])
    return "\n".join(lines)


def gh(*args, data=None):
    result = subprocess.run(
        ["gh", "api", *args, *(["--input", "-"] if data else [])],
        input=json.dumps(data) if data else None,
        stdout=subprocess.PIPE,
        text=True,
        check=True,
    )
    return result.stdout


def rows(endpoint, query):
    output = gh(f"{endpoint}?per_page=100", "--paginate", "--jq", query)
    return [json.loads(line) for line in output.split("\n") if line]


def comment(repo, number):
    pull = f"repos/{repo}/pulls/{number}"
    pr = json.loads(gh(pull))
    if pr["state"] != "open" or pr["user"]["login"].lower() == repo.split("/")[0].lower():
        return

    files = rows(f"{pull}/files", ".[] | {filename, previous_filename}")
    text = render(files)
    endpoint = f"repos/{repo}/issues/{number}/comments"
    comments = rows(
        endpoint,
        f'.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("{MARKER}"))) | {{id, body}}',
    )
    if not comments:
        if text:
            gh(endpoint, data={"body": text})
            print("已留言。")
        return

    old = comments[0]
    if not text:
        text = f"{MARKER}\n目前没有涉及敏感路径的改动。\n\nNo sensitive paths are currently affected."
    if old["body"] != text:
        gh("-X", "PATCH", f"repos/{repo}/issues/comments/{old['id']}", data={"body": text})
        print("已更新留言。")


if __name__ == "__main__":
    comment(os.environ["REPO"], int(os.environ["PR"]))
