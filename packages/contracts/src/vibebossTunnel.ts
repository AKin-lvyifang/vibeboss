export const tunnelProofType = "vibeboss-free-tunnel+jwt";
export const tunnelPaths = {
  register: "/v1/machines",
  claim: "/v1/tunnel/claim",
  renew: "/v1/tunnel/renew",
  release: "/v1/tunnel/release",
} as const;

export type TunnelAction = keyof typeof tunnelPaths;
export type TunnelRequest =
  | { action: "register"; invite?: string }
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
  iat: number;
  exp: number;
  jti: string;
}

export type TunnelReply =
  | { status: "registered"; generation: number; leaseId?: string }
  | { status: "renewed" | "released"; generation: number }
  | { status: "ready"; generation: number; hostname: string; connectorToken: string };
