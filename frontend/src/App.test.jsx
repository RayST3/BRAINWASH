import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App.jsx";

const html = "<html><head></head><body><script>window.renderAt = function(t) {};</script></body></html>";
const initial = {
  id: "one", filename: "notes.txt", status: "ready",
  turns: [{ question: null, title: "Main", scenes: [
    { narration: "First scene", html, duration: 10 }, { narration: "Second scene", html, duration: 10 },
  ] }],
};
const answered = { ...initial, turns: [...initial.turns, {
  question: "Why?", title: "Answer", scenes: [{ narration: "Because.", html, duration: 10 }],
}] };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("pauses the explainer for an answer and returns to the same scene", async () => {
  const sounds = [];
  vi.stubGlobal("Audio", class {
    constructor() { this.currentTime = 0; this.duration = 10; sounds.push(this); }
    play() { return Promise.resolve(); }
    pause() {}
    removeAttribute() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (url, options) => ({
    ok: true,
    json: async () => url === "/api/skills" ? [{ id: "graph", label: "Graph" }] : options?.method === "POST" ? answered : [initial],
  })));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /notes.txt/ }));
  const frame = screen.getByTitle("Main explainer animation");
  fireEvent.load(frame);
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  await act(async () => {});
  sounds[0].currentTime = 3.25;
  fireEvent.change(screen.getByLabelText("Ask about this document"), { target: { value: "Why?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask Savant" }));
  await screen.findByText("Because.");
  fireEvent.click(screen.getByRole("button", { name: "Return to explainer" }));
  await waitFor(() => expect(screen.getByText("First scene")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  const questionCall = fetch.mock.calls.find(([, options]) => options?.body?.includes("Why?"));
  expect(JSON.parse(questionCall[1].body)).toEqual({ question: "Why?", turn_index: 0, scene_index: 0, scene_time: 3.25 });
});

it("offers the available skills and sends the selected skill with the file", async () => {
  const uploaded = { id: "new", filename: "notes.txt", status: "ready", turns: [] };
  vi.stubGlobal("fetch", vi.fn(async (url, options) => ({
    ok: true,
    json: async () => url === "/api/skills" ? [{ id: "graph", label: "Graph" }]
      : options?.method === "POST" ? (url === "/api/sessions" ? uploaded : initial) : [],
  })));
  vi.stubGlobal("Audio", class {
    play() { return Promise.resolve(); }
    pause() {}
    removeAttribute() {}
  });
  render(<App />);
  await screen.findByRole("option", { name: "Graph" });
  fireEvent.change(screen.getByLabelText("Animation skill"), { target: { value: "graph" } });
  fireEvent.change(screen.getByLabelText("Additional instructions (optional)"), { target: { value: "Focus on the conclusion." } });
  fireEvent.change(screen.getByLabelText("Document or image"), {
    target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] },
  });
  fireEvent.submit(screen.getByRole("button", { name: "Create explainer" }).closest("form"));
  await waitFor(() => {
    const upload = fetch.mock.calls.find(([url, options]) => url === "/api/sessions" && options?.method === "POST");
    expect(upload[1].body.get("style")).toBe("graph");
    expect(upload[1].body.get("file").name).toBe("notes.txt");
    expect(upload[1].body.get("initial_prompt")).toBe("Focus on the conclusion.");
  });
});
