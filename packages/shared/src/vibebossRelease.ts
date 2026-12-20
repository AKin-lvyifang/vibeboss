/** VibeBoss: GitHub repository whose Releases feed desktop auto-updates and release notes. */
export const VIBEBOSS_RELEASE_REPOSITORY = "AKin-lvyifang/vibeboss";
export const VIBEBOSS_BASE_NAME = "KevinHarness";
export const VIBEBOSS_REPOSITORY_URL = `https://github.com/${VIBEBOSS_RELEASE_REPOSITORY}`;
export const VIBEBOSS_RELEASES_URL = `${VIBEBOSS_REPOSITORY_URL}/releases`;
export const VIBEBOSS_DOWNLOAD_URL = `${VIBEBOSS_RELEASES_URL}/latest`;
export const VIBEBOSS_USER_GUIDE_URL = `${VIBEBOSS_REPOSITORY_URL}/blob/main/docs/user`;

// Older hosts can still send display text. Keep command names, paths and protocol IDs intact.
export function displayVibeBossError(text: string): string {
  if (!/\bT3/.test(text)) return text;
  return text.replace(
    /(?<![\w./\\-])T3(?:[ \t\u00a0‑-]+(Code|Tools|Connect|Chat)\b|[ \t]*(代码|編碼|编程|连接|聊天|工具))(?![/\\]|\.\w)/g,
    (_match, name: string | undefined, translated: string | undefined) => {
      if (name === "Connect") return "Remote Access";
      if (name === "Chat") return "Chat";
      if (translated === "连接") return "远程连接";
      if (translated === "聊天") return "聊天服务";
      return VIBEBOSS_BASE_NAME;
    },
  );
}
