// A line-based SCPI client over a raw TCP socket. Knows nothing about SoundBase or about any one instrument.
//
// Replies end with a newline. A reply that starts with an IEEE 488.2 definite-length block ("#<n><len><data>")
// is read by its length instead, so binary trace data is never cut at a stray 0x0a.

import net from 'node:net';

const CONNECT_TIMEOUT_MS = 3_000;

export class ScpiClient {
  #socket = null;
  #buf = Buffer.alloc(0);
  #pending = [];

  constructor({ host, port }) {
    this.host = host;
    this.port = port;
    /** set by the adapter; called when the connection dies unprompted */
    this.onFatal = null;
  }

  async connect() {
    this.#socket = await new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const timer = setTimeout(() => {
        s.destroy();
        reject(new Error(`${this.host}:${this.port} did not accept a connection within 3 s (check the address and the instrument's SCPI port)`));
      }, CONNECT_TIMEOUT_MS);
      s.once('connect', () => { clearTimeout(timer); s.setNoDelay(true); s.setKeepAlive(true, 5_000); resolve(s); });
      s.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
    this.#socket.on('data', (chunk) => { this.#buf = Buffer.concat([this.#buf, chunk]); this.#drain(); });
    const die = (err) => {
      const reason = err ?? new Error(`connection to ${this.host}:${this.port} closed`);
      for (const { reject } of this.#pending.splice(0)) reject(reason);
      this.onFatal?.(reason);
    };
    this.#socket.on('error', die);
    this.#socket.on('close', () => die(null));
  }

  #drain() {
    while (this.#pending.length && this.#buf.length) {
      let end;
      if (this.#buf[0] === 0x23 /* # */ && this.#buf.length >= 2) {
        const n = this.#buf[1] - 0x30;                       // digits in the length
        if (n < 1 || n > 9) end = this.#buf.indexOf(0x0a);  // "#0" or garbage: treat as a line
        else {
          if (this.#buf.length < 2 + n) return;
          const len = Number(this.#buf.subarray(2, 2 + n).toString('ascii'));
          const total = 2 + n + len;
          if (this.#buf.length < total) return;
          const block = this.#buf.subarray(2 + n, total);
          let next = total;
          while (next < this.#buf.length && (this.#buf[next] === 0x0a || this.#buf[next] === 0x0d)) next++;
          this.#buf = this.#buf.subarray(next);
          this.#settle({ block });
          continue;
        }
      } else end = this.#buf.indexOf(0x0a);
      if (end < 0) return;
      const line = this.#buf.subarray(0, end).toString('latin1').trim();
      this.#buf = this.#buf.subarray(end + 1);
      this.#settle({ line });
    }
  }

  #settle(reply) {
    const w = this.#pending.shift();
    clearTimeout(w.timer);
    w.resolve(reply);
  }

  /** Commands with no reply. */
  send(line) {
    if (!this.#socket || this.#socket.destroyed) throw new Error(`not connected to ${this.host}:${this.port}`);
    this.#socket.write(`${line}\n`);
  }

  /** A query. Resolves { line } or, for a definite-length block, { block: Buffer }. */
  ask(line, timeoutMs = 5_000) {
    if (!this.#socket || this.#socket.destroyed) return Promise.reject(new Error(`not connected to ${this.host}:${this.port}`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.#pending.findIndex((p) => p.timer === timer);
        if (i >= 0) this.#pending.splice(i, 1);
        reject(new Error(`no answer to "${line}" within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      this.#pending.push({ resolve, reject, timer });
      this.#socket.write(`${line}\n`);
    });
  }

  /** A query whose answer is text. */
  async query(line, timeoutMs) {
    const r = await this.ask(line, timeoutMs);
    return r.line ?? r.block.toString('latin1').trim();
  }

  close() {
    this.onFatal = null;
    this.#socket?.destroy();
    this.#socket = null;
  }
}

/** Trace numbers from a reply: comma-separated ASCII, a block of ASCII, or a block of little-endian float32. */
export function parseTrace(reply, format) {
  if (format === 'real32') {
    const b = reply.block;
    if (!b) throw new Error('expected a binary block for a REAL,32 trace');
    const out = new Array(b.length >> 2);
    for (let i = 0; i < out.length; i++) out[i] = b.readFloatLE(i * 4);
    return out;
  }
  const text = reply.line ?? reply.block.toString('latin1');
  return text.split(/[,\s]+/).filter((s) => s !== '').map(Number);   // "a,b" and "a, b" (Rigol) alike
}
