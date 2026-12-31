import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export type Kind = "skill" | "plugin";
export const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/u;
export const itemPattern = /^[a-z0-9][a-z0-9-]{0,38}\.[a-z0-9][a-z0-9-]{0,99}$/u;
export const reservedName = /vibe[\s_-]*boss|官方|认证|\bofficial\b|\bverified\b/iu;
export const maxBytes = 50_000_000;
export const pluginFiles = ["plugin.json", "panel.html", "tools.js", "SKILL.md"] as const;
export const pluginFileLimits = {
  "plugin.json": 65_536,
  "tools.js": 5 * 1024 * 1024,
  "panel.html": maxBytes,
  "SKILL.md": 65_536,
} as const;

export function safeName(name: string) {
  return (
    name.length <= 280 &&
    !/[\\:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name) &&
    name
      .split("/")
      .every(
        (p) =>
          p.length > 0 && p !== ".." && p !== "." && (!p.startsWith(".") || p === ".gitignore"),
      )
  );
}
export function compareVersion(a: string, b: string) {
  const x = a.split("."),
    y = b.split(".");
  for (let i = 0; i < 3; i++) {
    const delta = Number(x[i]) - Number(y[i]);
    if (delta) return delta;
  }
  return 0;
}
export type Issue = { code: string; path: string; hint: string; line?: number };
export const issue = (code: string, path: string, hint: string, line?: number): Issue => ({
  code,
  path,
  hint,
  ...(line ? { line } : {}),
});

// Check individual translations before strict decoding can obscure the other missing fields.
const readListing = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
export function bilingualIssue(
  kind: Kind,
  files: ReadonlyMap<string, Uint8Array>,
): Issue | undefined {
  const decoder = new TextDecoder();
  const read = (path: string) => decoder.decode(files.get(path)).trim();
  const missingFiles = ["market/about.md", "market/about.en.md"].filter((path) => !read(path));
  const listing = kind === "skill" ? "market/listing.json" : "plugin.json";
  const raw = read(listing);
  const data = Option.getOrUndefined(readListing(kind === "skill" && !raw ? "{}" : raw));
  if (!data)
    return issue(
      "format",
      listing,
      "请检查 " +
        listing +
        " 的 JSON 格式。" +
        (missingFiles.length ? "请补齐 " + missingFiles.join("、") + "。" : ""),
    );
  const fields: string[] = [];
  const checkPair = (key: string, pair: unknown) => {
    for (const lang of ["zh", "en"]) {
      const value = Predicate.isObject(pair) ? pair[lang] : undefined;
      if (typeof value !== "string" || !value.trim()) fields.push(key + "." + lang);
    }
  };
  checkPair("name", data.name);
  checkPair("summary", data.summary);
  if (kind === "plugin") {
    checkPair("example", data.example);
    for (const [group, key] of [
      ["tools", "description"],
      ["permissions", "reason"],
    ] as const) {
      const entries = data[group];
      if (!Array.isArray(entries)) continue;
      for (const [i, entry] of entries.entries()) {
        if (Predicate.isObject(entry)) checkPair(`${group}[${i}].${key}`, entry[key]);
      }
    }
  }
  const path = fields.length ? listing : missingFiles[0];
  if (!path) return undefined;
  const missing = [];
  if (fields.length) missing.push(listing + " 中的 " + fields.join("、"));
  if (missingFiles.length) missing.push(missingFiles.join("、"));
  return issue("missing", path, "请补齐 " + missing.join("，以及 ") + "。");
}

