export const tunnelProofType = "vibeboss-free-tunnel+jwt";
export const tunnelPaths = {
  register: "/v1/machines",
  claim: "/v1/tunnel/claim",
  renew: "/v1/tunnel/renew",
  release: "/v1/tunnel/release",
} as const;

export type TunnelAction = keyof typeof tunnelPaths;
export type TunnelRequest =
  | { action: "register"; purpose?: "release" }
  | { action: "claim"; generation: number; port: number }
  | { action: "renew" | "release"; generation: number };
export interface TunnelProof {
  v: 1;
  aud: string;
  environmentId: string;
  fingerprint: string;
  publicKey: string;
  method: "POST";
  path: string;
  sha256: string;
  entitlementHash?: string;
  iat: number;
  exp: number;
  jti: string;
}

export type TunnelReply =
  | { status: "registered"; generation: number; leaseId?: string }
  | { status: "renewed" | "released"; generation: number }
  | { status: "ready"; generation: number; hostname: string; connectorToken: string };

export const tunnelEntitlementType = "vibeboss-tunnel-access+jwt";
export interface TunnelEntitlement {
  v: 1;
  iss: "echoink";
  aud: "vibeboss-tunnels";
  scope: "tunnel:use";
  sub: string;
  deviceId: string;
  environmentId: string;
  fingerprint: string;
  bindingVersion: number;
  kind: "trial" | "subscription" | "lifetime";
  entitlementExp: number | null;
  iat: number;
  exp: number;
}

export type TunnelErrorCode =
  | "invalid-proof"
  | "invalid-entitlement"
  | "replayed"
  | "access-expired"
  | "binding-superseded"
  | "device-mismatch"
  | "stale-generation"
  | "full"
  | "busy"
  | "invalid-length"
  | "invalid-request"
  | "not-found"
  | "unavailable"
  | "dns-conflict"
  | "ownership-mismatch"
  | "capacity-unknown"
  | "upstream-unavailable"
  | "upstream-rejected"
  | "tunnel-mismatch"
  | "configuration-mismatch"
  | "token-unavailable"
  | "dns-mismatch";
