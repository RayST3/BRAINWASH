import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import Library from "./Library";

describe("Library AI pipeline indicator", () => {
  it("renders live 4-step pipeline card and per-reel progress when processing or generating", () => {
    const library = {
      title: "Operating Systems",
      status: "generating",
      documents: [{ id: "d1", filename: "book.pdf", kind_type: "text", tokens: 350000, bytes: 2048000 }],
      corpus: { tokens: 350000, bytes: 2048000, sources: 1 },
      topics: [
        { id: "t1", chapter_ref: "Ch. 1", title: "CPU Scheduling", status: "ready", skill: "graph" },
        { id: "t2", chapter_ref: "Ch. 2", title: "Deadlocks", status: "generating", skill: "ps2" },
      ],
    };
    const progress = {
      phase: "reels",
      stage: "Generating reels (1 of 2 ready)...",
      detail: "1 of 2 reels ready",
    };
    const reelStages = {
      t2: { step: "html", stage: "Animating ps2 (24s)..." },
    };

    render(<Library library={library} feed={[]} progress={progress} startedAt={Date.now() - 42_000} reelStages={reelStages} />);
    expect(screen.getAllByText("Generating reels (1 of 2 ready)...").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("1 of 2 reels ready")).toBeTruthy();
    expect(screen.getByText("42s")).toBeTruthy();
    expect(screen.getByText("Ingest")).toBeTruthy();
    expect(screen.getByText("Read Book")).toBeTruthy();
    expect(screen.getByText("Script & TTS")).toBeTruthy();
    expect(screen.getByText("Animate & Verify")).toBeTruthy();
    expect(screen.getAllByText("Animating ps2 (24s)...")).toHaveLength(2);
  });

  it("hosts Contradictions & Gaps and Insights Board tabs in Library and jumps to feed reels", () => {
    const onJump = vi.fn();
    const feed = [
      {
        bundle_id: "b1",
        title: "Nyquist Trap",
        chapter_ref: "Ch. 4",
        faux_comments: [
          {
            kind: "contradiction",
            author: "Prof. Note",
            text: "Slides claim 2f is always safe, textbook notes phase alignment fails.",
            receipts: [{ source: "textbook.pdf", location: "p. 88", quote: "At exactly 2f, sin(0) samples to zero." }],
          },
        ],
      },
    ];
    render(<Library library={{ title: "Signals", status: "ready", documents: [], topics: [] }} feed={feed} onJumpToReel={onJump} />);
    fireEvent.click(screen.getByText("Insights Board (1)"));
    expect(screen.getByText("Slides claim 2f is always safe, textbook notes phase alignment fails.")).toBeTruthy();
    fireEvent.click(screen.getByText("Watch reel →"));
    expect(onJump).toHaveBeenCalledWith("b1");
  });

  it("reveals Watch/Regenerate/Change style on ready reels and lets users pick a style when generating", async () => {
    const onJump = vi.fn();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const genSpy = vi.spyOn(api, "generateTopic").mockResolvedValue({ scheduled: true });
    const moreSpy = vi.spyOn(api, "moreReels").mockResolvedValue({ scheduled: ["t2"] });

    const library = {
      title: "Signals",
      status: "ready",
      documents: [{ id: "d1", filename: "book.pdf", kind_type: "text", tokens: 1000, bytes: 2048 }],
      corpus: { tokens: 1000, bytes: 2048, sources: 1 },
      topics: [
        { id: "t1", chapter_ref: "Ch. 1", title: "Ready Topic", status: "ready", skill: "graph" },
        { id: "t2", chapter_ref: "Ch. 2", title: "Pending Topic", status: "pending", skill: "" },
      ],
    };
    const skills = [
      { id: "graph", label: "Graph" },
      { id: "vox", label: "Vox" },
    ];

    render(<Library library={library} feed={[]} skills={skills} onJumpToReel={onJump} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByText("Ready Topic"));
    expect(screen.getByText("Watch")).toBeTruthy();
    expect(screen.getByText("Regenerate")).toBeTruthy();
    expect(screen.getByText("Change style")).toBeTruthy();

    fireEvent.click(screen.getByText("Watch"));
    expect(onJump).toHaveBeenCalledWith("t1");

    fireEvent.click(screen.getByText("Change style"));
    fireEvent.click(screen.getByText("Vox"));
    expect(genSpy).toHaveBeenCalledWith("t1", "vox");

    fireEvent.click(screen.getByText("Pending Topic"));
    fireEvent.click(screen.getByText("Graph"));
    expect(genSpy).toHaveBeenCalledWith("t2", "graph");

    fireEvent.click(screen.getByText("Generate next 1 (1 left)"));
    fireEvent.click(screen.getByText("Vox"));
    expect(moreSpy).toHaveBeenCalledWith("vox");

    genSpy.mockRestore();
    moreSpy.mockRestore();
  });
});
