import { setPairingTokenOnUrl } from "@t3tools/shared/remote";

export function resolveDesktopPairingUrl(endpointUrl: string, credential: string): string {
  const url = new URL(endpointUrl);
  url.pathname = "/pair";
  return setPairingTokenOnUrl(url, credential).toString();
}

// VibeBoss: pairing links never route through the upstream hosted web app; callers fall back to the direct link.
export function resolveHostedPairingUrl(_endpointUrl: string, _credential: string): string | null {
  return null;
}
