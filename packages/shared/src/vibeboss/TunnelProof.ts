import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";

export const tunnelProofPath = "/api/vibeboss/desktop/tunnel-proof";
export const localTunnelMac = Effect.fnUntraced(function* (secret: string, body: string) {
  const mac = yield* Mac.Mac;
  const encoder = new TextEncoder();
  const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret));
  return Base64Url.encode(yield* mac.sign(key, encoder.encode("vibeboss-tunnel-v1\n" + body)));
}, Effect.orDie);

export const mobileIngressPath = "/api/vibeboss/desktop/mobile-ingress";
export const mobileIngressMac = (secret: string, body: string) =>
  localTunnelMac(secret, "ingress\n" + body);

export const dailyActivityPath = "/api/vibeboss/desktop/daily-activity";
export const dailyActivityMac = (secret: string, timestamp: string) =>
  localTunnelMac(secret, "daily-activity\n" + timestamp);
