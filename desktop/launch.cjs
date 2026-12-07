const { spawn } = require('node:child_process');
const { join, dirname } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const root = join(__dirname, '..');
const webUrl = 'http://localhost:5173';
const healthUrl = 'http://localhost:8787/health';
const children = [];

function run(command, args, cwd, windowsHide = true) {
  const child = spawn(command, args, { cwd, stdio: 'inherit', windowsHide });
  child.on('error', error => console.error(error.message));
  children.push(child);
  return child;
}

async function available(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(700) })).ok;
  } catch {
    return false;
  }
}

async function ensure(url, start) {
  if (await available(url)) return;
  const child = start();
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null || !child.pid) break;
    if (await available(url)) return;
    await delay(250);
  }
  throw new Error(`No se pudo levantar el servicio en ${url}.`);
}

function stop() {
  for (const child of children) if (child.exitCode === null) child.kill();
}

process.once('SIGINT', () => { stop(); process.exit(130); });
process.once('SIGTERM', () => { stop(); process.exit(143); });

async function launch() {
  const vite = join(dirname(require.resolve('vite/package.json', { paths: [join(root, 'web')] })), 'bin', 'vite.js');
  await Promise.all([
    ensure(healthUrl, () => run(process.execPath, ['--import', 'tsx', 'src/index.ts'], join(root, 'server'))),
    ensure(webUrl, () => run(process.execPath, [vite, '--configLoader', 'runner', '--strictPort'], join(root, 'web'))),
  ]);
  const app = run(require('electron'), [join(__dirname, 'main.cjs')], root, false);
  await new Promise((resolve, reject) => {
    app.once('error', reject);
    app.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`La aplicación de escritorio terminó con código ${code}.`));
    });
  });
}

launch().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(stop);
