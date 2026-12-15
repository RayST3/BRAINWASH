import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Player from "./Player.jsx";

const turn = {
  title: "Test",
  scenes: [
    { narration: "First scene", svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
    { narration: "Second scene", svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
  ],
};

describe("silent playback", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("advances scenes without speech and stops at the end", () => {
    const setPlaying = vi.fn();
    render(<Player turn={turn} playing={true} setPlaying={setPlaying} label="Explainer" />);
    expect(screen.getByText("First scene")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("Second scene")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(setPlaying).toHaveBeenCalledWith(false);
  });

  it("does not advance while paused and offers play", () => {
    const setPlaying = vi.fn();
    render(<Player turn={turn} playing={false} setPlaying={setPlaying} label="Explainer" />);
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("First scene")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(setPlaying).toHaveBeenCalledWith(true);
  });
});
