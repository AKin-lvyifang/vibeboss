import "~/index.css";
import type { ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { FileEditingGlow } from "./FileEditingGlow";

const frame = (child: ReactNode) => (
  <div style={{ position: "relative", width: 480, height: 320 }}>{child}</div>
);
const noticeActive = () =>
  document.querySelector("[data-vb-file-refreshed-notice]")?.getAttribute("data-active");

describe("FileEditingGlow", () => {
  it("says the file was refreshed only when its own edit finishes normally", async () => {
    await using screen = await render(frame(<FileEditingGlow active fileKey="a.xlsx" />));
    expect(noticeActive()).toBe("false");

    await screen.rerender(frame(<FileEditingGlow active={false} completed fileKey="a.xlsx" />));
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("File updated and refreshed");
  });

  it("stays quiet when switching to another file or when the edit is stopped", async () => {
    await using screen = await render(frame(<FileEditingGlow active fileKey="a.txt" />));
    await screen.rerender(frame(<FileEditingGlow active={false} completed fileKey="b.pdf" />));
    expect(noticeActive()).toBe("false");

    await screen.rerender(frame(<FileEditingGlow active fileKey="b.pdf" />));
    await screen.rerender(
      frame(<FileEditingGlow active={false} completed={false} fileKey="b.pdf" />),
    );
    expect(noticeActive()).toBe("false");
  });
});
