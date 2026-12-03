import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

fs.mkdirSync(path.resolve('dist'), { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node:*'],
  sourcemap: false,
  minify: false,
  banner: {
    js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`
  }
};

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/server/index.ts'],
    outfile: 'dist/server.mjs'
  }),
  build({
    ...common,
    entryPoints: ['src/hook/hook-runner.ts'],
    outfile: 'dist/hook-runner.mjs'
  })
]);

// Rename Vite's ui/dist output if needed (vite builds ui/index.html -> dist/index.html)
const viteHtml = path.resolve('dist/index.html');
const targetHtml = path.resolve('dist/app.html');
if (fs.existsSync(viteHtml)) {
  fs.renameSync(viteHtml, targetHtml);
}

console.log('Built dist/server.mjs, dist/hook-runner.mjs' + (fs.existsSync(targetHtml) ? ', dist/app.html' : ''));
