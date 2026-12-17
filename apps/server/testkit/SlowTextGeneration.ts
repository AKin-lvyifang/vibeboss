import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

// Advance only while the generation command is pending. CLI probes have their own shorter deadlines.
export const waitForModel = <A, E, R>(
  request: Effect.Effect<A, E, R>,
  elapsed: "4 minutes" | "11 minutes",
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const delayed = ChildProcessSpawner.make((command) =>
      command._tag === "StandardCommand" &&
      command.args.some((arg) => arg === "exec" || arg === "--json-schema")
        ? Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(finish)),
            Effect.andThen(spawner.spawn(command)),
          )
        : spawner.spawn(command),
    );
    const running = yield* request.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, delayed),
      Effect.ensuring(Deferred.succeed(started, undefined)),
      Effect.result,
      Effect.forkChild,
    );
    yield* Deferred.await(started);
    yield* TestClock.adjust(elapsed);
    yield* Deferred.succeed(finish, undefined);
    return yield* Fiber.join(running);
  });
