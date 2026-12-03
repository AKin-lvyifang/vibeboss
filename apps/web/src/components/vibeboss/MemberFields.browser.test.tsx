import type { ServerProviderModel } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { MemberLevelSelect } from "./MemberFields";

const sol = {
  slug: "gpt-6.2-sol",
  name: "GPT-6.2-Sol",
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "high", label: "High" },
          { id: "xhigh", label: "Extra High" },
        ],
      },
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        options: [
          { id: "default", label: "Standard" },
          { id: "priority", label: "Fast" },
        ],
      },
    ],
  },
} as unknown as ServerProviderModel;

function Harness(props: { onChange: (next: { effort: string; speed?: string }) => void }) {
  const [value, setValue] = useState<{ effort: string; speed?: string }>({ effort: "xhigh" });
  return (
    <div style={{ width: 160 }}>
      <MemberLevelSelect
        model={sol}
        effort={value.effort}
        speed={value.speed}
        onChange={(next) => {
          const saved = next.speed === undefined ? { effort: next.effort } : next;
          setValue(saved);
          props.onChange(saved);
        }}
      />
    </div>
  );
}

describe("MemberLevelSelect", () => {
  it("picks fast next to the effort and keeps the effort", async () => {
    const onChange = vi.fn();
    await using _screen = await render(<Harness onChange={onChange} />);

    await userEvent.click(page.getByRole("button", { name: "Effort" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Fast" }));
    expect(onChange).toHaveBeenLastCalledWith({ effort: "xhigh", speed: "priority" });

    await userEvent.click(page.getByRole("button", { name: "Effort" }));
    await expect.element(page.getByRole("menuitemradio", { name: "Fast" })).toBeChecked();
    await userEvent.click(page.getByRole("menuitemradio", { name: "High", exact: true }));
    expect(onChange).toHaveBeenLastCalledWith({ effort: "high", speed: "priority" });

    await userEvent.click(page.getByRole("button", { name: "Effort" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Standard" }));
    expect(onChange).toHaveBeenLastCalledWith({ effort: "high" });
  });
});
