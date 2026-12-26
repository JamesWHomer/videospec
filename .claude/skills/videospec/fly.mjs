// One paused moment of a part, live: to fly through, or to see a part of it large. The part's own command draws
// what a camera sees and this passes it on: pictures from the command to the page, and where the page's camera is back.
import net from 'node:net';

const MOST = 64e6; // bytes in one picture

/** Read "a line of JSON, then as many bytes as it says" from data that comes in pieces of any size. */
export function reader(each) {
  let parts = [], have = 0, head = null;
  const all = () => { if (parts.length !== 1) parts = [Buffer.concat(parts)]; return parts[0]; };
  return (piece) => {
    parts.push(piece);
    have += piece.length;
    for (;;) {
      if (!head) {
        const data = all(), end = data.indexOf(10);
        if (end < 0) { if (have > 1e5) throw new Error('It sent something that is not a picture.'); return; }
        head = JSON.parse(data.subarray(0, end));
        const deep = head.depth ? head.depth.width * head.depth.height * 2 : 0;
        if (!(head.bytes >= 0 && head.bytes <= MOST && head.width * head.height * 4 + deep === head.bytes)) throw new Error('It sent a picture whose size does not add up.');
        parts = [data.subarray(end + 1)];
        have -= end + 1;
      }
      if (have < head.bytes) return;
      const data = all(), full = head;
      head = null;
      parts = [data.subarray(full.bytes)];
      have -= full.bytes;
      each(full, data.subarray(0, full.bytes));
    }
  };
}

/** A port on this computer for the command to draw to. It hears `first` as soon as it is there. Gives { port, tell(more), close() }. */
export async function door(first, onPicture, onTrouble) {
  let line = null;
  const early = [`${JSON.stringify(first)}\n`];
  const server = net.createServer((socket) => {
    if (line) return socket.destroy(); // one command, once
    line = socket;
    const read = reader(onPicture);
    socket.setNoDelay(true);
    socket.on('error', () => {}).on('data', (piece) => { try { read(piece); } catch (e) { socket.destroy(); onTrouble(e); } });
    for (const text of early.splice(0)) socket.write(text);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    tell(more) { const text = `${JSON.stringify(more)}\n`; if (line) line.write(text); else early.push(text); },
    close() { line?.destroy(); server.close(); },
  };
}

/** Pictures to the page over one long answer. Only the newest waits for a page that is behind, so what it shows is never old. */
export function lane(res) {
  let next = null, busy = false;
  const pump = () => {
    if (busy || !next || res.destroyed) return;
    const [head, data] = next;
    next = null;
    res.write(`${JSON.stringify(head)}\n`);
    if (!res.write(data)) { busy = true; res.once('drain', () => { busy = false; pump(); }); }
  };
  return { show(head, data) { next = [head, data]; pump(); }, end(head) { if (head && !res.destroyed) res.write(`${JSON.stringify(head)}\n`); res.end(); } };
}

const numbers = (list, size) => Array.isArray(list) && list.length === size && list.every((x) => Number.isFinite(x) && Math.abs(x) < 1e6);
/** Where the page's camera is, or null when that is not a camera. */
export const viewpoint = ({ camera }) => (numbers(camera, 16) ? { camera } : null);
/** Which part of the picture to draw: [x, y, width, height] from 0 to 1, or null when it is not one. */
export const area = (box) => (numbers(box, 4) && box[0] >= 0 && box[1] >= 0 && box[2] >= 0.005 && box[3] >= 0.005 && box[0] + box[2] <= 1.0001 && box[1] + box[3] <= 1.0001 ? box : null);
