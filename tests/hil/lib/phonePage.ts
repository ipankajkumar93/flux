// The browser of a phone: its page goes to the router over this computer's Wi-Fi, not over the cable (lib/laptopWifi.ts
// joins the network). A small local proxy opens each connection on the Wi-Fi device.
import { spawn, type ChildProcess } from 'node:child_process';
import { wifiDevice } from './laptopWifi';

const PORT = 18166;
const PROXY = `
import socket, sys, threading
dev, port = sys.argv[1].encode(), int(sys.argv[2])
def pump(a, b):
    try:
        while True:
            d = a.recv(65536)
            if not d: break
            b.sendall(d)
    except OSError: pass
    for s in (a, b):
        try: s.shutdown(socket.SHUT_RDWR)
        except OSError: pass
def serve(c):
    try:
        head = b''
        while b'\\r\\n\\r\\n' not in head:
            d = c.recv(4096)
            if not d: return
            head += d
        verb, where = head.split(b' ')[:2]
        if verb != b'CONNECT': c.sendall(b'HTTP/1.1 501 no\\r\\n\\r\\n'); return
        host, p = where.decode().split(':')
        s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, 25, dev)  # SO_BINDTODEVICE
        s.settimeout(8)
        s.connect((host, int(p)))
        s.settimeout(None)
        c.sendall(b'HTTP/1.1 200 ok\\r\\n\\r\\n')
        t = threading.Thread(target=pump, args=(c, s), daemon=True); t.start(); pump(s, c)
    except OSError:
        try: c.sendall(b'HTTP/1.1 502 no way\\r\\n\\r\\n')
        except OSError: pass
    finally: c.close()
l = socket.socket(); l.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
l.bind(('127.0.0.1', port)); l.listen(64); print('ready', flush=True)
while True: threading.Thread(target=serve, args=(l.accept()[0],), daemon=True).start()
`;
let p: ChildProcess | undefined;

/** After leaveHome(): the address for newContext({ proxy: { server } }). */
export async function phoneProxy(): Promise<string> {
  p = spawn('python3', ['-c', PROXY, wifiDevice(), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((ok, bad) => {
    p!.stdout!.once('data', () => ok());
    p!.once('exit', () => bad(new Error('the phone proxy did not start')));
  });
  return `http://127.0.0.1:${PORT}`;
}
export const endPhoneProxy = (): void => void p?.kill();
