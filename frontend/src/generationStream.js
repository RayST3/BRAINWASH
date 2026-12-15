export class HtmlStreamDecoder {
  constructor() {
    this.stack = [];
    this.inString = false;
    this.escape = false;
    this.unicode = null;
    this.pendingHigh = "";
    this.key = "";
    this.kind = "";
    this.scene = null;
  }

  push(chunk) {
    const updates = [];
    const emit = (text) => {
      if (this.kind === "key") {
        this.key += text;
      } else if (this.kind === "html" && text) {
        const last = updates[updates.length - 1];
        if (last && last.scene === this.scene) last.text += text;
        else updates.push({ scene: this.scene, text });
      }
    };
    const append = (text) => {
      for (let i = 0; i < text.length; i++) {
        const char = text[i];
        const code = char.charCodeAt(0);
        if (this.pendingHigh) {
          if (code >= 0xdc00 && code <= 0xdfff) {
            emit(this.pendingHigh + char);
            this.pendingHigh = "";
            continue;
          }
          emit(this.pendingHigh);
          this.pendingHigh = "";
        }
        if (code >= 0xd800 && code <= 0xdbff) this.pendingHigh = char;
        else emit(char);
      }
    };

    for (const char of chunk) {
      if (this.inString) {
        if (this.unicode !== null) {
          this.unicode += char;
          if (this.unicode.length === 4) {
            append(String.fromCharCode(parseInt(this.unicode, 16)));
            this.unicode = null;
          }
        } else if (this.escape) {
          this.escape = false;
          if (char === "u") this.unicode = "";
          else {
            const escapes = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
            append(escapes[char] ?? char);
          }
        } else if (char === "\\") {
          this.escape = true;
        } else if (char === '"') {
          if (this.pendingHigh) {
            emit(this.pendingHigh);
            this.pendingHigh = "";
          }
          this.inString = false;
          if (this.kind === "key") {
            const frame = this.stack[this.stack.length - 1];
            frame.key = this.key;
            frame.expectingKey = false;
          }
          this.kind = "";
        } else {
          append(char);
        }
        continue;
      }
      const parent = this.stack[this.stack.length - 1];
      if (char === '"') {
        this.inString = true;
        this.key = "";
        if (parent?.type === "object" && parent.expectingKey) this.kind = "key";
        else if (parent?.isScene && parent.key === "html") {
          this.kind = "html";
          this.scene = parent.scene;
        } else this.kind = "other";
      } else if (char === "{") {
        const isScene = parent?.type === "array" && parent.isScenes;
        this.stack.push({
          type: "object", expectingKey: true, key: null, isScene,
          scene: isScene ? parent.nextScene++ : null,
        });
      } else if (char === "[") {
        this.stack.push({
          type: "array", isScenes: this.stack.length === 1 && parent?.key === "scenes", nextScene: 0,
        });
      } else if (char === "}" || char === "]") {
        this.stack.pop();
      } else if (char === "," && parent?.type === "object") {
        parent.expectingKey = true;
        parent.key = null;
      }
    }
    return updates;
  }
}

export async function readEventStream(response, onEvent) {
  if (!response.body) throw new Error("The streaming response has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, "")).join("\n");
        if (data) onEvent(JSON.parse(data));
      }
      if (done) {
        if (buffer.trim()) throw new Error("The stream ended with an incomplete event");
        break;
      }
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch (cancelError) {
      throw new Error(`${error.message}; could not close the stream: ${cancelError.message}`);
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}
