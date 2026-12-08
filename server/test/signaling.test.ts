import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { mockProvider } from '../src/providers/mockProvider.ts';

const origin = 'http://localhost:5173';

const config: ServerConfig = {
  port: 0,
  clientOrigin: origin,
  provider: 'mock',
  openaiApiKey: '',
  sourceLang: 'en-US',
  targetLang: 'es-ES',
};

let app: FastifyInstance;
let base: string;
let wsUrl: string;

before(async () => {
  app = await buildServer(config, mockProvider);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/ws`;
});

after(async () => {
  await app.close();
});

/** Abre el WS con el origen dado y devuelve los tipos de mensaje recibidos tras ejecutar `drive`. */
function session(
  headers: Record<string, string>,
  drive: (ws: WebSocket, record: string[]) => void,
): Promise<{ seen: string[]; errored: boolean }> {
  return new Promise(resolve => {
    const ws = new WebSocket(wsUrl, { headers });
    const seen: string[] = [];
    let errored = false;
    const done = () => resolve({ seen, errored });
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } done(); }, 5000);
    ws.on('message', data => {
      const message = JSON.parse(data.toString()) as { type: string; state?: string };
      seen.push(message.state ? `${message.type}:${message.state}` : message.type);
      drive(ws, seen);
    });
    ws.on('unexpected-response', () => { errored = true; clearTimeout(timer); ws.terminate(); done(); });
    ws.on('error', () => { errored = true; clearTimeout(timer); done(); });
    ws.on('close', () => { clearTimeout(timer); done(); });
  });
}

describe('HTTP', () => {
  test('GET /health anuncia el proveedor y no cachea', async () => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json() as { provider: string; realTranslationAvailable: boolean };
    assert.equal(body.provider, 'mock');
    assert.equal(body.realTranslationAvailable, false);
  });

  test('toda respuesta trae cabeceras de seguridad', async () => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  });

  test('GET /voices rechaza un origen no autorizado con 403', async () => {
    const response = await fetch(`${base}/voices`, { headers: { origin: 'http://evil.example' } });
    assert.equal(response.status, 403);
  });

  test('GET /voices con el origen correcto responde (ElevenLabs deshabilitado)', async () => {
    const response = await fetch(`${base}/voices`, { headers: { origin } });
    assert.equal(response.status, 200);
    const body = await response.json() as { enabled: boolean };
    assert.equal(body.enabled, false);
  });
});

describe('WebSocket', () => {
  test('señalización completa a 24 kHz: ready → capturing → stopped', async () => {
    const { seen } = await session({ origin }, (ws, record) => {
      const last = record[record.length - 1];
      if (last === 'ready') ws.send(JSON.stringify({ type: 'start', sourceLang: 'en-US', targetLang: 'es-ES', sampleRate: 24000 }));
      if (last === 'status:capturing') ws.send(JSON.stringify({ type: 'stop' }));
      if (last === 'status:stopped') ws.close();
    });
    assert.deepEqual(seen, ['ready', 'status:capturing', 'status:stopped']);
  });

  test('rechaza una frecuencia de muestreo distinta de 24 kHz', async () => {
    const { seen } = await session({ origin }, (ws, record) => {
      const last = record[record.length - 1];
      if (last === 'ready') ws.send(JSON.stringify({ type: 'start', sourceLang: 'en-US', targetLang: 'es-ES', sampleRate: 16000 }));
      if (last === 'error') ws.close();
    });
    assert.deepEqual(seen, ['ready', 'error']);
  });

  test('acepta el sentido inverso español → inglés', async () => {
    const { seen } = await session({ origin }, (ws, record) => {
      const last = record[record.length - 1];
      if (last === 'ready') ws.send(JSON.stringify({ type: 'start', sourceLang: 'es-ES', targetLang: 'en-US', sampleRate: 24000 }));
      if (last === 'status:capturing') ws.close();
    });
    assert.deepEqual(seen, ['ready', 'status:capturing']);
  });

  test('un origen no autorizado no puede abrir el WebSocket', async () => {
    const { seen, errored } = await session({ origin: 'http://evil.example' }, () => { /* no debería recibir nada */ });
    assert.equal(errored, true);
    assert.equal(seen.includes('ready'), false);
  });
});
