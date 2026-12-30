import * as Schema from "effect/Schema";
import { MarketText, MarketId, MarketDigest } from "@t3tools/contracts/vibebossMarket";

export const Exception = Schema.Struct({
  work: MarketId,
  file: Schema.NonEmptyString,
  rule: Schema.Literals(["download", "archive"]),
  reason: MarketText,
  sha256: MarketDigest,
});
export type Exception = typeof Exception.Type;
export const policyFields = {
  hosts: Schema.optionalKey(Schema.Record(MarketId, Schema.Array(Schema.String))),
  exceptions: Schema.optionalKey(Schema.Array(Exception)),
};
export function notes(exceptions: readonly Exception[]) {
  return [...new Map(exceptions.map((e) => [e.reason.zh, e.reason])).values()];
}
export function isResource(path: string, bytes: Uint8Array) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (/\.pdf$/iu.test(path)) {
    const body = b.toString("latin1");
    return (
      /^%PDF-\d\.\d/u.test(body) &&
      /startxref\s+\d+\s+%%EOF\s*$/u.test(body) &&
      !/\/(?:JavaScript|JS|OpenAction|EmbeddedFile|Launch|Encrypt)\b/u.test(body)
    );
  }
  if (
    !/\.(?:ttf|otf)$/iu.test(path) ||
    b.length < 12 ||
    ![0x00010000, 0x4f54544f].includes(b.readUInt32BE(0))
  )
    return false;
  const tables = b.readUInt16BE(4),
    required = new Set(["cmap", "head", "maxp"]);
  if (!tables || 12 + tables * 16 > b.length) return false;
  for (let i = 0; i < tables; i++) {
    const start = 12 + i * 16;
    if (b.readUInt32BE(start + 8) + b.readUInt32BE(start + 12) > b.length) return false;
    required.delete(b.toString("ascii", start, start + 4));
  }
  return !required.size;
}
