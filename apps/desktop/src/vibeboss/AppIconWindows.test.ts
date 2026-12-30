import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Electron from "electron";
import { makeWindowsIcon, syncWindowsShortcuts } from "./AppIconWindows.ts";

describe("Windows application icon", () => {
  it.effect("round-trips the seven PNG renditions of a real Windows icon", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = path.join(import.meta.dirname, "../../../../assets/prod/black-windows.ico");
      const original = Buffer.from(yield* fs.readFile(fixture));
      const images = new Map<number, Buffer>();
      for (let i = 0; i < original.readUInt16LE(4); i++) {
        const entry = 6 + 16 * i;
        const offset = original.readUInt32LE(entry + 12);
        const png = original.subarray(offset, offset + original.readUInt32LE(entry + 8));
        const size = original.readUInt8(entry) || 256;
        assert.deepEqual(readImageDimensions(png), { width: size, height: size });
        images.set(size, png);
      }
      assert.deepEqual([...images.keys()], [16, 24, 32, 48, 64, 128, 256]);
      const encoded = makeWindowsIcon((size) => {
        const image = images.get(size);
        assert.isDefined(image);
        return image;
      });
      assert.equal(encoded.readUInt32LE(0), 0x00010000);
      assert.equal(encoded.readUInt16LE(4), 7);
      for (const [index, [size, png]] of [...images].entries()) {
        const entry = 6 + index * 16;
        const offset = encoded.readUInt32LE(entry + 12);
        assert.equal(encoded.readUInt8(entry) || 256, size);
        assert.equal(encoded.readUInt8(entry + 1) || 256, size);
        assert.isTrue(
          encoded.subarray(offset, offset + encoded.readUInt32LE(entry + 8)).equals(png),
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("updates only this installation, keeps a failed link's ICO and restores the exe", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, "icons");
      const desktop = path.join(root, "Desktop");
      const appData = path.join(root, "Roaming");
      const exe = "C:\\Apps\\VibeBoss.exe";
      const menu = path.join(appData, "Microsoft/Windows/Start Menu/Programs/Tools");
      const pinned = path.join(
        appData,
        "Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar",
      );
      const old = path.join(directory, "icon-" + "a".repeat(64) + ".ico");
      const icon = path.join(directory, "icon-" + "b".repeat(64) + ".ico");
      yield* fs.makeDirectory(directory);
      yield* fs.writeFileString(old, "old");
      yield* fs.writeFileString(icon, "new");
      const user = path.join(desktop, "Renamed.lnk");
      const broken = path.join(pinned, "Pinned.lnk");
      const current = path.join(menu, "App.LNK");
      const other = path.join(desktop, "VibeBoss.lnk");
      const links = new Map<string, Electron.ShortcutDetails>([
        [user, { target: exe.toLowerCase(), icon: old }],
        [broken, { target: exe, icon: old }],
        [current, { target: exe, icon, iconIndex: 0 }],
        [other, { target: "D:\\Other\\VibeBoss.exe" }],
      ]);
      for (const link of links.keys()) {
        yield* fs.makeDirectory(path.dirname(link), { recursive: true });
        yield* fs.writeFileString(link, "");
      }
      const writes: string[] = [];
      let fail = true;
      let unreadable = false;
      const sync = (desired: string | null) =>
        syncWindowsShortcuts({
          fs,
          path,
          desktop,
          appData,
          directory,
          exe,
          icon: desired,
          shell: {
            readShortcutLink(link) {
              if (link === broken && unreadable) throw new Error("Cannot read shortcut");
              const details = links.get(link);
              assert.isDefined(details);
              return details;
            },
            writeShortcutLink(link, operation, details) {
              assert.equal(operation, "update");
              writes.push(link);
              if (link === broken && fail) return false;
              links.set(link, details);
              return true;
            },
          },
        });

      yield* sync(icon);
      assert.sameMembers(writes, [user, broken]);
      assert.deepEqual(links.get(user), { target: exe.toLowerCase(), icon, iconIndex: 0 });
      assert.isTrue(yield* fs.exists(old));
      fail = false;
      unreadable = true;
      writes.length = 0;
      yield* sync(icon);
      assert.deepEqual(writes, []);
      assert.isTrue(yield* fs.exists(old));
      unreadable = false;
      writes.length = 0;
      yield* sync(icon);
      assert.deepEqual(writes, [broken]);
      assert.isFalse(yield* fs.exists(old));
      assert.isTrue(yield* fs.exists(icon));

      writes.length = 0;
      yield* sync(null);
      assert.sameMembers(writes, [current, user, broken]);
      for (const link of writes) assert.equal(links.get(link)?.icon, exe);
      assert.isFalse(yield* fs.exists(icon));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
