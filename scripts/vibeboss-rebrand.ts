// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a one-shot rename script; sync Node APIs keep it small.
// VibeBoss: rewrites upstream "T3 Code" / "T3 <thing>" wording; idempotent, re-run after upstream merges.
// UI copy is opt-in: changing a GT message also requires migrating its hash in every locale.
// `--check` changes nothing and fails when any file still needs a rename (the commit hook runs it);
// `--artifact <app.zip>` also fails when the packaged app's Info.plist (macOS permission prompts) says T3.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = NodeFS;
const { join } = NodePath;

const check = process.argv.includes("--check");
const artifactIndex = process.argv.indexOf("--artifact");
const artifact = artifactIndex === -1 ? undefined : process.argv[artifactIndex + 1];

const roots = [
  "apps/server/src",
  "apps/desktop/src",
  "apps/web/src/i18n/translations",
  "apps/mobile/src/i18n/translations",
  ...readdirSync("packages").map((name) => join("packages", name, "src")),
];
// Packaging scripts write text users see (macOS permission prompts, app description). Only their
// string literals are renamed, so comments about upstream and paths in tests stay as they are.
// The boot error page renders before i18n loads, so its literals are the copy users see.
const literalOnlyFiles = ["scripts/build-desktop-artifact.ts", "apps/web/src/lib/bootError.ts"];
// The picker and its translated legal notice name the upstream company in its own terms.
const desktopFrontendPage = "apps/desktop/src/window/DesktopFrontendPages.ts";
const mobileBrandTitle = "apps/mobile/src/components/CompactBrandTitle.tsx";
const mobileCopyFiles = [
  "apps/mobile-nitro/Modules/T3UIKit/ios/ImageViewer.swift",
  "apps/mobile-nitro/ios/ReactNitro/Info.plist",
  "apps/mobile-nitro/src/ui/uikit.ts",
  "apps/mobile/app.config.ts",
  "apps/mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3NativeControlsModule.kt",
  "apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift",
  "apps/mobile/src/components/BrandMark.tsx",
  mobileBrandTitle,
  "apps/mobile/src/features/cloud/HostRequestsSection.tsx",
  "apps/mobile/src/features/home/HomeRouteScreen.tsx",
  "apps/mobile/src/features/layout/workspace/WorkspaceRootScreen.tsx",
  "apps/mobile/src/features/read-aloud/playback.ts",
  "apps/mobile/src/features/settings/ReadAloudSection.tsx",
  "apps/mobile/src/features/settings/SettingsEnvironmentDetailRouteScreen.tsx",
  "apps/mobile/src/features/settings/SettingsVoiceRouteScreen.tsx",
  "apps/mobile/src/features/settings/ThreadSettingsSections.tsx",
  "apps/mobile/src/features/threads/ThreadFeed.tsx",
  "apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx",
  "apps/mobile/src/features/threads/useFileChipShare.ts",
  "apps/mobile/src/state/mediaActions.ts",
  "apps/mobile/src/state/use-thread-composer-state.ts",
];
const webCopyFiles = [
  "apps/web/src/components/usage/UsageLimitsPooled.tsx",
  "apps/web/vite/desktopFrontend.ts",
  "apps/web/src/components/chat/RightPanelSurfaceContent.tsx",
  "apps/web/src/components/cloud/HostRequests.tsx",
  "apps/web/src/components/onboarding/WelcomePage.tsx",
  "apps/web/src/components/onboarding/FirstRunGate.tsx",
  "apps/web/src/components/settings/ReadAloudSettingsSection.tsx",
  "apps/web/src/components/settings/RenameEnvironmentDialog.tsx",
  "apps/web/src/components/chat/McpSignInCard.tsx",
  "apps/web/src/components/chat/McpSignInAction.tsx",
  "apps/web/src/components/onboarding/DesktopSignInStep.tsx",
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
  "docs/user/composer.md",
  ".github/pull_request_template.md",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
];
// Upstream files VibeBoss deleted; a merge that brings one back must drop it again.
const removedFiles = [".github/ISSUE_TEMPLATE/via-triage.yml", ".github/SECURITY.md"];
// docs/user is upstream's guide to T3 Code. VibeBoss keeps its own telemetry page and the page a
// server test reads; every other file a merge adds there is dropped again.
const userDocsKept = new Set([
  "telemetry.md",
  "faq.md",
  "workflows.md",
  "composer.md",
  "t3-connect-troubleshooting.md",
]);
// Web components that link to a guide; only the link is rewritten (see the gt note above).
const guideLinkFiles = [
  "apps/web/src/components/settings/MultipleAccountsNote.tsx",
  "apps/web/src/components/workflows/WorkflowInbox.tsx",
];
const repoLinkFiles = [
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
  [/\bT3(?= (?!Connect\b|Chat\b)[A-Za-z一-鿿])/g, "VibeBoss"],
];
const rename = (text: string) =>
  guideLinks(rules.reduce((current, [pattern, value]) => current.replace(pattern, value), text));
const renameLiterals = (text: string) =>
  text.replace(/"(?:[^"\\\n]|\\.)*"/g, (literal) => literal.replace(/T3 Code/g, "VibeBoss"));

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
    if (name === "node_modules" || name === "dist" || name === "triage") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (extensions.test(name)) {
      if (path === desktopFrontendPage || dir === "apps/desktop/src/i18n/translations") {
        apply(path, (text) => text.split("T3 Tools").map(rename).join("T3 Tools"));
      } else {
        apply(path, rename);
      }
    }
  }
};
roots.forEach(walk);
[...mobileCopyFiles, ...webCopyFiles].forEach((path) =>
  apply(path, (text) => text.replaceAll("T3 Code", "VibeBoss")),
);
// German compounds join the product name to nouns such as "Server" with hyphens.
apply("apps/mobile/src/i18n/translations/de.json", (text) =>
  text.replaceAll("T3-Code-", "VibeBoss-"),
);
literalOnlyFiles.forEach((path) => apply(path, renameLiterals));
guideLinkFiles.filter((path) => existsSync(path)).forEach((path) => apply(path, guideLinks));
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
if (artifact !== undefined) {
  const plist = NodeChildProcess.execFileSync(
    "unzip",
    ["-p", artifact, "*.app/Contents/Info.plist"],
    {
      encoding: "utf8",
    },
  );
  const lines = plist.split("\n").filter((line) => /T3 Code/.test(line));
  if (lines.length > 0) {
    console.error(`vibeboss-rebrand: the packaged Info.plist says T3 Code:\n${lines.join("\n")}`);
    failed = true;
  } else {
    console.log("vibeboss-rebrand: packaged Info.plist is clean");
  }
}
if (failed) process.exit(1);
if (!check) console.log(`vibeboss-rebrand: updated ${pending.length} files`);
