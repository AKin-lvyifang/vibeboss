import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { errorDisplayMessage } from "../errors/translatable.ts";
import { mapRemoteEnvironmentError } from "../connection/errors.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import {
  layerRemoteHttpClient,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
} from "./http.ts";
import { readPlainHttpUrl } from "@t3tools/shared/url";

import { environmentEndpointUrl } from "../environment/endpoint.ts";

const recordingClient = (requested: Array<string>) =>
  HttpClient.make((request, url) => {
    requested.push(url.toString());
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })));
  });

const metadataClient = (httpClient: HttpClient.HttpClient, httpBaseUrl: string) =>
  makeEnvironmentHttpApiGroupClient(httpBaseUrl, "metadata").pipe(
    Effect.provideService(HttpClient.HttpClient, httpClient),
  );

describe("environment HTTP API clients", () => {
  it.effect("keeps the discovery address and transport cause out of connection messages", () =>
    Effect.gen(function* () {
      for (const fetch of [
        async () => {
          throw new Error("transport detail: https://host.test/.well-known/t3/environment");
        },
        async () => Response.json({ unexpected: true }),
        async () => new Response(null, { status: 530 }),
      ]) {
        const failure = yield* fetchRemoteEnvironmentDescriptor({
          httpBaseUrl: "https://host.test/",
        }).pipe(Effect.provide(layerRemoteHttpClient(fetch)), Effect.flip);
        const notice = mapRemoteEnvironmentError(failure);
        for (const message of [failure.message, notice.message, errorDisplayMessage(notice)]) {
          expect(message).not.toMatch(/host\.test|\/t3\/|transport detail/);
          expect(message).toContain("VibeBoss");
        }
      }
    }),
  );

  it.effect("are reused per HTTP client and origin, and send through their own", () =>
    Effect.gen(function* () {
      const toFirst: Array<string> = [];
      const toSecond: Array<string> = [];
      const first = recordingClient(toFirst);
      const second = recordingClient(toSecond);

      const client = yield* metadataClient(first, "https://a.test/some/path");
      expect(yield* metadataClient(first, "https://a.test/")).toBe(client);

      yield* Effect.ignore((yield* metadataClient(first, "https://b.test/")).descriptor());
      yield* Effect.ignore((yield* metadataClient(second, "https://a.test/")).descriptor());
      expect(toFirst).toEqual(["https://b.test/.well-known/t3/environment"]);
      expect(toSecond).toEqual(["https://a.test/.well-known/t3/environment"]);

      expect(makeEnvironmentHttpApiUrlBuilder("https://a.test/x")).toBe(
        makeEnvironmentHttpApiUrlBuilder("https://a.test/"),
      );
      expect(makeEnvironmentHttpApiUrlBuilder("https://b.test/").metadata.descriptor()).toBe(
        "https://b.test/.well-known/t3/environment",
      );
    }),
  );

  it("reads plain addresses without URL exactly as URL does, and leaves it the rest", () => {
    const plain = [
      "http://100.64.0.7:3773",
      "http://100.64.0.7:80/path",
      "https://machine.tail-net.ts.net:443/",
      "https://machine.ts.net:80?query",
      "https://machine.ts.net:8443#@other",
      "http://localhost:65535/ trailing",
    ];
    for (const value of plain) {
      const { hostname, origin } = new URL(value);
      expect(readPlainHttpUrl(value), value).toEqual({ hostname, origin });
    }
    const special = [
      "http://127.1/",
      "http://010.0.0.1/",
      "http://256.0.0.1/",
      "http://host.0x7f/",
      "http://[::1]:3773/",
      "https://user:secret@host.test/",
      "https://host.test\\path",
      "https://HOST.test/",
      "https://xn--a.test/",
      "https://h\tost.test/",
      " https://host.test/",
      "http://host.test:65536/",
      "http://host.test:0080/",
      "ws://host.test/",
      "not a url",
    ];
    for (const value of special) expect(readPlainHttpUrl(value), value).toBeNull();
  });

  it("puts a path on an address exactly as URL does", () => {
    for (const base of [
      "https://host.test",
      "http://100.64.0.7:3773/base?a=1#b",
      "http://[::1]/",
    ]) {
      for (const pathname of ["/oauth/token", "/.well-known/t3/environment", "/a/../b c/", "x"]) {
        const url = new URL(base);
        url.pathname = pathname;
        url.search = "";
        url.hash = "";
        expect(environmentEndpointUrl(base, pathname)).toBe(url.toString());
      }
    }
  });
});
