// MQTT 3.1.1 over a WebSocket: what DLWAY needs to listen to a topic on a broker and to publish an answer back, and no more. A browser cannot open the plain TCP port a broker usually listens
// on, so the broker must offer MQTT over WebSocket (Mosquitto: `listener 9001` with `protocol websockets`; HiveMQ and EMQX offer it on their own). Subscriptions ask for quality of service 0:
// a live signal is of use now, and a reading sent again late would only land at the wrong time.

import { websocketProblem } from "./records";

export interface MqttOptions {
  url: string;
  /** The topic filter to listen to; + and # are allowed. */
  topic: string;
  username?: string;
  password?: string;
  /** Where answers are published, for sending back. */
  publishTopic?: string;
  clientId?: string;
  /** Seconds between pings. */
  keepAliveSeconds?: number;
}

export function mqttProblem(options: Pick<MqttOptions, "url" | "topic" | "publishTopic" | "password" | "username">): string | null {
  const address = websocketProblem(options.url.trim());
  if (address) return address;
  const topic = options.topic.trim();
  if (!topic) return "Give the topic to listen to, such as sensors/board1.";
  const levels = topic.split("/");
  if (levels.some((level, i) => (level.includes("#") && (level !== "#" || i !== levels.length - 1)) || (level.includes("+") && level !== "+"))) return "In a topic, + stands for one whole level and # only for the whole rest at the end (sensors/+/data, sensors/#).";
  if (options.publishTopic && /[+#]/.test(options.publishTopic)) return "The topic to send answers to cannot hold + or #.";
  if (options.password && !options.username) return "A password needs a user name.";
  return null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A length-prefixed UTF-8 string. */
function utf(text: string): Uint8Array {
  const bytes = encoder.encode(text);
  if (bytes.length > 65_535) throw new Error("This text is too long for MQTT.");
  return concat([new Uint8Array([bytes.length >> 8, bytes.length & 0xff]), bytes]);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function packet(type: number, flags: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const length: number[] = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    length.push(byte);
  } while (n > 0);
  return concat([new Uint8Array([(type << 4) | flags, ...length]), body]);
}

export const PACKET = { connect: 1, connack: 2, publish: 3, puback: 4, pubrec: 5, pubrel: 6, pubcomp: 7, subscribe: 8, suback: 9, pingreq: 12, pingresp: 13, disconnect: 14 } as const;

export function connectPacket(options: { clientId: string; username?: string; password?: string; keepAliveSeconds: number }): Uint8Array {
  const flags = 0x02 | (options.username ? 0x80 : 0) | (options.username && options.password ? 0x40 : 0); // 0x02: a clean session
  return packet(
    PACKET.connect,
    0,
    concat([utf("MQTT"), new Uint8Array([4, flags, options.keepAliveSeconds >> 8, options.keepAliveSeconds & 0xff]), utf(options.clientId), ...(options.username ? [utf(options.username)] : []), ...(options.username && options.password ? [utf(options.password)] : [])]),
  );
}

export const subscribePacket = (packetId: number, topic: string): Uint8Array => packet(PACKET.subscribe, 0x02, concat([new Uint8Array([packetId >> 8, packetId & 0xff]), utf(topic), new Uint8Array([0])]));
export const publishPacket = (topic: string, payload: Uint8Array): Uint8Array => packet(PACKET.publish, 0, concat([utf(topic), payload]));

export interface MqttPacket {
  type: number;
  flags: number;
  body: Uint8Array;
}

/** Cuts the bytes of a connection into packets: one WebSocket message may hold several, or part of one. */
export class PacketReader {
  private pending: Uint8Array = new Uint8Array(0);

  constructor(private readonly maxBytes = 1 << 20) {}

  push(bytes: Uint8Array): MqttPacket[] {
    this.pending = this.pending.length ? concat([this.pending, bytes]) : bytes.slice();
    const out: MqttPacket[] = [];
    for (;;) {
      if (this.pending.length < 2) return out;
      let length = 0;
      let multiplier = 1;
      let at = 1;
      for (;;) {
        if (at >= this.pending.length) return out;
        const byte = this.pending[at++];
        length += (byte & 127) * multiplier;
        if ((byte & 128) === 0) break;
        multiplier *= 128;
        if (at > 4) throw new Error("The broker sent a packet with a malformed length.");
      }
      if (length > this.maxBytes) throw new Error(`The broker sent a message of ${length.toLocaleString()} bytes; DLWAY reads messages up to ${this.maxBytes.toLocaleString()}.`);
      if (this.pending.length < at + length) return out;
      out.push({ type: this.pending[0] >> 4, flags: this.pending[0] & 0x0f, body: this.pending.slice(at, at + length) });
      this.pending = this.pending.slice(at + length);
    }
  }
}

export function readPublish(p: MqttPacket): { topic: string; payload: Uint8Array; qos: number; packetId: number | null } {
  const qos = (p.flags >> 1) & 3;
  const topicLength = (p.body[0] << 8) | p.body[1];
  const topic = decoder.decode(p.body.subarray(2, 2 + topicLength));
  let at = 2 + topicLength;
  let packetId: number | null = null;
  if (qos > 0) {
    packetId = (p.body[at] << 8) | p.body[at + 1];
    at += 2;
  }
  return { topic, payload: p.body.subarray(at), qos, packetId };
}

const REFUSED: Record<number, string> = {
  1: "The broker does not speak MQTT 3.1.1.",
  2: "The broker refused this client's identifier.",
  3: "The broker is not available.",
  4: "The user name or password is wrong.",
  5: "The broker does not allow this connection. It may need a user name and password.",
};

/** What the client needs of a socket (a browser WebSocket, or a stand-in in a test). */
export interface SocketLike {
  binaryType: string;
  send(data: ArrayBufferView | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

let socketFactory: ((url: string, protocols: string[]) => SocketLike) | null = null;
/** For tests: stand in for the browser's WebSocket. */
export function setMqttSocketFactoryForTests(factory: ((url: string, protocols: string[]) => SocketLike) | null): void {
  socketFactory = factory;
}

export type MqttEnd = { reason: "closed" } | { reason: "disconnected"; message: string };

export interface MqttClient {
  /** Messages of the topic, in order, including any that came in before this was called. Resolves with why the connection ended. */
  listen(onMessage: (payload: Uint8Array, topic: string, arrivalMs: number) => void): Promise<MqttEnd>;
  publish(topic: string, payload: Uint8Array | string): void;
  close(): void;
}

/** Connects to the broker and subscribes. Rejects with a plain sentence when either is refused. */
export async function connectMqtt(options: MqttOptions, timeoutMs = 15_000): Promise<MqttClient> {
  const problem = mqttProblem(options);
  if (problem) throw new Error(problem);
  const keepAlive = options.keepAliveSeconds ?? 60;
  const url = options.url.trim();
  const socket: SocketLike = socketFactory ? socketFactory(url, ["mqtt"]) : (new WebSocket(url, ["mqtt"]) as unknown as SocketLike);
  socket.binaryType = "arraybuffer";
  const reader = new PacketReader();
  const early: { payload: Uint8Array; topic: string; at: number }[] = [];
  let deliver: ((payload: Uint8Array, topic: string, arrivalMs: number) => void) | null = null;
  let ended: MqttEnd | null = null;
  let waiting: ((end: MqttEnd) => void) | null = null;
  let closing = false;
  let pinger: ReturnType<typeof setInterval> | null = null;
  let heard = Date.now();

  const finish = (end: MqttEnd) => {
    if (ended) return;
    ended = closing ? { reason: "closed" } : end;
    if (pinger !== null) clearInterval(pinger);
    pinger = null;
    waiting?.(ended);
  };
  const send = (bytes: Uint8Array) => {
    if (!ended) socket.send(bytes);
  };
  const drop = (message: string) => {
    finish({ reason: "disconnected", message });
    socket.close();
  };

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (message: string) => {
      if (settled) return finish({ reason: "disconnected", message });
      settled = true;
      clearTimeout(timer);
      closing = true;
      socket.close();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail("The broker did not answer. Check the address (MQTT over WebSocket, often port 8083, 8884 or 9001) and that it allows this site."), timeoutMs);
    socket.onopen = () => socket.send(connectPacket({ clientId: options.clientId ?? `dlway-${Math.random().toString(36).slice(2, 10)}`, username: options.username || undefined, password: options.password || undefined, keepAliveSeconds: keepAlive }));
    socket.onerror = () => fail("The connection to the broker failed. Check the address and that the broker offers MQTT over WebSocket.");
    socket.onclose = (event) => fail(`The broker closed the connection${event.code ? ` (code ${event.code})` : ""}. The samples recorded so far are kept.`);
    socket.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer) && !ArrayBuffer.isView(event.data)) return;
      const data = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : new Uint8Array((event.data as ArrayBufferView).buffer, (event.data as ArrayBufferView).byteOffset, (event.data as ArrayBufferView).byteLength);
      heard = Date.now();
      let packets: MqttPacket[];
      try {
        packets = reader.push(data);
      } catch (error) {
        return settled ? drop(error instanceof Error ? error.message : String(error)) : fail(error instanceof Error ? error.message : String(error));
      }
      for (const p of packets) {
        if (p.type === PACKET.connack) {
          const code = p.body[1];
          if (code !== 0) return fail(REFUSED[code] ?? `The broker refused the connection (code ${code}).`);
          socket.send(subscribePacket(1, options.topic.trim()));
        } else if (p.type === PACKET.suback) {
          if (p.body[2] === 0x80) return fail(`The broker does not allow listening to "${options.topic.trim()}".`);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        } else if (p.type === PACKET.publish) {
          const message = readPublish(p);
          // Asked for quality 0; a broker that sends more is answered so it does not send again.
          if (message.qos === 1 && message.packetId !== null) send(packet(PACKET.puback, 0, new Uint8Array([message.packetId >> 8, message.packetId & 0xff])));
          if (message.qos === 2 && message.packetId !== null) send(packet(PACKET.pubrec, 0, new Uint8Array([message.packetId >> 8, message.packetId & 0xff])));
          if (deliver) deliver(message.payload, message.topic, Date.now());
          else if (early.length < 10_000) early.push({ payload: message.payload.slice(), topic: message.topic, at: Date.now() });
        } else if (p.type === PACKET.pubrel) send(packet(PACKET.pubcomp, 0, p.body.slice(0, 2)));
      }
    };
  });

  pinger = setInterval(() => {
    // Nothing at all for two ping rounds: the line is dead even if the socket has not noticed.
    if (Date.now() - heard > keepAlive * 1500) return drop("The broker stopped answering. The samples recorded so far are kept.");
    send(packet(PACKET.pingreq, 0));
  }, (keepAlive * 1000) / 2);

  return {
    listen(onMessage) {
      deliver = onMessage;
      for (const m of early.splice(0)) onMessage(m.payload, m.topic, m.at);
      return ended ? Promise.resolve(ended) : new Promise<MqttEnd>((resolve) => void (waiting = resolve));
    },
    publish(topic, payload) {
      if (ended) throw new Error("The broker connection is closed.");
      send(publishPacket(topic, typeof payload === "string" ? encoder.encode(payload) : payload));
    },
    close() {
      if (ended) return;
      closing = true;
      send(packet(PACKET.disconnect, 0));
      finish({ reason: "closed" });
      socket.close();
    },
  };
}
