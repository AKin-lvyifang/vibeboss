import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Base64Url from "effect/encoding/Base64Url";
import { Command, Flag } from "effect/cli";

const command = Command.make(
  "invite",
  { out: Flag.String("out") },
  Effect.fn("invite.create")(function* ({ out }) {
    const fs = yield* FileSystem.FileSystem;
    const invite = Base64Url.encode(crypto.getRandomValues(new Uint8Array(24)));
    const digest = Base64Url.encode(
      new Uint8Array(
        yield* Effect.promise(() =>
          crypto.subtle.digest("SHA-256", new TextEncoder().encode(invite)),
        ),
      ),
    );
    yield* fs.makeDirectory(out, { mode: 0o700 });
    yield* fs.writeFileString(out + "/invite.txt", invite + "\n", { mode: 0o600, flag: "wx" });
    yield* fs.writeFileString(
      out + "/register.sql",
      "INSERT INTO invites(digest) VALUES ('" + digest + "');\n",
      { mode: 0o600, flag: "wx" },
    );
  }),
);
if (import.meta.main)
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
