// One command to run the whole thing: mock courier + webhook service.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const procs = [
  spawn(process.execPath, [path.join(root, 'mock-courier.js')], { stdio: 'inherit', env: process.env }),
  spawn(process.execPath, [path.join(root, 'src/server.js')], { stdio: 'inherit', env: process.env }),
];
const shutdown = () => { procs.forEach((p) => p.kill('SIGTERM')); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
procs.forEach((p) => p.on('exit', (code) => { if (code) shutdown(); }));
