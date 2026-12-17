import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MarkdownText from "./MarkdownText";

describe("MarkdownText", () => {
  it("renders headings, bold, inline code, lists, and tables", () => {
    const sample = [
      "## Key Point",
      "",
      "Use **Nyquist** with `2 * f_max`.",
      "",
      "- First item",
      "- Second *item*",
      "",
      "| Source | Metric |",
      "|---|---|",
      "| Notes | 8 kHz |",
    ].join("\n");

    const { container } = render(<MarkdownText text={sample} />);
    expect(screen.getByText("Key Point").tagName).toBe("H4");
    expect(screen.getByText("Nyquist").tagName).toBe("STRONG");
    expect(screen.getByText("2 * f_max").tagName).toBe("CODE");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.getByText("8 kHz").tagName).toBe("TD");
  });

  it("ignores unsafe javascript links", () => {
    render(<MarkdownText text="Click [bad](javascript:alert(1)) or [ok](https://example.com)." />);
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    const ok = screen.getByRole("link", { name: "ok" });
    expect(ok.getAttribute("href")).toBe("https://example.com");
  });
});
