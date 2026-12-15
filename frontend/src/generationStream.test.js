import { TextDecoder, TextEncoder } from "node:util";
import { expect, it, vi } from "vitest";
import { HtmlStreamDecoder, readEventStream } from "./generationStream.js";

vi.stubGlobal("TextDecoder", TextDecoder);

it("extracts only scene HTML across split JSON escapes and Unicode", () => {
  const first = '<p title="x">Hello \\ world 😀\n</p>';
  const second = "<script>const text = 'html';</script>";
  const response = JSON.stringify({
    title: 'The "html" key is not a scene',
    scenes: [
      { narration: "text", html: first, duration: 5 },
      { duration: 3, html: second, narration: "other" },
    ],
  }).replace("😀", "\\ud83d\\ude00");
  const parser = new HtmlStreamDecoder();
  const scenes = [];
  for (const char of response) {
    for (const { scene, text } of parser.push(char)) scenes[scene] = (scenes[scene] || "") + text;
  }
  expect(scenes).toEqual([first, second]);
});

it("reads fragmented SSE frames and ignores heartbeat comments", async () => {
  const encoder = new TextEncoder();
  const text = ': keepalive\r\n\r\ndata: {"type":"delta","text":"😀"}\n\n' +
    'data: {"type":"complete"}\n\n';
  const bytes = encoder.encode(text);
  let index = 0;
  const reader = {
    read: async () => index < bytes.length
      ? { value: bytes.slice(index, ++index), done: false }
      : { done: true },
    cancel: vi.fn(),
    releaseLock: vi.fn(),
  };
  const events = [];
  await readEventStream({ body: { getReader: () => reader } }, (event) => events.push(event));
  expect(events).toEqual([{ type: "delta", text: "😀" }, { type: "complete" }]);
  expect(reader.releaseLock).toHaveBeenCalled();
});

it("reports an incomplete SSE frame", async () => {
  const encoder = new TextEncoder();
  let first = true;
  const reader = {
    read: async () => first ? (first = false, { value: encoder.encode("data: {"), done: false }) : { done: true },
    cancel: vi.fn(),
    releaseLock: vi.fn(),
  };
  await expect(readEventStream({ body: { getReader: () => reader } }, () => {}))
    .rejects.toThrow("incomplete event");
  expect(reader.cancel).toHaveBeenCalled();
});
