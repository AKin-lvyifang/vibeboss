import { chromeBrands } from "./BrowserSession.ts";

/**
 * What a page can read about the browser from JavaScript. Electron reports Chromium with no
 * "Google Chrome" brand and an empty `window.chrome`; sign-in pages such as Google's treat that as
 * an embedded browser and refuse it. The request headers are matched in BrowserSession.
 */

const CLIENT_HINT_PLATFORMS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macOS",
  win32: "Windows",
};

const CLIENT_HINT_ARCHITECTURES: Partial<Record<NodeJS.Architecture, string>> = {
  arm: "arm",
  arm64: "arm",
  ia32: "x86",
  x64: "x86",
};

// Chrome reports the Windows contract version here: 15 for Windows 11 (build 22000 and later).
const platformVersion = (platform: NodeJS.Platform, systemVersion: string): string => {
  if (platform !== "win32") return systemVersion;
  const build = Number.parseInt(systemVersion.split(".")[2] ?? "", 10);
  return build >= 22000 ? "15.0.0" : "10.0.0";
};

/** Parameters for `Emulation.setUserAgentOverride`. The User-Agent itself stays as it was. */
const chromeIdentityOverride = (input: {
  readonly userAgent: string;
  readonly chromeVersion: string;
  readonly platform: NodeJS.Platform;
  readonly arch: NodeJS.Architecture;
  readonly systemVersion: string;
}) => {
  const list = chromeBrands(input.chromeVersion);
  return {
    userAgent: input.userAgent,
    userAgentMetadata: {
      brands: list.map(({ brand, major }) => ({ brand, version: major })),
      fullVersionList: list.map(({ brand, full }) => ({ brand, version: full })),
      platform: CLIENT_HINT_PLATFORMS[input.platform] ?? "Linux",
      platformVersion: platformVersion(input.platform, input.systemVersion),
      architecture: CLIENT_HINT_ARCHITECTURES[input.arch] ?? "x86",
      model: "",
      mobile: false,
      bitness: input.arch === "arm" || input.arch === "ia32" ? "32" : "64",
      wow64: false,
    },
  };
};

/** Fills the members of `window.chrome` that every Chrome page has and Electron leaves out. */
const CHROME_OBJECT_SCRIPT = `(() => {
  const chrome = (window.chrome ??= {});
  const seconds = () => performance.timeOrigin / 1000;
  chrome.app ??= {
    isInstalled: false,
    InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" },
    RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" },
    getDetails() { return null; },
    getIsInstalled() { return false; },
    installState() {},
    runningState() { return "cannot_run"; },
  };
  chrome.csi ??= function csi() {
    return { onloadT: Date.now(), pageT: performance.now(), startE: Math.trunc(performance.timeOrigin), tran: 15 };
  };
  chrome.loadTimes ??= function loadTimes() {
    const time = seconds();
    return {
      commitLoadTime: time, connectionInfo: "h2", finishDocumentLoadTime: time, finishLoadTime: time,
      firstPaintAfterLoadTime: 0, firstPaintTime: time, navigationType: "Other",
      npnNegotiatedProtocol: "h2", requestTime: time, startLoadTime: time,
      wasAlternateProtocolAvailable: false, wasFetchedViaSpdy: true, wasNpnNegotiated: true,
    };
  };
})();`;

/** Applies both to an attached debugger. They belong to the debugger session, like media emulation. */
export const applyChromeIdentity = async (
  wcDebugger: Pick<Electron.Debugger, "sendCommand">,
  host: {
    readonly userAgent: string;
    readonly platform: NodeJS.Platform;
    readonly arch: NodeJS.Architecture;
  },
): Promise<void> => {
  await wcDebugger.sendCommand(
    "Emulation.setUserAgentOverride",
    chromeIdentityOverride({
      ...host,
      chromeVersion: process.versions.chrome,
      systemVersion: process.getSystemVersion(),
    }),
  );
  // Chromium runs these scripts only while the Page domain is enabled.
  await wcDebugger.sendCommand("Page.enable");
  await wcDebugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
    source: CHROME_OBJECT_SCRIPT,
  });
};
