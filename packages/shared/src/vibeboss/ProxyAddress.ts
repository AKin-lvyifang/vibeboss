export function checkedProxy(raw: string | null) {
  if (!raw) throw new Error("请填写代理地址 / Enter a proxy address");
  const url = URL.parse(raw);
  if (
    !url ||
    !/^(?:https?|socks5?):\/\//iu.test(raw) ||
    !["http:", "https:", "socks5:", "socks:"].includes(url.protocol) ||
    !url.hostname ||
    url.port === "0" ||
    (url.pathname !== "" && url.pathname !== "/") ||
    url.search ||
    url.hash
  )
    throw new Error("代理地址无效 / Invalid proxy address");
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch {
    throw new Error("代理地址无效 / Invalid proxy credentials");
  }
  return raw;
}
