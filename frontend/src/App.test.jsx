import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App.jsx";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"></svg>';
const initial = {
  id: "one", filename: "notes.txt", status: "ready",
  turns: [{ question: null, title: "Main", scenes: [
    { narration: "First scene", svg }, { narration: "Second scene", svg },
  ] }],
};
const answered = { ...initial, turns: [...initial.turns, {
  question: "Why?", title: "Answer", scenes: [{ narration: "Because.", svg }],
}] };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("pauses the explainer for an answer and returns to the same scene", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url, options) => ({
    ok: true,
    json: async () => options?.method === "POST" ? answered : [initial],
  })));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /notes.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  fireEvent.change(screen.getByLabelText("Ask about this document"), { target: { value: "Why?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask Savant" }));
  await screen.findByText("Because.");
  fireEvent.click(screen.getByRole("button", { name: "Return to explainer" }));
  await waitFor(() => expect(screen.getByText("First scene")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  expect(fetch.mock.calls.some(([, options]) => options?.body?.includes("Why?"))).toBe(true);
});
