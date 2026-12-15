import React from "react";
import { TextDecoder, TextEncoder } from "node:util";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
beforeEach(() => vi.stubGlobal("TextDecoder", TextDecoder));

function streamResponse(session) {
  const data = JSON.stringify({ title: "Preview", scenes: [{ narration: "Test", html, duration: 10 }] });
  const events = [
    { type: "status", stage: "reasoning" },
    { type: "delta", text: data.slice(0, 30) },
    { type: "delta", text: data.slice(30) },
    { type: "complete", session },
  ];
  const bytes = new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  let sent = false;
  return {
    ok: true, body: { getReader: () => ({
      read: async () => sent ? { done: true } : (sent = true, { done: false, value: bytes }),
      cancel: async () => {}, releaseLock: () => {},
    }) },
  };
}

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
  vi.stubGlobal("fetch", vi.fn(async (url, options) => url.endsWith("/generate/stream")
    ? streamResponse(answered)
    : { ok: true, json: async () => url === "/api/skills" ? [{ id: "graph", label: "Graph" }] : [initial] }));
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
  expect(screen.getByText(html).textContent).toBe(html);
});

it("offers the available skills and sends the selected skill with the file", async () => {
  const uploaded = { id: "new", filename: "notes.txt", status: "ready", turns: [] };
  vi.stubGlobal("fetch", vi.fn(async (url, options) => url.endsWith("/generate/stream")
    ? streamResponse(initial)
    : { ok: true, json: async () => url === "/api/skills" ? [{ id: "graph", label: "Graph" }]
      : options?.method === "POST" ? uploaded : [] }));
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
    const upload = fetch.mock.calls.find(([url, options]) => url.startsWith("/api/sessions?") && options?.method === "POST");
    expect(upload[1].body.get("style")).toBe("graph");
    expect(upload[1].body.get("file").name).toBe("notes.txt");
    expect(upload[1].body.get("initial_prompt")).toBe("Focus on the conclusion.");
  });
});

it("shows partial HTML while streaming and keeps it visible after an error", async () => {
  const encoder = new TextEncoder();
  let finish;
  let readCount = 0;
  const reader = {
    read: () => {
      if (readCount++ === 0) {
        const event = { type: "delta", text: '{"title":"Test","scenes":[{"html":"<p>partial</p>' };
        return Promise.resolve({ value: encoder.encode(`data: ${JSON.stringify(event)}\n\n`), done: false });
      }
      return new Promise((resolve) => { finish = resolve; });
    },
    cancel: async () => {}, releaseLock: () => {},
  };
  vi.stubGlobal("Audio", class {
    play() { return Promise.resolve(); }
    pause() {}
    removeAttribute() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    if (url.endsWith("/generate/stream")) return { ok: true, body: { getReader: () => reader } };
    if (url === "/api/skills") return { ok: true, json: async () => [] };
    if (url === "/api/sessions/one") return { ok: true, json: async () => initial };
    return { ok: true, json: async () => [initial] };
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /notes.txt/ }));
  fireEvent.change(screen.getByLabelText("Ask about this document"), { target: { value: "Why?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask Savant" }));
  await screen.findByText("<p>partial</p>");
  expect(screen.getByText("Savant is generating the explanation...")).toBeTruthy();
  await act(async () => finish({
    value: encoder.encode(`data: ${JSON.stringify({ type: "error", message: "Connection lost" })}\n\n`),
    done: false,
  }));
  expect((await screen.findByRole("alert")).textContent).toContain("Connection lost");
  expect(screen.getByText("<p>partial</p>")).toBeTruthy();
  expect(screen.getByLabelText("Ask about this document").value).toBe("Why?");
});

it("lists chapters and generates only the selected chapter", async () => {
  const outlined = { id: "book", filename: "book.txt", status: "ready", turns: [], chapters: [
    { title: "Beginning", scope: "Start" }, { title: "Ending", scope: "End" },
  ] };
  outlined.turns = [{ ...initial.turns[0], chapter_index: 0 }];
  const generated = { ...outlined, turns: [...outlined.turns, { ...initial.turns[0], chapter_index: 1 }] };
  const chapterAnswer = { ...generated, turns: [...generated.turns, {
    question: "Why?", chapter_index: 1, title: "Answer",
    scenes: [{ narration: "Because.", html, duration: 10 }],
  }] };
  vi.stubGlobal("Audio", class {
    play() { return Promise.resolve(); }
    pause() {}
    removeAttribute() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (url.endsWith("/generate/stream")) return streamResponse(JSON.parse(options.body).question ? chapterAnswer : generated);
    if (url === "/api/skills") return { ok: true, json: async () => [] };
    return { ok: true, json: async () => [outlined] };
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /book.txt/ }));
  expect(screen.getByRole("button", { name: /1\. Beginning/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /2\. Ending/ }));
  await screen.findByTitle("Chapter explainer animation");
  const calls = fetch.mock.calls.filter(([url]) => url.endsWith("/generate/stream"));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0][1].body)).toEqual({ chapter_index: 1 });
  expect(screen.getByRole("button", { name: /2\. Ending/ }).textContent).toContain("Ready to play");
  fireEvent.change(screen.getByLabelText("Ask about this document"), { target: { value: "Why?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask Savant" }));
  await screen.findByText("Because.");
  const questionCall = fetch.mock.calls.filter(([url]) => url.endsWith("/generate/stream"))[1];
  expect(JSON.parse(questionCall[1].body)).toMatchObject({ question: "Why?", turn_index: 1 });
});

