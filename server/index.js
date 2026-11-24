import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carga server/.env primero; si no existe, permite variables del entorno.
dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const app = express();
const port = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

function getSpeechConfig() {
  const key = process.env.AZURE_SPEECH_KEY?.trim() || '';
  const region = process.env.AZURE_SPEECH_REGION?.trim() || '';
  const fromLanguage = process.env.SPEECH_FROM_LANGUAGE?.trim() || 'en-US';
  const toLanguage = process.env.SPEECH_TO_LANGUAGE?.trim() || 'es';
  return {
    key,
    region,
    fromLanguage,
    toLanguage,
    configured: Boolean(key && region),
  };
}

app.get('/api/health', (_req, res) => {
  const config = getSpeechConfig();
  res.json({
    ok: true,
    service: 'translate-server',
    providerConfigured: config.configured,
  });
});

app.get('/api/config', (_req, res) => {
  const config = getSpeechConfig();
  res.json({
    provider: 'azure-speech',
    configured: config.configured,
    region: config.region || null,
    fromLanguage: config.fromLanguage,
    toLanguage: config.toLanguage,
  });
});

app.get('/api/speech-token', async (req, res) => {
  if (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin') {
    return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED', message: 'Abre la aplicacion desde su direccion local.' });
  }
  const config = getSpeechConfig();
  if (!config.configured) {
    res.status(503).json({
      error: 'AZURE_SPEECH_NOT_CONFIGURED',
      message:
        'Azure Speech no está configurado. Crea server/.env con AZURE_SPEECH_KEY y AZURE_SPEECH_REGION. Consulta README.md para obtener las credenciales.',
    });
    return;
  }

  const tokenEndpoint = `https://${encodeURIComponent(config.region)}.api.cognitive.microsoft.com/sts/v1.0/issueToken`;

  try {
    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': config.key,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      await response.body?.cancel();
      res.status(502).json({
        error: 'TOKEN_REQUEST_FAILED',
        message:
          'No se pudo obtener un token de Azure Speech. Verifica la clave, la región y el estado del recurso.',
      });
      return;
    }

    const token = (await response.text()).trim();
    if (!token) throw new Error('Azure devolvio un token vacio.');
    res.json({
      token,
      region: config.region,
      fromLanguage: config.fromLanguage,
      toLanguage: config.toLanguage,
      expiresInSeconds: 600,
    });
  } catch {
    res.status(502).json({
      error: 'TOKEN_REQUEST_ERROR',
      message:
        'Error de red al solicitar el token de Azure Speech. Revisa tu conexión y la configuración del servidor.',
    });
  }
});

// Sirve el frontend construido en producción.
const webDist = path.join(__dirname, '..', 'web', 'dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(webDist, 'index.html'));
  });
}

app.listen(port, '127.0.0.1', () => {
  const config = getSpeechConfig();
  console.log(`[server] listening on http://127.0.0.1:${port}`);
  console.log(`[server] Azure Speech configured: ${config.configured ? 'yes' : 'no'}`);
  if (!config.configured) {
    console.log('[server] Set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in server/.env');
  }
});
