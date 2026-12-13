import type { DesktopBridge } from "@t3tools/contracts";

// This UI must still work if the main bundle or the translation catalog could not load.
function bootInChinese(bridge: DesktopBridge | undefined) {
  const chinese = (language: string) => /^zh(?:[-_]|$)/i.test(language);
  try {
    const saved = JSON.parse(localStorage.getItem("t3code:client-settings:v1") ?? "null")?.language;
    if (typeof saved === "string" && saved && saved !== "system") return chinese(saved);
  } catch {
    // Storage can be unavailable during startup.
  }
  try {
    const preferred = bridge?.getPreferredSystemLanguages?.()[0];
    if (preferred) return chinese(preferred);
  } catch {
    // The desktop bridge itself may have failed.
  }
  return chinese(document.documentElement.lang === "zh" ? "zh" : navigator.language);
}

export function bootCopy(bridge: DesktopBridge | undefined) {
  const zh = bootInChinese(bridge);
  return {
    language: zh ? "zh" : "en",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- the error page works even when GT fails to load
    title: zh ? "VibeBoss 启动失败" : "VibeBoss failed to start",
    offline: zh
      ? "网络似乎已断开。请检查连接后重新加载。"
      : "This browser appears to be offline. Check the connection, then reload.",
    retry: zh
      ? "请先重新加载。如果仍然无法启动，可展开下方的排查选项。"
      : "We are not sure why. Try a reload first.",
    reload: zh ? "重新加载" : "Reload",
    more: zh ? "仍然无法启动时，查看排查选项" : "More options if it keeps failing",
    download: zh ? "下载更新" : "Download update",
    downloading: (percent: number) =>
      zh ? `正在下载更新（${percent}%）` : `Downloading update (${percent}%)`,
    restart: zh ? "重启并更新" : "Restart to update",
    downloadFailed: zh
      ? "更新下载失败。请重新下载。"
      : "The update download failed. Try Download update again.",
    installFailed: zh
      ? "安装更新失败。请再次点击“重启并更新”。"
      : "The update install failed. Try Restart to update again.",
    reinstall: zh ? "重新下载并安装 VibeBoss" : "Download and reinstall VibeBoss",
    reinstallNightly: zh
      ? "重新下载并安装最新每夜版"
      : "Download and reinstall the latest nightly build",
    triage: zh
      ? "在运行 VibeBoss 的电脑上执行下方命令。智能体可以检查本机日志，帮你整理问题报告。"
      : "Run this on the computer that runs VibeBoss. Your agent can check the local logs and help you file a bug report.",
    copyCommand: zh ? "复制命令" : "Copy command",
    copyError: zh ? "复制错误详情" : "Copy error details",
    copied: zh ? "已复制" : "Copied",
    copiedNotice: zh ? "已复制到剪贴板。" : "Copied to clipboard.",
    blocked: zh
      ? "无法自动复制，已选中文字，请手动复制。"
      : "Copy was blocked. The text is selected so you can copy it manually.",
    manualCopy: (key: string) => (zh ? `按 ${key} 复制` : `Press ${key} to copy`),
    review: zh
      ? "详情可能包含本机文件名和路径，分享前请先检查。"
      : "Details may include local file paths and names. Check before sharing.",
    report: zh ? "在 GitHub 报告问题" : "File a bug report on GitHub",
  };
}

export function showMigrationProgress(bridge: DesktopBridge) {
  const read = bridge.getDatabaseMigrationProgress;
  if (!read) return;
  const label = document.getElementById("boot-shell-progress");
  if (!label) return;
  let zh: boolean | undefined;
  const update = async () => {
    if (!label.isConnected) return;
    try {
      const progress = await read();
      if (progress) {
        zh ??= bootInChinese(bridge);
        label.textContent = zh
          ? `正在升级数据库（${progress.current}/${progress.total}）`
          : `Upgrading database (${progress.current} of ${progress.total})`;
      } else {
        label.textContent = "";
      }
    } catch {
      label.textContent = "";
    }
    if (label.isConnected) setTimeout(update, 1000);
  };
  void update();
}
