import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import { requestUrl } from "../requestUrl.ts";

const managed = /^vb-[a-f0-9]{32}\.(?:vibeboss\.io|tunnel\.test)\.?(:\d+)?$/i;
const publicHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// One instance per desktop backend. Restart closed, even when DNS still points here.
export function makeMobileIngress() {
  let hostname: string | null = null;
  let revision = 0;
  let free = false;
  const accepts = (request: HttpServerRequest.HttpServerRequest) => {
    if (
      !hostname ||
      (request.headers["x-forwarded-proto"] !== "https" && request.protocol !== "https")
    )
      return false;
    const url = Option.getOrUndefined(requestUrl(request));
    return (
      url?.protocol === "https:" &&
      !url.port &&
      url.hostname === hostname &&
      (request.headers.host?.toLowerCase() === hostname ||
        request.headers.host?.toLowerCase() === hostname + ":443")
    );
  };
  return {
    accepts,
    publicOrigin: () => (hostname ? "https://" + hostname : null),
    acceptsFree(request: HttpServerRequest.HttpServerRequest) {
      return free && accepts(request);
    },
    blocked(request: HttpServerRequest.HttpServerRequest) {
      const host = request.headers.host;
      return !!host && managed.test(host) && !accepts(request);
    },
    update(next: number, domain: string | null, managedRoute = false) {
      if (!Number.isSafeInteger(next) || next <= revision) return false;
      if (
        domain !== null &&
        (!publicHost.test(domain) ||
          domain.length > 253 ||
          isPrivateNetworkHost(domain) ||
          domain.endsWith(".internal"))
      )
        return false;
      revision = next;
      hostname = domain;
      free = managedRoute && domain !== null && managed.test(domain);
      return true;
    },
  };
}
