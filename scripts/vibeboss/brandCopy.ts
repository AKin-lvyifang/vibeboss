// The protocol, bundle IDs, saved theme keys, CLI and attribution deliberately retain their identifiers.
export const copyFile =
  /\.(?:[cm]?jsx?|[cm]?tsx?|html?|json|webmanifest|svg|xml|plist|nsh|desktop|css)$/i;
export const excludedCopyPath =
  /(?:^|[/\\])(?:node_modules|testkit|fixtures|__snapshots__|__tests__|tests?)(?:[/\\]|$)|\.(?:test|spec|stories)\.|\.d\.[cm]?ts$/;

const oldMark = /M33\.4509 93V47\.56H15\.5309/;
const oldName =
  /\bT3(?:(?:(?:\s|&nbsp;|&#160;|%20|[-‑–]|<\/?[a-zA-Z][^>\n]*>|\{["']\s*["']\})+)(?:Code|Chat|Connect|Tools)\b|['’]s\b|(?:代码|編碼|编程|连接|聊天))|[>"'`]T3[<"'`]|\bt3\s+(?:code|connect|chat|tools)\b(?=\s*[<])/;
const oldLink =
  /(?:github\.com\/pingdotgg\/t3code\/(?:issues|releases\/latest)|t3\.codes\/(?:download|install\.(?:sh|ps1)))/i;

export function oldProductCopy(file: string, source: string) {
  if (!/[Tt]3|M33\.4509/.test(source)) return false;
  const text = /\.(?:[cm]?[jt]sx?|css)$/.test(file)
    ? source.replace(/^\s*(?:\/\/|\/\*|\*|\{\/\*).*$/gm, "")
    : file.endsWith(".md")
      ? source.replaceAll("`T3`", "")
      : source;
  return oldName.test(text) || oldLink.test(text) || oldMark.test(text);
}
