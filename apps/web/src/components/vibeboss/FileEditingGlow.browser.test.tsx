import "~/index.css";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { FileEditingGlow } from "./FileEditingGlow";

describe("FileEditingGlow", () => {
  it("says the file was refreshed once the agent stops editing it", async () => {
    await using screen = await render(
      <div style={{ position: "relative", width: 480, height: 320 }}>
        <FileEditingGlow active />
      </div>,
    );
    const notice = () => document.querySelector("[data-vb-file-refreshed-notice]");
    expect(notice()?.getAttribute("data-active")).toBe("false");

    await screen.rerender(
      <div style={{ position: "relative", width: 480, height: 320 }}>
        <FileEditingGlow active={false} />
      </div>,
    );
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("File updated and refreshed");
  });
});
