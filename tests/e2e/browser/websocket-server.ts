import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

/**
 * A WebSocket endpoint with the least protocol a test needs: it completes the handshake, records the text of every
 * message the client sends (short ones, which is all a test sends), and answers each with `ack:<text>`.
 * Not a general implementation; it exists so the tests need no WebSocket package.
 */
export function webSocketEchoServer(): { server: Server; received: string[]; connections: string[] } {
  const received: string[] = [];
  const connections: string[] = [];
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<main><h1>App</h1></main>');
  });
  server.on('upgrade', (req, socket) => {
    connections.push(req.url ?? '');
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on('data', (frame: Buffer) => {
      if ((frame[0]! & 0x0f) !== 1) return; // only text messages
      const length = frame[1]! & 0x7f;
      const mask = frame.subarray(2, 6);
      const text = Buffer.from(frame.subarray(6, 6 + length).map((byte, index) => byte ^ mask[index % 4]!)).toString();
      received.push(text);
      const reply = Buffer.from(`ack:${text}`);
      socket.write(Buffer.concat([Buffer.from([0x81, reply.length]), reply]));
    });
    socket.on('error', () => undefined);
  });
  return { server, received, connections };
}
