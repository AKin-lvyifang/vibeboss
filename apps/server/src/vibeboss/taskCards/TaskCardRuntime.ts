import * as Context from "effect/Context";
import type * as Live from "./TaskCardLive.ts";
export class Runtime extends Context.Service<Runtime, Live.Service>()(
  "t3/vibeboss/taskCards/TaskCardRuntime/Runtime",
) {}
