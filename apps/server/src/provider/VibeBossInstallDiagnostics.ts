import type { ProviderInstallState } from "@t3tools/contracts";
import * as NodeUtil from "node:util";

type FailureReason = NonNullable<ProviderInstallState["failureReason"]>;

function classify(log: string): FailureReason {
  if (
    /\b(?:EACCES|EPERM|UnauthorizedAccess|PSSecurityException)\b|permission denied|access (?:is )?denied|operation not permitted|拒绝访问|权限不足/iu.test(
      log,
    )
  ) {
    return "permission_denied";
  }
  if (
    /\b(?:node(?:\.exe)?|npm(?:\.cmd)?)\b['"’]?:?\s+(?:(?:command|is)\s+)?(?:not found|not recognized|no such file|not installed)|\b(?:EBADENGINE|(?:node|npm) ENOENT)\b|无法将.{0,12}(?:npm|node)/iu.test(
      log,
    )
  ) {
    return "missing_node_or_npm";
  }
  if (
    /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|timeout)\b|timed out|curl: \((?:6|7|28)\)|unable to connect|could not resolve|连接超时|请求超时/iu.test(
      log,
    )
  ) {
    return "network_timeout";
  }
  return "other";
}

export function installDiagnostics(output: string, env: NodeJS.ProcessEnv, reason?: FailureReason) {
  let text = NodeUtil.stripVTControlCharacters(output);
  const failureReason = reason ?? classify(text);
  // This tail is only for provider managers. Never put it in an error, a trace or a status message.
  for (const [name, value] of Object.entries(env)) {
    if (value && /token|pass(word)?|secret|key|auth|credential|proxy/i.test(name)) {
      text = text.replaceAll(value, "[redacted]");
    }
  }
  const logTail = text
    // Match credential suffixes (e.g. accessToken) and escaped quotes without hiding adjacent errors.
    .replace(
      /((?:authorization|bearer|password|token|auth|api[ _-]?key|secret)"\s*:\s*)"(?:\\.|[^"\\\r\n])*"/giu,
      '$1"[redacted]"',
    )
    .replace(/https?:\/\/[^\s]+/giu, "[url]")
    .replace(
      /(?:authorization|bearer|password|token|_auth|api[_-]?key|secret)\s*[:= ]\s*[^\r\n]+/giu,
      "[redacted]",
    )
    .replace(/\b(?:sk-|npm_|gh[pousr]_)[\w-]+/gu, "[redacted]")
    .trim()
    .slice(-2000);
  return { failureReason, ...(logTail ? { logTail } : {}) };
}
