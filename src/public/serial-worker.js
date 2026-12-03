// Reads a USB serial port off the page's thread. A recording at a few thousand lines a second asks a lot of the page that also draws the plot, and a busy page is late to take the bytes the port has
// buffered, so lines arrive bunched and the timing of the samples suffers. Here the bytes are taken the moment they come, stamped with the time they arrived, and handed to the page as they are.
//
// The page asks for the port with the permission prompt (that needs a click, and only a page can show it); this worker finds the same port among the ports this site has been allowed and opens it.
// A SerialPort cannot be handed across, so the page sends what identifies it: its USB ids, and which of several boards with those ids it is. If this browser has no serial API in a worker, or does
// not list that port here, the worker says so BEFORE opening anything, and the page reads the port itself as it always could.
//
// Messages from the page:  { type: "open", vendorId, productId, index, settings }  { type: "write", id, data }  { type: "signals", id, signals }  { type: "close" }
// Messages to the page:    { type: "opened" } | { type: "unsupported", reason } | { type: "not-found" } | { type: "open-error", name, message }
//                          { type: "bytes", buffer, at }  { type: "end", reason: "closed" | "disconnected", message }  { type: "done", id, error? }  { type: "closed" }

let port = null;
let reader = null;
let closing = false;
let unplugged = false;
let ended = false;

const RECOVERABLE = ["BreakError", "FramingError", "ParityError", "BufferOverrunError"];

function end(reason, message) {
  if (ended) return;
  ended = true;
  self.postMessage({ type: "end", reason, message: message || "" });
}

function describe(error) {
  return { name: (error && error.name) || "", message: (error && error.message) || String(error) };
}

async function readLoop() {
  try {
    while (port && port.readable && !closing && !unplugged) {
      reader = port.readable.getReader();
      try {
        for (;;) {
          const result = await reader.read();
          if (result.done) break;
          const value = result.value;
          if (value && value.byteLength) {
            // The chunk is copied so its own memory can be handed over, not shared.
            const copy = value.slice();
            self.postMessage({ type: "bytes", buffer: copy.buffer, at: Date.now() }, [copy.buffer]);
          }
        }
      } catch (error) {
        // Framing and overrun errors leave the port readable: carry on with a fresh reader. Anything else ends the recording.
        if (!RECOVERABLE.includes(error && error.name)) {
          if (closing) return end("closed");
          return end("disconnected", (error && error.message) || "The device stopped sending.");
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* already released */
        }
        reader = null;
      }
    }
    if (closing) end("closed");
    else if (unplugged) end("disconnected", "The board was unplugged. The samples recorded so far are kept.");
    else end("disconnected", "The port closed.");
  } catch (error) {
    end("disconnected", (error && error.message) || "The device stopped sending.");
  }
}

async function open(message) {
  const serial = self.navigator && self.navigator.serial;
  if (!serial) return self.postMessage({ type: "unsupported", reason: "This browser has no serial API in a worker." });
  let found = null;
  try {
    const ports = await serial.getPorts();
    const same = ports.filter((p) => {
      const info = p.getInfo();
      return info.usbVendorId === message.vendorId && info.usbProductId === message.productId;
    });
    found = same[message.index] || null;
  } catch (error) {
    return self.postMessage({ type: "unsupported", reason: (error && error.message) || "The ports could not be listed in a worker." });
  }
  if (!found) return self.postMessage({ type: "not-found" });
  port = found;
  try {
    await port.open(message.settings);
  } catch (error) {
    port = null;
    return self.postMessage({ type: "open-error", ...describe(error) });
  }
  serial.addEventListener("disconnect", (event) => {
    const target = event && event.target;
    if (target === port || target === undefined || target === null || target === serial) {
      unplugged = true;
      if (reader) reader.cancel().catch(() => {});
    }
  });
  self.postMessage({ type: "opened" });
  readLoop();
}

async function write(message) {
  try {
    if (!port || !port.writable) throw new Error("This port cannot be written to right now.");
    const writer = port.writable.getWriter();
    try {
      await writer.write(typeof message.data === "string" ? new TextEncoder().encode(message.data) : new Uint8Array(message.data));
    } finally {
      writer.releaseLock();
    }
    self.postMessage({ type: "done", id: message.id });
  } catch (error) {
    self.postMessage({ type: "done", id: message.id, error: (error && error.message) || String(error) });
  }
}

async function signals(message) {
  try {
    if (!port || !port.setSignals) throw new Error("This browser cannot set the DTR and RTS lines.");
    await port.setSignals(message.signals);
    self.postMessage({ type: "done", id: message.id });
  } catch (error) {
    self.postMessage({ type: "done", id: message.id, error: (error && error.message) || String(error) });
  }
}

async function close() {
  closing = true;
  if (reader) await reader.cancel().catch(() => {});
  // The read loop releases its lock when it ends; closing must wait for that.
  for (let i = 0; i < 50 && reader; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  if (port) await port.close().catch(() => {});
  port = null;
  self.postMessage({ type: "closed" });
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type === "open") void open(message);
  else if (message.type === "write") void write(message);
  else if (message.type === "signals") void signals(message);
  else if (message.type === "close") void close();
};
