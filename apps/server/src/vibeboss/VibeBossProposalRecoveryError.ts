import * as Schema from "effect/Schema";

// The target changed successfully. Its durable intent must survive a failed history or sync write.
export class ProposalWriteIncomplete extends Schema.TaggedError<ProposalWriteIncomplete>()(
  "ProposalWriteIncomplete",
  { cause: Schema.Defect() },
) {}
