// A pretend scale and label printer on the network, for trying the real
// connections without hardware:  pnpm simulate
//
// In Settings choose Network, 127.0.0.1 (or this PC's address from a tablet),
// port 4001 for the scale and 9100 for the printer.
//
// Type a weight and Enter to put it on the scale, 0 to clear it, "paper" to run
// the printer out of labels and "ok" to refill it. Jobs are saved in ./printed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';

const format = process.argv.find((a) => a.startsWith('--format='))?.slice(9) ?? 'text';
let target = Number(process.argv.find((a) => a.startsWith('--weight='))?.slice(9) ?? 0);
let weight = target;
let outOfPaper = false;

const frame = () => {
  const moving = Math.abs(target - weight) > 0.02;
  weight = moving ? weight + (target - weight) * 0.5 : target;
  if (format === 'yaohua') {
    const body = `${weight < 0 ? '-' : '+'}${String(Math.round(Math.abs(weight) * 100)).padStart(6, '0')}2`;
    const check = [...body].reduce((x, c) => x ^ c.charCodeAt(0), 0);
    return `\x02${body}${check.toString(16).toUpperCase().padStart(2, '0')}\x03`;
  }
  return `${moving ? 'US' : 'ST'},GS,${weight < 0 ? '-' : '+'}${Math.abs(weight).toFixed(2).padStart(8)}kg\r\n`;
};

createServer((socket) => {
  console.log('scale: app connected');
  const timer = setInterval(() => socket.write(frame()), 100);
  socket.on('close', () => clearInterval(timer)).on('error', () => {});
}).listen(4001, () => console.log(`scale on port 4001 (${format})`));

mkdirSync('printed', { recursive: true });
let jobs = 0;
createServer((socket) => {
  const parts = [];
  socket.on('error', () => {});
  socket.on('data', (d) => {
    const text = d.toString('latin1');
    if (text === '\x1b!?') socket.write(Buffer.from([outOfPaper ? 0x04 : 0x00]));
    else if (text === '~HS') socket.write(`\x02030,${outOfPaper ? 1 : 0},0,0400,000,0,0,0,000,0,0,0\x03\r\n\x02000,0,0,0,0,2,4,0,00000000,1,000\x03\r\n`);
    else if (text === '\x10\x04\x02') socket.write(Buffer.from([outOfPaper ? 0x32 : 0x12]));
    else parts.push(d);
  });
  socket.on('end', () => {
    socket.end();
    if (!parts.length) return;
    const file = `printed/job-${String(++jobs).padStart(3, '0')}.txt`;
    writeFileSync(file, Buffer.concat(parts));
    console.log(`printer: saved ${file}`);
  });
}).listen(9100, () => console.log('printer on port 9100'));

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line === 'paper') outOfPaper = true;
  else if (line === 'ok') outOfPaper = false;
  else if (line.trim() !== '' && Number.isFinite(Number(line))) target = Number(line);
});
