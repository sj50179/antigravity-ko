import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { CdpClient } from '../src/cdp-client.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function buildServerFrame(opcode, payloadBuf, fin = true) {
  const len = payloadBuf.length;
  let header;
  const firstByte = (fin ? 0x80 : 0x00) | opcode;
  if (len < 126) {
    header = Buffer.from([firstByte, len]);
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function createMockWsServer(onMessage) {
  const sockets = new Set();
  const server = http.createServer();

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n'),
    );
    sockets.add(socket);

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < off + 2) return;
          len = buf.readUInt16BE(off);
          off += 2;
        } else if (len === 127) {
          if (buf.length < off + 8) return;
          len = Number(buf.readBigUInt64BE(off));
          off += 8;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < off + maskLen + len) return;
        let payload = buf.subarray(off + maskLen, off + maskLen + len);
        if (masked) {
          const mask = buf.subarray(off, off + 4);
          const out = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
          payload = out;
        }
        buf = buf.subarray(off + maskLen + len);
        onMessage(socket, opcode, payload);
      }
    });
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    server,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      return addr.port;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('CdpClient handles handshake, commands, events, large payloads, fragmented frames, and ping/pong', async () => {
  let pongReceived = false;
  const mock = createMockWsServer((socket, opcode, payload) => {
    if (opcode === 0x0a) {
      pongReceived = payload.toString('utf8') === 'hb';
      return;
    }
    if (opcode === 0x08) {
      socket.end();
      return;
    }
    const msg = JSON.parse(payload.toString('utf8'));
    if (msg.method === 'Target.getTargets') {
      // Send a large (>70 KB) JSON response split into two WebSocket fragments
      const bigList = Array.from({ length: 1200 }, (_, i) => ({
        targetId: `t-${i}`,
        type: 'page',
        url: `http://127.0.0.1:9000/?item=${i}`,
      }));
      const jsonBuf = Buffer.from(JSON.stringify({ id: msg.id, result: { targetInfos: bigList } }), 'utf8');
      const mid = Math.floor(jsonBuf.length / 2);
      socket.write(buildServerFrame(0x01, jsonBuf.subarray(0, mid), false));
      socket.write(buildServerFrame(0x00, jsonBuf.subarray(mid), true));
      // Also send a server ping
      socket.write(buildServerFrame(0x09, Buffer.from('hb', 'utf8'), true));
      // And a CDP event
      socket.write(
        buildServerFrame(
          0x01,
          Buffer.from(
            JSON.stringify({
              method: 'Target.targetCreated',
              params: { targetInfo: { targetId: 'new-1', type: 'page', url: 'http://127.0.0.1:9000/' } },
            }),
            'utf8',
          ),
          true,
        ),
      );
    } else if (msg.method === 'Runtime.evaluate') {
      socket.write(
        buildServerFrame(
          0x01,
          Buffer.from(JSON.stringify({ id: msg.id, error: { message: 'Eval boom' } }), 'utf8'),
          true,
        ),
      );
    }
  });

  const port = await mock.listen();
  const client = new CdpClient();
  client.on('error', () => {});

  try {
    const events = [];
    client.on('event:Target.targetCreated', (evt) => events.push(evt));

    await client.connect(`ws://127.0.0.1:${port}/devtools/browser/test-id`);
    const res = await client.send('Target.getTargets');
    assert.equal(res.targetInfos.length, 1200);

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(pongReceived, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].params.targetInfo.targetId, 'new-1');

    await assert.rejects(
      () => client.send('Runtime.evaluate', { expression: '1+1' }, 'sess-1'),
      /Eval boom/,
    );
  } finally {
    client.close();
    await mock.close();
  }
});
