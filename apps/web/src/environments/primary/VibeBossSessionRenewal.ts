export function watchFreeTunnelSession(check: () => Promise<unknown>) {
  const { protocol, host } = window.location;
  if (protocol !== "https:" || !/^vb-[a-f0-9]{32}\.(?:vibeboss\.io|tunnel\.test)$/.test(host))
    return;
  let pending = false;
  const refresh = () => {
    if (document.visibilityState !== "visible" || pending) return;
    pending = true;
    // A network failure must not tear down a working socket or clear the pairing.
    void check()
      .catch(() => undefined)
      .finally(() => {
        pending = false;
      });
  };
  const timer = setInterval(refresh, 12 * 3600_000);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}
