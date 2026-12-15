import React, { createRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Player from "./Player.jsx";

const html = "<html><head></head><body><script>window.renderAt = function(t) {};</script></body></html>";
const turn = {
  title: "Test",
  scenes: [
    { narration: "First scene", html, duration: 10 },
    { narration: "Second scene", html, duration: 10 },
  ],
};

let sounds;
function Wrapper({ playerRef }) {
  const [playing, setPlaying] = useState(false);
  return <Player ref={playerRef} sessionId="one" turnIndex={0} turn={turn} playing={playing} setPlaying={setPlaying} label="Explainer" />;
}

function frameReady() {
  fireEvent.load(screen.getByTitle("Explainer animation"));
}

describe("HTML and Kokoro playback", () => {
  beforeEach(() => {
    sounds = [];
    vi.stubGlobal("Audio", class {
      constructor(url) {
        this.url = url;
        this.currentTime = 0;
        this.duration = 20;
        this.pause = vi.fn();
        this.play = vi.fn(() => Promise.resolve());
        this.load = vi.fn();
        this.removeAttribute = vi.fn();
        sounds.push(this);
      }
    });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("plays audio and preserves the exact scene position when paused", async () => {
    const ref = createRef();
    render(<Wrapper playerRef={ref} />);
    const frame = screen.getByTitle("Explainer animation");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.srcdoc).toBe(html);
    frameReady();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await act(async () => {});
    expect(sounds[0].url).toBe("/api/sessions/one/turns/0/scenes/0/audio");
    expect(sounds[0].play).toHaveBeenCalled();
    sounds[0].currentTime = 9;
    let position;
    act(() => { position = ref.current.pause(); });
    expect(position).toEqual({ scene_index: 0, scene_time: 4.5 });
    expect(sounds[0].pause).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await act(async () => {});
    act(() => sounds[0].onended());
    expect(screen.getByText("Second scene")).toBeTruthy();
    frameReady();
    await act(async () => {});
    act(() => sounds[1].onended());
    expect(screen.getByTitle("Explainer animation")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.getByText("First scene")).toBeTruthy();
  });

  it("shows a narration failure and offers silent captioned playback", async () => {
    vi.useFakeTimers();
    const ref = createRef();
    render(<Wrapper playerRef={ref} />);
    frameReady();
    sounds[0].play.mockRejectedValue(new Error("unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toContain("Kokoro");
    fireEvent.click(screen.getByRole("button", { name: "Play silently" }));
    act(() => vi.advanceTimersByTime(3500));
    let position;
    act(() => { position = ref.current.pause(); });
    expect(position.scene_time).toBeCloseTo(3.5);
    act(() => vi.advanceTimersByTime(5000));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => vi.advanceTimersByTime(6600));
    expect(screen.getByText("Second scene")).toBeTruthy();
  });

});
