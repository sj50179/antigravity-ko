import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import net from 'node:net';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Minimal, zero-dependency RFC 6455 WebSocket + CDP JSON-RPC client over loopback TCP.
 */
export class CdpClient extends EventEmitter {
  constructor() {
    super();
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = null;
    this.nextId = 1;
    this.pending = new Map();
    this.connected = false;
    this.closing = false;
  }

  /**
   * Connect to a CDP WebSocket URL (e.g. ws://127.0.0.1:9222/devtools/browser/...).
   * @param {string} wsUrl
   * @param {{ timeoutMs?: number }} [opts]
   */
  connect(wsUrl, opts = {}) {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:') {
      return Promise.reject(new Error(`Unsupported WebSocket protocol: ${parsed.protocol}`));
    }
    const host = parsed.hostname || '127.0.0.1';
    const port = Number(parsed.port || 80);
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
    const timeoutMs = opts.timeoutMs ?? 8000;

    return new Promise((resolve, reject) => {
      const wsKey = crypto.randomBytes(16).toString('base64');
      const expectedAccept = crypto
        .createHash('sha1')
        .update(wsKey + WS_GUID)
        .digest('base64');

      let settled = false;
      let handshakeDone = false;
      let handshakeBuf = Buffer.alloc(0);

      const socket = net.createConnection({ host, port });
      this.socket = socket;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error(`CDP WebSocket handshake timeout (${host}:${port})`));
        }
      }, timeoutMs);

      const fail = (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      socket.once('error', (err) => {
        if (!handshakeDone) {
          fail(err);
        } else if (!this.closing) {
          this.emit('error', err);
        }
      });

      socket.on('close', () => {
        clearTimeout(timer);
        const wasConnected = this.connected;
        this.connected = false;
        this.#rejectAllPending(new Error('CDP WebSocket connection closed'));
        if (!handshakeDone && !settled) {
          settled = true;
          reject(new Error('Socket closed during WebSocket handshake'));
        }
        if (wasConnected) {
          this.emit('close');
        }
      });

      socket.once('connect', () => {
        const lines = [
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${host}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          '\r\n',
        ];
        socket.write(lines.join('\r\n'));
      });

      socket.on('data', (chunk) => {
        if (!handshakeDone) {
          handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
          const hdrEnd = handshakeBuf.indexOf('\r\n\r\n');
          if (hdrEnd === -1) {
            if (handshakeBuf.length > 16384) {
              fail(new Error('HTTP handshake header too large'));
              socket.destroy();
            }
            return;
          }

          const rawHeaders = handshakeBuf.subarray(0, hdrEnd).toString('utf8');
          const leftover = handshakeBuf.subarray(hdrEnd + 4);
          handshakeBuf = Buffer.alloc(0);

          const lines = rawHeaders.split('\r\n');
          const statusLine = lines[0] || '';
          if (!statusLine.includes(' 101 ')) {
            fail(new Error(`Unexpected WebSocket upgrade status: ${statusLine}`));
            socket.destroy();
            return;
          }

          let acceptVal = '';
          for (let i = 1; i < lines.length; i++) {
            const idx = lines[i].indexOf(':');
            if (idx !== -1) {
              const name = lines[i].slice(0, idx).trim().toLowerCase();
              if (name === 'sec-websocket-accept') {
                acceptVal = lines[i].slice(idx + 1).trim();
              }
            }
          }

          if (acceptVal !== expectedAccept) {
            fail(new Error('Invalid Sec-WebSocket-Accept header'));
            socket.destroy();
            return;
          }

          handshakeDone = true;
          this.connected = true;
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve(this);
          }
          if (leftover.length > 0) {
            this.#onFrameData(leftover);
          }
          return;
        }

        this.#onFrameData(chunk);
      });
    });
  }

  /**
   * Send a CDP command and await its JSON-RPC response.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {string} [sessionId]
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    if (!this.connected || !this.socket || this.socket.destroyed) {
      return Promise.reject(new Error(`Cannot send "${method}": CDP client is not connected`));
    }

    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
        }
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.#sendFrame(0x01, Buffer.from(JSON.stringify(payload), 'utf8'));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    if (this.closing) return;
    this.closing = true;
    this.#rejectAllPending(new Error('CDP client closed'));
    if (this.socket && !this.socket.destroyed) {
      try {
        if (this.connected) {
          this.#sendFrame(0x08, Buffer.alloc(0));
        }
      } catch {
        // ignore write errors during close
      }
      this.socket.end();
      setTimeout(() => {
        if (this.socket && !this.socket.destroyed) {
          this.socket.destroy();
        }
      }, 200).unref();
    }
  }

  #rejectAllPending(err) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  #sendFrame(opcode, payloadBuf) {
    const len = payloadBuf.length;
    const maskKey = crypto.randomBytes(4);
    let header;

    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      maskKey.copy(header, 2);
    } else if (len <= 0xffff) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      maskKey.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      maskKey.copy(header, 10);
    }

    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) {
      masked[i] = payloadBuf[i] ^ maskKey[i & 3];
    }

    this.socket.write(Buffer.concat([header, masked]));
  }

  #onFrameData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return;
        payloadLen = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return;
        const bigLen = this.buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.emit('error', new Error('WebSocket frame exceeds MAX_SAFE_INTEGER'));
          this.socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) {
        return;
      }

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }

      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);
      this.#handleFrame(fin, opcode, payload);
    }
  }

  #handleFrame(fin, opcode, payload) {
    // Control frames (ping, pong, close)
    if (opcode === 0x08) {
      this.close();
      return;
    }
    if (opcode === 0x09) {
      if (this.connected && this.socket && !this.socket.destroyed) {
        this.#sendFrame(0x0a, payload);
      }
      return;
    }
    if (opcode === 0x0a) {
      return;
    }

    // Data frames (text / binary / continuation)
    if (opcode !== 0x00) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
    } else {
      this.fragments.push(payload);
    }

    if (!fin) return;

    const fullPayload =
      this.fragments.length === 1 ? this.fragments[0] : Buffer.concat(this.fragments);
    const activeOpcode = this.fragmentOpcode;
    this.fragments = [];
    this.fragmentOpcode = null;

    if (activeOpcode === 0x01) {
      this.#handleTextMessage(fullPayload.toString('utf8'));
    }
  }

  #handleTextMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      this.emit('error', new Error(`Invalid JSON from CDP: ${err.message}`));
      return;
    }

    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(`CDP error (${entry.method}): ${msg.error.message || JSON.stringify(msg.error)}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (typeof msg.method === 'string') {
      const evt = {
        method: msg.method,
        params: msg.params || {},
        sessionId: msg.sessionId,
      };
      this.emit('event', evt);
      this.emit(`event:${msg.method}`, evt);
    }
  }
}