const rules = [
  [
    "opaque",
    /(?:[A-Za-z0-9+/]{600,}|(?:\\x[a-f\d]{2}){30,}|BEGIN PGP MESSAGE)/iu,
    "请提供未加密、可阅读的源码。",
  ],
  [
    "execute",
    /\b(?:eval|Function|Invoke-Expression)\s*\(|(?:curl|wget)\b[^|\n]*\|\s*(?:ba)?sh\b|(?:^|\s)import\s*\(\s*["']https?:/u,
    "请移除动态执行或下载后执行代码的写法。",
  ],
  [
    "account",
    /(?:^|[\\/\s"'])(?:\.ssh|\.aws|\.gnupg|\.kube|\.config[\\/]gh|\.codex[\\/]auth\.json|\.claude[\\/]\.credentials\.json|\.azure|\.npmrc|Login Data|Local State|Keychains?)(?:[\\/\s"'`]|$)|find-generic-password|keyring\.get_password/iu,
    "请勿读取登录文件、钥匙串或密钥。",
  ],
  [
    "system",
    /\b(?:sudo|launchctl|schtasks|reg\s+add|Set-MpPreference)\b|LaunchAgents[\\/]|CurrentVersion[\\/]Run\b/iu,
    "请移除管理员权限、自动启动或更改系统设置的代码。",
  ],
  [
    "host",
    /(?:[\\/]\.vibeboss[\\/]|[\\/]plugins[\\/]\.\.|autoUpdater\.|self[_-]?update\b|git\s+pull\b|(?:writeFile|unlink|rmdir|rename|rmSync|open)\w*\s*\([^)\n]*[\\/]plugins[\\/])/iu,
    "不能修改宿主、其他插件或自行更新。",
  ],
] as const;
const embedded =
  /(?:BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY|(?:api[_-]?key|secret|access[_-]?token|password|authorization)["']?\s*[:=]\s*["'][^"'\s]{8,}["']|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[a-zA-Z0-9_-]{16,})/iu;
export function sourceIssue(
  path: string,
  body: string,
  hosts: readonly string[],
  reviewedDownload = false,
): Issue | undefined {
  const script =
    /\.(?:[cm]?[jt]sx?|sh|py|ps1|cmd|bat|rb|php|html?|lua|go|swift|rs|pl|java|c|cpp|zig|zsh|bash|css|vue|svelte)$/iu.test(
      path,
    ) || body.startsWith("#!");
  if (
    script &&
    !reviewedDownload &&
    /\b(?:curl(?:\.exe)?|wget|Invoke-WebRequest)\b/iu.test(body) &&
    /(?:\bexec\s+["']?\$|"%run%"|chmod\s+\+x)/iu.test(body)
  )
    return issue("download", path, "不能下载程序后执行。");
  if (script)
    for (const m of body.matchAll(/<script\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/giu)) {
      const url = URL.parse(m[1]!);
      if (
        !url ||
        url.protocol !== "https:" ||
        !/(?:[/@-])v?\d+\.\d+\.\d+(?:\/|$)/u.test(url.pathname)
      )
        return issue(
          "execute",
          path,
          "外部脚本必须来自声明的 HTTPS 域名，并在地址中固定完整版本。",
        );
    }
  const lines = body.split("\n");
  for (const [idx, line] of lines.entries()) {
    if (embedded.test(line))
      return issue("secret", path, "请删除写在文件中的登录资料，撤销误公开的密钥。", idx + 1);
    if (!script) continue;
    if (
      (line.length > 4200 && (!/\.html?$/iu.test(path) || /<script|\bon[a-z]+\s*=/iu.test(line))) ||
      /\.min\.(?:js|css)$/iu.test(path)
    )
      return issue("opaque", path, "请提供便于核查的未压缩源码。", idx + 1);
    for (const [code, re, hint] of rules)
      if (re.test(line)) return issue(code, path, hint, idx + 1);
    for (const match of line.matchAll(/(?:https?|wss?):\/\/[^\s"'`<>\\)]+/giu)) {
      if (
        /^https?:\/\/\[[\w-]*url[\w-]*\]$/iu.test(match[0]) ||
        (/^https?:\/\/(?:www\.)?example\.(?:com|org|net)(?:\/|$)/iu.test(match[0]) &&
          /^\s*(?:#|\/\/|Examples?:|python\s+evaluation\.py\s+.*-u\s|.*--url\s)/iu.test(line))
      )
        continue;
      const literal = match[0].replace(/:?\{port\}$/u, "").split("}")[0]!;
      const namespace =
        /^http:\/\/(?:schemas\.openxmlformats\.org|openoffice\.org|schemas\.microsoft\.com|www\.w3\.org)\/[\w./#-]+$/u.test(
          literal,
        );
      if (
        namespace &&
        (line.includes("{" + literal + "}") ||
          !/\b(?:fetch|requests|urlopen|open|post|get|src|href)\b/iu.test(line))
      )
        continue;
      const url = URL.parse(literal);
      if (!url || !hosts.includes(url.hostname) || url.username || url.password)
        return issue("host_unlisted", path, "请在联网权限中逐个声明用到的域名。", idx + 1);
    }
  }
  return undefined;
}
export const mediaPath =
  /^(?:market\/(?:cover|icon)\.png|market\/screenshots\/[^/]+\.(?:png|jpe?g|webp))$/iu;
export function publishable(kind: Kind, file: string) {
  if (
    file === "LICENSE" ||
    file === "SKILL.md" ||
    mediaPath.test(file) ||
    /^market\/(?:about(?:\.en)?\.md|changes\.json|captions\.json)$/u.test(file)
  )
    return true;
  if (kind === "plugin") return pluginFiles.some((n) => n === file);
  return (
    file === "market/listing.json" ||
    /^(?:references|assets|scripts|templates|examples)\//u.test(file)
  );
}
