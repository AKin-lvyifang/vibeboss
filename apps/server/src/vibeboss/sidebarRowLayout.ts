import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "@t3tools/shared/VibeBossSidebarRowLayout";
import * as Schema from "effect/Schema";

export const SidebarRowLayout = Schema.Record(Schema.String, Schema.Array(Schema.String));

// MCP rejects unadvertised arguments before any part of the theme change can be applied.
export function withSidebarRowLayout<
  Fields extends Schema.Struct.Fields,
  Layout extends Schema.Constraint,
>(fields: Fields, layout: Layout) {
  return VIBEBOSS_SIDEBAR_ROW_LAYOUT
    ? Schema.Struct({ ...fields, sidebarRowLayout: layout })
    : Schema.Struct(fields);
}
