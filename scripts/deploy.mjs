import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const TARGET = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'session-digest');

const COPY_ITEMS = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'README.md',
  'assets',
  'bin',
  'dist',
  'skills',
  'rules',
];

fs.mkdirSync(TARGET, { recursive: true });

for (const item of COPY_ITEMS) {
  const src = path.join(ROOT, item);
  const dst = path.join(TARGET, item);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing build/plugin file: ${src}`);
  }
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

// Ensure executables
const binDir = path.join(TARGET, 'bin');
for (const entry of fs.readdirSync(binDir)) {
  if (entry.endsWith('.sh')) {
    fs.chmodSync(path.join(binDir, entry), 0o755);
  }
}

console.log(`Deployed session-digest plugin to ${TARGET}`);
