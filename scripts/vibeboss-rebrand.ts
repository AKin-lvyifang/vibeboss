// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a one-shot rename script; sync Node APIs keep it small.
// VibeBoss: rewrites upstream "T3 Code" / "T3 <thing>" wording; idempotent, re-run after upstream merges.
// UI copy is opt-in: changing a GT message also requires migrating its hash in every locale.
// `--check` changes nothing and fails when any file still needs a rename (the commit hook runs it);
// `--artifact` checks a built web directory, Electron ASAR, unpacked app, or macOS ZIP.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { copyFile, excludedCopyPath, oldProductCopy } from "./vibeboss/brandCopy.ts";

const { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = NodeFS;
const { join } = NodePath;

const artifactIndex = process.argv.indexOf("--artifact");
const artifact = artifactIndex === -1 ? undefined : process.argv[artifactIndex + 1];
const check = process.argv.includes("--check") || artifactIndex !== -1;
if (artifactIndex !== -1 && (!artifact || artifact.startsWith("--"))) {
  console.error("vibeboss-rebrand: --artifact requires a path");
  process.exit(1);
}

const roots = [
  "apps/server/src",
  "apps/desktop/src",
  "apps/web/src/i18n/translations",
  "apps/mobile/src",
  "apps/mobile/modules",
  "apps/mobile/plugins",
  ...readdirSync("packages").map((name) => join("packages", name, "src")),
];
// Packaging scripts write text users see (macOS permission prompts, app description). Only their
// string literals are renamed, so comments about upstream and paths in tests stay as they are.
// The boot error page renders before i18n loads, so its literals are the copy users see.
const literalOnlyFiles = ["scripts/build-desktop-artifact.ts", "apps/web/src/lib/bootError.ts"];
const mobileBrandTitle = "apps/mobile/src/components/CompactBrandTitle.tsx";
const nitroCopyFiles = [
  "apps/mobile-nitro/Modules/T3UIKit/ios/ImageViewer.swift",
  "apps/mobile-nitro/ios/ReactNitro/Info.plist",
  "apps/mobile-nitro/src/ui/uikit.ts",
];
const webCopyFiles = [
  "apps/web/src/lib/telemetryFleet.logic.ts",
  "apps/desktop/src/permissions/macPermissionHelper.html",
  "apps/server/src/speech/signIn.raw.html",
  "apps/server/src/startup.raw.html",
  "apps/server/src/provider/codexAuthCallback.raw.html",
  "apps/web/src/components/chat/TimelineUserMessageRow.tsx",
  "apps/web/src/components/settings/SettingsPanels.tsx",
  "apps/web/index.html",
  "apps/web/public/manifest.webmanifest",
  "apps/web/src/components/sidebar/SidebarUpdatePill.tsx",
  "apps/web/src/components/usage/UsageLimitsPooled.tsx",
  "apps/web/vite/desktopFrontend.ts",
  "apps/web/src/components/chat/RightPanelSurfaceContent.tsx",
  "apps/web/src/components/chat/TimelineAssistantRows.tsx",
  "apps/web/src/components/cloud/HostRequests.tsx",
  "apps/web/src/components/settings/CliCommandSettingsRow.tsx",
  "apps/web/src/components/settings/ReadAloudSettingsSection.tsx",
  "apps/web/src/components/settings/RenameEnvironmentDialog.tsx",
  "apps/web/src/components/chat/McpSignInCard.tsx",
  "apps/web/src/components/chat/McpSignInAction.tsx",
  "apps/web/src/components/settings/LabsSettingsPanel.tsx",
  "apps/web/src/components/settings/McpServerDialog.tsx",
  "apps/web/src/components/settings/ToolsSettingsPanel.tsx",
];
// Repo docs a visitor reads on GitHub. README, TRADEMARK and the top of AGENTS name upstream on purpose.
const docFiles = [
  "CONTRIBUTING.md",
  "SECURITY.md",
  "docs/README.md",
  "apps/mobile/README.md",
  "docs/user/workflows.md",
  "docs/user/t3-connect-troubleshooting.md",
  ".github/pull_request_template.md",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
];
// Upstream files VibeBoss deleted; a merge that brings one back must drop it again.
const removedFiles = [
  ".github/ISSUE_TEMPLATE/via-triage.yml",
  ".github/SECURITY.md",
  // The comic onboarding (components/vibeboss/VibeBossOnboarding*) replaces the welcome page.
  "apps/web/src/components/onboarding",
  "apps/web/src/onboarding",
  "apps/web/src/routes/welcome.tsx",
];
// docs/user is upstream's guide to T3 Code. VibeBoss keeps its own telemetry page and the page a
// server test reads; every other file a merge adds there is dropped again.
const userDocsKept = new Set([
  "telemetry.md",
  "faq.md",
  "workflows.md",
  "t3-connect-troubleshooting.md",
]);
// Web components that link to a guide; only the link is rewritten (see the gt note above).
const guideLinkFiles = [
  "apps/web/src/components/settings/MultipleAccountsNote.tsx",
  "apps/web/src/components/workflows/WorkflowInbox.tsx",
];
const repoLinkFiles = [
  "packages/client-runtime/src/githubStarPrompt.ts",
  "apps/web/src/components/GitHubStarPrompt.tsx",
  "apps/web/src/lib/bootError.ts",
];
const guideLinks = (text: string) =>
  text
    .replaceAll(
      "pingdotgg/t3code/blob/main/docs/user/faq.md#can-i-add-a-bunch-of-accounts-for-one-provider",
      "AKin-lvyifang/vibeboss/blob/main/docs/user/faq.md#multiple-accounts",
    )
    .replaceAll("pingdotgg/t3code/blob/main/", "AKin-lvyifang/vibeboss/blob/main/");
// Only these web files: the star prompt and the boot error page point at our repo and releases.
const repoLinks = (text: string) =>
  guideLinks(text)
    .replaceAll(
      "https://t3.codes/download",
      "https://github.com/AKin-lvyifang/vibeboss/releases/latest",
    )
    .replaceAll('"pingdotgg/t3code"', '"AKin-lvyifang/vibeboss"')
    .replaceAll("github.com/pingdotgg/t3code/issues", "github.com/AKin-lvyifang/vibeboss/issues");
const extensions = /\.(ts|tsx|mts|mjs|json)$/;
const rules: ReadonlyArray<readonly [RegExp, string]> = [
  [/T3 Code/g, "VibeBoss"],
  [/\bT3(?=['’]s\b)/g, "VibeBoss"],
  [/\bT3(?= (?!Connect\b|Chat\b)[A-Za-z一-鿿])/g, "VibeBoss"],
];
const rename = (text: string) =>
  guideLinks(rules.reduce((current, [pattern, value]) => current.replace(pattern, value), text));
const renameLiterals = (text: string) =>
  text.replace(/"(?:[^"\\\n]|\\.)*"/g, (literal) => literal.replace(/T3 Code/g, "VibeBoss"));

// Keep protocol IDs, internal keys and fonts stable. GT also scans shared code and the
// Nitro client, so cloud-only strings from those sources can still occur in the catalogs.
const renameMobile = (source: string) =>
  source.replace(/^(?!\s*(?:\/\/|\*|\/\*|\{\/\*)).*$/gm, (line) =>
    line
      .replace(/\bT3[ -]Code\b/g, "VibeBoss")
      .replace(/\bT3\b/g, "VibeBoss")
      .replace(/\bt3code(?=(?:-dev|-preview)?:\/\/)/gi, "vibeboss")
      .replace(/https:\/\/t3\.codes\b/g, "https://vibeboss.io")
      .replace(/\bt3 pair\b/g, "vibeboss pair")
      .replace(/\bt3\/(?!\/)/g, "vibeboss/")
      .replace(/(?<!# |=== ["']|!== ["']|[\w@./-])t3code(?![\w./-]| dpop key check)/g, "VibeBoss"),
  );

// Never invent a replacement CLI command or rename a real settings file. Flag these
// messages for an author to rewrite, including the ones pulled in from shared packages.
const mobileCopyIssues: string[] = [];
const checkMobileCopy = (path: string, source: string, pattern: RegExp) => {
  for (const [index, line] of source.split("\n").entries()) {
    if (pattern.test(line)) mobileCopyIssues.push(`${path}:${index + 1}`);
  }
};

const pending: string[] = [];
const apply = (path: string, transform: (text: string) => string) => {
  const before = readFileSync(path, "utf8");
  const after = transform(before);
  if (after === before) return;
  pending.push(path);
  if (!check) writeFileSync(path, after);
};

const walk = (dir: string) => {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    // triage/ must stay byte-identical to upstream's .github/triage/PLAYBOOK.md.
    if (
      name === "node_modules" ||
      name === "dist" ||
      (name === "triage" && !dir.startsWith("apps/mobile/"))
    )
      continue;
    const path = join(dir, name);
    if (dir.startsWith("apps/mobile/") && /^(?:Vendor|build|test|__tests__|\.gradle)$/.test(name))
      continue;
    if (statSync(path).isDirectory()) walk(path);
    else if (dir === "apps/mobile/src/i18n/translations") {
      // GT's English source index also contains Nitro-only messages. The Expo app loads
      // English from source and every other language from these catalogs.
      if (name === "en.json") {
        // Only Nitro's two existing repository settings messages refer to the legacy filename.
        checkMobileCopy(
          path,
          readFileSync(path, "utf8"),
          /^(?!\s*"(?:750644884d474a34|daf7725a67ee91fe)":).*\bt3(?:code)?\b/,
        );
      } else {
        apply(path, (text) => {
          const renamed = renameMobile(rename(text));
          checkMobileCopy(path, renamed, /\bt3(?:code)?\b/i);
          return renamed;
        });
      }
    } else if (dir.startsWith("apps/mobile/")) {
      if (!/\.test\./.test(name) && /\.(?:tsx?|jsx?|cjs|swift|kt|xml)$/.test(name)) {
        apply(path, (text) => {
          const renamed = renameMobile(text);
          checkMobileCopy(
            path,
            renamed,
            /^(?!\s*(?:\/\/|\*|\/\*)).*\bt3(?:@|\.json\b|\s+(?:auth|connect)\b)/,
          );
          return renamed;
        });
      }
    } else if (extensions.test(name)) {
      apply(path, rename);
    }
  }
};
roots.forEach(walk);
apply("apps/mobile/app.config.ts", (source) =>
  renameMobile(
    source
      .replaceAll("com.t3tools.t3code", "io.vibeboss.app")
      .replace(/scheme: "t3code/g, 'scheme: "vibeboss'),
  ),
);
apply("apps/mobile/package.json", (source) =>
  source.replaceAll("--scheme t3code", "--scheme vibeboss"),
);
[...nitroCopyFiles, ...webCopyFiles].forEach((path) =>
  apply(path, (text) => text.replaceAll("T3 Code", "VibeBoss")),
);
// German compounds join the product name to nouns such as "Tools" with hyphens.
apply("apps/web/src/i18n/translations/de.json", (text) =>
  text.replace(/\bT3-(?=Tools|Feedback)/g, "VibeBoss-"),
);
apply("apps/server/src/provider/codexAuthCallback.raw.html", (source) =>
  source.replaceAll("<strong>T3</strong> Code", "<strong>VibeBoss</strong>"),
);
apply("apps/server/src/cloud/cliAuth.raw.html", (source) =>
  source.replaceAll("T3 Connect", "Remote Access"),
);
// These upstream messages can also arrive from the shared client runtime.
const remoteAccessCopy = (source: string) =>
  rename(source)
    .replaceAll("T3 Connect", "Remote Access")
    .replaceAll("T3-Connect", "Remote Access");
[
  "apps/web/src/cloud/relayClientInstall.ts",
  "apps/web/src/components/chat/useComposerMenuItems.ts",
  "apps/web/src/components/settings/AccessSettingsSection.tsx",
  "apps/web/src/components/settings/AddCodexAccountDialog.tsx",
  "apps/web/src/components/settings/AddProviderInstanceDialog.tsx",
  "apps/web/src/components/settings/CodexSetupSection.tsx",
  "apps/web/src/components/settings/ConnectionsSettings.tsx",
  "apps/web/src/components/settings/MultipleAccountsNote.tsx",
  "apps/web/src/components/settings/ProviderInstanceDetail.tsx",
  "apps/web/src/components/settings/ProviderSetupSection.tsx",
  "apps/web/src/components/sidebar/updateEverythingRun.tsx",
  "apps/web/src/components/wrapped/WrappedPage.tsx",
  "apps/web/src/components/wrapped/slides.tsx",
  "apps/web/src/components/wrapped/stage.tsx",
  "apps/web/src/connection/platform.ts",
  "apps/server/src/cloud/ConnectReachability.ts",
  "apps/server/src/preview/passkeys.raw.js",
  "packages/client-runtime/src/accessMatrix.ts",
  "packages/client-runtime/src/accessSettings.ts",
  "packages/client-runtime/src/cloudLink.ts",
  "packages/client-runtime/src/connection/diagnosis.ts",
  "packages/client-runtime/src/errors/network.ts",
  "packages/client-runtime/src/environmentAccess.ts",
  "packages/client-runtime/src/state/wrapped.ts",
].forEach((path) => apply(path, remoteAccessCopy));
for (const name of readdirSync("apps/web/src/i18n/translations")) {
  if (name.endsWith(".json")) apply(join("apps/web/src/i18n/translations", name), remoteAccessCopy);
}
literalOnlyFiles.forEach((path) => apply(path, renameLiterals));
guideLinkFiles.filter((path) => existsSync(path)).forEach((path) => apply(path, guideLinks));
// The CLI artifact repository is independent of the desktop installer page.
apply("packages/shared/src/cliRelease.ts", (text) =>
  text.replace(
    /https:\/\/t3\.codes\/download(?:\?channel=nightly)?/g,
    "https://github.com/AKin-lvyifang/vibeboss/releases",
  ),
);
repoLinkFiles.filter((path) => existsSync(path)).forEach((path) => apply(path, repoLinks));
docFiles.filter((path) => existsSync(path)).forEach((path) => apply(path, rename));
const strayUserDocs = existsSync("docs/user")
  ? readdirSync("docs/user")
      .filter((name) => !userDocsKept.has(name))
      .map((name) => join("docs/user", name))
  : [];
for (const path of [...removedFiles.filter((file) => existsSync(file)), ...strayUserDocs]) {
  pending.push(path);
  if (!check) rmSync(path, { recursive: true });
}

let failed = false;
if (mobileCopyIssues.length > 0) {
  console.error(
    `vibeboss-rebrand: rewrite old mobile product, file or command references in the source and translations:\n${mobileCopyIssues.join("\n")}`,
  );
  failed = true;
}
// The upstream compact header draws "T3" as a graphic beside "Code", outside the text rules.
if (/<T3Wordmark\b/.test(readFileSync(mobileBrandTitle, "utf8"))) {
  console.error(`vibeboss-rebrand: restore the VibeBoss heading in ${mobileBrandTitle}`);
  failed = true;
}
if (check && pending.length > 0) {
  console.error(
    `vibeboss-rebrand: "T3 Code" wording in ${pending.length} files; run \`vp run vibeboss:rebrand\`:\n${pending.join("\n")}`,
  );
  failed = true;
}
if (check) {
  const missed: string[] = [];
  const inspect = (file: string) => {
    if (excludedCopyPath.test(file) || !existsSync(file)) return;
    const info = NodeFS.lstatSync(file);
    if (info.isDirectory()) {
      for (const name of readdirSync(file)) inspect(join(file, name));
    } else if (
      info.isFile() &&
      (copyFile.test(file) || (file.endsWith(".md") && file.startsWith(join("docs", "user")))) &&
      oldProductCopy(file, readFileSync(file, "utf8"))
    ) {
      missed.push(file);
    }
  };
  [
    "apps/web/index.html",
    "apps/web/epub-preview.html",
    "apps/web/vite.config.ts",
    "apps/web/vite",
    "apps/web/public",
    "apps/web/src",
    "apps/desktop/resources",
    "apps/desktop/gnome-extension",
    "apps/desktop/src",
    "apps/server/src",
    "docs/user",
    ...roots.filter((root) => root.startsWith("packages")),
    "scripts/build-desktop-artifact.ts",
  ].forEach(inspect);
  if (missed.length > 0) {
    console.error(
      `vibeboss-rebrand: review the visible brand and regenerate changed messages:\n${missed.join("\n")}`,
    );
    failed = true;
  }
}
if (artifact !== undefined) {
  const { verifyBrandArtifact } = await import("./vibeboss/brandArtifact.ts");
  const { matches, files } = await verifyBrandArtifact(artifact);
  if (matches.length > 0) {
    console.error(
      `vibeboss-rebrand: old branding in ${matches.length} of ${files} packaged resources:\n${matches.slice(0, 30).join("\n")}`,
    );
    failed = true;
  } else {
    console.log(`vibeboss-rebrand: checked ${files} packaged resources`);
  }
}
if (failed) process.exit(1);
if (!check) console.log(`vibeboss-rebrand: updated ${pending.length} files`);