it("creates a chapter outline after upload without generating an animation", async () => {
  const uploaded = { id: "book", filename: "book.txt", status: "processing", turns: [], chapters: null };
  const outlined = { ...uploaded, status: "ready", chapters: [{ title: "Opening", scope: "Start" }] };
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (url.endsWith("/chapters/stream")) return streamResponse(outlined);
    if (url === "/api/skills") return { ok: true, json: async () => [{ id: "graph", label: "Graph" }] };
    if (options?.method === "POST") return { ok: true, json: async () => uploaded };
    return { ok: true, json: async () => [] };
  }));
  render(<App />);
  await screen.findByRole("option", { name: "Graph" });
  fireEvent.change(screen.getByLabelText("Animation skill"), { target: { value: "graph" } });
  fireEvent.change(screen.getByLabelText("Document or image"), {
    target: { files: [new File(["book"], "book.txt", { type: "text/plain" })] },
  });
  fireEvent.submit(screen.getByRole("button", { name: "Create explainer" }).closest("form"));
  await screen.findByRole("button", { name: /1\. Opening/ });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/chapters/stream"))).toHaveLength(1);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/generate/stream"))).toHaveLength(0);
});

it("renders the Living Canvas narrator rig, citations, and cross-chapter toggle", async () => {
  const richSession = {
    id: "rich",
    filename: "spec.md",
    style: "diagram",
    status: "ready",
    turns: [{
      question: null,
      title: "Architecture",
      usage: { input_tokens: 120000, cached_tokens: 108000, output_tokens: 900, reasoning_tokens: 400 },
      connections: [{ from_label: "Ingest", to_label: "Render", relation: "feeds timeline" }],
      scenes: [{
        narration: "How ingestion feeds rendering.",
        html,
        duration: 12,
        citations: [{ label: "Ingest Spec", excerpt: "Parse sections.", location: "L1-L10" }],
      }],
    }],
  };
  vi.stubGlobal("Audio", class {
    play() { return Promise.resolve(); }
    pause() {}
    removeAttribute() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (url) => ({
    ok: true,
    json: async () => url === "/api/skills"
      ? [{ id: "diagram", label: "Diagram" }]
      : url.endsWith("/source")
        ? { available: true, kind: "text", filename: "spec.md", size_bytes: 512, sections: [{ index: 0, title: "Ingest Spec", start_line: 1, end_line: 10, preview: "Parse sections." }] }
        : [richSession],
  })));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /spec\.md/ }));
  expect(await screen.findByText(/120\.0K tokens • 90% cached/)).toBeTruthy();
  expect(document.getElementById("narrator-rig")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show cross-chapter connections" }));
  expect(document.getElementById("cross-chapter-overlay")).toBeTruthy();
});

it("ingests a GitHub repository URL with search query", async () => {
  const uploaded = { id: "gh1", filename: "owner-repo.md", status: "processing", turns: [], chapters: null };
  const outlined = { ...uploaded, status: "ready", chapters: [{ title: "Architecture", scope: "Core" }] };
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (url.endsWith("/chapters/stream")) return streamResponse(outlined);
    if (url === "/api/skills") return { ok: true, json: async () => [{ id: "graph", label: "Graph" }] };
    if (url.startsWith("/api/sessions/ingest-url")) return { ok: true, json: async () => uploaded };
    return { ok: true, json: async () => [] };
  }));
  render(<App />);
  await screen.findByRole("option", { name: "Graph" });
  fireEvent.click(screen.getByRole("button", { name: "GitHub Repo / Blog URL" }));
  fireEvent.change(screen.getByLabelText("GitHub repository or article URL"), {
    target: { value: "https://github.com/owner/repo" },
  });
  fireEvent.change(screen.getByLabelText("Repository search / topic filter (optional)"), {
    target: { value: "routing" },
  });
  fireEvent.change(screen.getByLabelText("Animation skill"), { target: { value: "graph" } });
  fireEvent.submit(screen.getByRole("button", { name: "Create explainer" }).closest("form"));
  await screen.findByRole("button", { name: /1\. Architecture/ });
  const ingestCall = fetch.mock.calls.find(([url]) => url.startsWith("/api/sessions/ingest-url"));
  expect(JSON.parse(ingestCall[1].body)).toMatchObject({
    url: "https://github.com/owner/repo",
    style: "graph",
    search_query: "routing",
  });
});

it("sends fast: true when Turbo Graph mode is enabled", async () => {
  const outlined = { id: "book", filename: "book.txt", status: "ready", turns: [], chapters: [
    { title: "One", scope: "Start" },
  ] };
  const generated = { ...outlined, turns: [{ ...initial.turns[0], chapter_index: 0 }] };
  vi.stubGlobal("Audio", class {
    play() { return Promise.resolve(); }
    pause() {}
    removeAttribute() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    if (url.endsWith("/generate/stream")) return streamResponse(generated);
    if (url === "/api/skills") return { ok: true, json: async () => [] };
    return { ok: true, json: async () => [outlined] };
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /book\.txt/ }));
  fireEvent.click(screen.getByRole("button", { name: /Turbo Graph/ }));
  fireEvent.click(screen.getByRole("button", { name: /1\. One/ }));
  await screen.findByTitle("Chapter explainer animation");
  const genCall = fetch.mock.calls.find(([url]) => url.endsWith("/generate/stream"));
  expect(JSON.parse(genCall[1].body)).toEqual({ chapter_index: 0, fast: true });
});
