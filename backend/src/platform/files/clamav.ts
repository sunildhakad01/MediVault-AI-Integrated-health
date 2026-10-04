// ClamAV scan over clamd's INSTREAM protocol (brief §6 Phase 6.2). Fails closed:
// an unreachable, slow or confused scanner refuses the upload (ScannerUnavailable),
// it never lets a file through unscanned.
//   → "zINSTREAM\0", then chunks of <uint32 BE length><bytes>, then <uint32 0>
//   ← "stream: OK\0" | "stream: <signature> FOUND\0" | "<message> ERROR\0"
import { connect } from 'node:net';
import { callProvider } from '../outbound/breaker.ts';

export class ScannerUnavailable extends Error {
  constructor(reason: string) {
    super(`virus scanner unavailable: ${reason}`);
    this.name = 'ScannerUnavailable';
  }
}

export type ScanResult = { clean: true } | { clean: false; signature: string };

const PIECE = 64 * 1024;

function instream(data: Buffer, host: string, port: number, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const replies: Buffer[] = [];
    const fail = (err: Error) => {
      socket.destroy();
      reject(err);
    };
    signal.addEventListener('abort', () => fail(new ScannerUnavailable('timed out')), { once: true });
    socket.on('error', (err) => fail(new ScannerUnavailable(err.message)));
    socket.on('data', (d) => replies.push(d));
    socket.on('end', () => resolve(Buffer.concat(replies).toString('utf8').replace(/\0+$/, '').trim()));
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let at = 0; at < data.length; at += PIECE) {
        const piece = data.subarray(at, at + PIECE);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(piece.length);
        socket.write(len);
        socket.write(piece);
      }
      socket.end(Buffer.alloc(4)); // zero-length chunk: end of stream
    });
  });
}

/** Scans `data`; throws ScannerUnavailable unless clamd gives a definite answer. */
export async function scan(data: Buffer): Promise<ScanResult> {
  const host = process.env.CLAMAV_HOST || 'clamav';
  const port = Number(process.env.CLAMAV_PORT) || 3310;
  const timeoutMs = Number(process.env.CLAMAV_TIMEOUT_MS) || 30_000;
  let reply: string;
  try {
    reply = await callProvider('clamav', { timeoutMs }, (signal) => instream(data, host, port, signal));
  } catch (err) {
    throw err instanceof ScannerUnavailable ? err : new ScannerUnavailable((err as Error).message);
  }
  if (/^stream: OK$/.test(reply)) return { clean: true };
  const found = /^stream: (.+) FOUND$/.exec(reply);
  if (found?.[1]) return { clean: false, signature: found[1] };
  throw new ScannerUnavailable(`unexpected answer "${reply.slice(0, 80)}"`);
}

/** clamd liveness for /health/ready: PING → PONG within `timeoutMs`. */
export function ping(timeoutMs = 2_000): Promise<boolean> {
  const host = process.env.CLAMAV_HOST || 'clamav';
  const port = Number(process.env.CLAMAV_PORT) || 3310;
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let reply = '';
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('error', () => done(false));
    socket.on('data', (d) => (reply += d.toString('utf8')));
    socket.on('end', () => done(reply.replace(/\0+$/, '').trim() === 'PONG'));
    socket.on('connect', () => socket.end('zPING\0'));
  });
}
