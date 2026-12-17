import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as ProcessRunner from "../../processRunner.ts";

// Query all displays so a closed laptop with an active external display can still run.
const displayCounts = `
ObjC.import("AppKit");
$.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
ObjC.import("CoreGraphics");
const online = Ref(), active = Ref();
const o = $.CGGetOnlineDisplayList(0, null, online);
const a = $.CGGetActiveDisplayList(0, null, active);
o === 0 && a === 0 ? online[0] + " " + active[0] : "unknown";
`;

/** Skip only a confirmed DarkWake or sleeping displays. Both probes share one deadline. */
export const isAwake = Effect.fn("TodayWake.isAwake")(
  function* () {
    if ((yield* HostProcess.Platform) !== "darwin") return true;
    const runner = yield* ProcessRunner.ProcessRunner;
    const power = yield* runner.run({ command: "/usr/bin/pmset", args: ["-g", "systemstate"] });
    if (power.code !== 0) return true;
    const caps = /^Current System Capabilities are: (.+)$/m
      .exec(power.stdout)?.[1]
      ?.trim()
      .split(/\s+/);
    if (!caps?.includes("CPU")) return true;
    if (caps.every((cap) => cap === "CPU" || cap === "Network")) return false;
    if (!caps.includes("Graphics") && !caps.includes("Audio")) return true;

    const displays = yield* runner.run({
      command: "/usr/bin/osascript",
      args: ["-l", "JavaScript", "-e", displayCounts],
    });
    return displays.code !== 0 || !/^[1-9]\d* 0$/.test(displays.stdout.trim());
  },
  // Time out the wait, not the probe's finalizers. A deadline or caller cancellation
  // interrupts the detached probe and lets ProcessRunner finish releasing its child.
  (probe) =>
    Effect.acquireUseRelease(
      Effect.forkDetach(probe),
      (fiber) => Fiber.join(fiber).pipe(Effect.timeout("800 millis")),
      (fiber, exit) =>
        Exit.isFailure(exit)
          ? Effect.forkDetach(Fiber.interrupt(fiber)).pipe(Effect.asVoid)
          : Effect.void,
    ),
  Effect.orElseSucceed(() => true),
);
