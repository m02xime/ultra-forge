// Ultra Forge : serveur local sans dépendance.
// Sert l'interface (public/) et relaie les requêtes vers Nemotron 3 Ultra
// en gardant la clé API côté serveur. Le flux du modèle est normalisé en
// NDJSON : {type: 'reasoning' | 'content' | 'usage' | 'finish' | 'meta' | 'error' | 'done'}.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEM_PROMPT } from './lib/prompt.mjs';
import { mockStream } from './lib/mock.mjs';

try {
  process.loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)));
} catch {
  // Pas de .env : on garde les variables d'environnement existantes.
}

const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const portArg = process.argv.find((a) => a.startsWith('--port='));
const PORT = Number(portArg?.slice(7)) || Number(process.env.PORT) || 5177;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_TOKENS = Number(process.env.MAX_TOKENS) || 32000;
const DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const MOCK = process.argv.includes('--mock') || process.env.MOCK === '1';

function resolveProvider() {
  const env = process.env;
  const model = env.NEMOTRON_MODEL?.trim() || DEFAULT_MODEL;
  if (MOCK) return { kind: 'mock', label: 'Simulation locale', model: 'simulation' };
  if (env.NEMOTRON_BASE_URL?.trim()) {
    return {
      kind: 'custom',
      label: 'Endpoint personnalisé',
      baseUrl: env.NEMOTRON_BASE_URL.trim().replace(/\/+$/, ''),
      apiKey: env.NEMOTRON_API_KEY?.trim() || 'EMPTY',
      model: env.NEMOTRON_MODEL?.trim() || 'nvidia/nemotron-3-ultra',
      templateKwargs: true,
    };
  }
  if (env.NVIDIA_API_KEY?.trim()) {
    return {
      kind: 'nvidia',
      label: 'API NVIDIA',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      apiKey: env.NVIDIA_API_KEY.trim(),
      model,
      templateKwargs: true,
    };
  }
  if (env.AI_GATEWAY_API_KEY?.trim()) {
    return {
      kind: 'gateway',
      label: 'Vercel AI Gateway',
      baseUrl: 'https://ai-gateway.vercel.sh/v1',
      apiKey: env.AI_GATEWAY_API_KEY.trim(),
      model,
      templateKwargs: false,
    };
  }
  return { kind: 'none', label: 'Aucune clé', model };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function serveStatic(pathname, res, method) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return sendJson(res, 400, { error: 'Chemin invalide' });
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT) && file + sep !== ROOT) return sendJson(res, 403, { error: 'Accès refusé' });
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(method === 'HEAD' ? undefined : body);
  } catch {
    sendJson(res, 404, { error: 'Introuvable' });
  }
}

function readBody(req, limit) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too_large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// La clé API vit dans ce processus : on refuse les requêtes venant d'autres sites.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function sanitizeMessages(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 40) return null;
  const out = [];
  for (const m of input) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
    if (typeof m.content !== 'string' || m.content.length === 0 || m.content.length > 80_000) return null;
    out.push({ role: m.role, content: m.content });
  }
  if (out.at(-1).role !== 'user') return null;
  return out;
}

// Sépare d'éventuelles balises <think>…</think> laissées dans le contenu,
// y compris quand une balise est coupée entre deux morceaux du flux.
class ThinkSplitter {
  constructor() {
    this.inThink = false;
    this.pending = '';
  }
  push(text) {
    this.pending += text;
    return this.drain(false);
  }
  flush() {
    return this.drain(true);
  }
  drain(final) {
    const out = [];
    while (this.pending) {
      const tag = this.inThink ? '</think>' : '<think>';
      const type = this.inThink ? 'reasoning' : 'content';
      const i = this.pending.indexOf(tag);
      if (i >= 0) {
        if (i > 0) out.push({ type, text: this.pending.slice(0, i) });
        this.pending = this.pending.slice(i + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      let keep = 0;
      if (!final) {
        for (let k = Math.min(tag.length - 1, this.pending.length); k > 0; k--) {
          if (tag.startsWith(this.pending.slice(-k))) {
            keep = k;
            break;
          }
        }
      }
      const emit = this.pending.slice(0, this.pending.length - keep);
      if (emit) out.push({ type, text: emit });
      this.pending = this.pending.slice(this.pending.length - keep);
      break;
    }
    return out;
  }
}

function explainStatus(status, body, provider) {
  const detail = body ? body.replace(/\s+/g, ' ').slice(0, 280) : '';
  if (status === 401 || status === 403) {
    return `La clé API a été refusée (HTTP ${status}). Vérifie la clé dans le fichier .env puis relance le serveur.`;
  }
  if (status === 404) {
    return `Le modèle « ${provider.model} » est introuvable pour cette clé (HTTP 404). Vérifie l'identifiant sur build.nvidia.com et définis NEMOTRON_MODEL dans .env si besoin.`;
  }
  if (status === 429) return 'Limite de requêtes atteinte (HTTP 429). Attends une minute puis relance.';
  if (status >= 500) return `Le service du modèle est en erreur (HTTP ${status}). Relance dans un instant.${detail ? ' Détail : ' + detail : ''}`;
  return `Requête refusée par le service (HTTP ${status}).${detail ? ' Détail : ' + detail : ''}`;
}

function templateKwargs(effort) {
  if (effort === 'off') return { enable_thinking: false };
  if (effort === 'medium') return { enable_thinking: true, medium_effort: true, force_nonempty_content: true };
  return { enable_thinking: true, force_nonempty_content: true };
}

async function streamUpstream(provider, messages, effort, send, signal) {
  const payload = {
    model: provider.model,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
    stream: true,
    stream_options: { include_usage: true },
    temperature: 1.0,
    top_p: 0.95,
    max_tokens: MAX_TOKENS,
  };
  if (provider.templateKwargs) payload.chat_template_kwargs = templateKwargs(effort);

  const post = () =>
    fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal,
    });

  let upstream = await post();
  if (!upstream.ok) {
    let text = await upstream.text().catch(() => '');
    // Certains serveurs refusent stream_options : on retente sans (le comptage exact des jetons est alors perdu).
    if ((upstream.status === 400 || upstream.status === 422) && /stream_options|include_usage/i.test(text)) {
      delete payload.stream_options;
      upstream = await post();
      if (!upstream.ok) text = await upstream.text().catch(() => '');
    }
    if (!upstream.ok) {
      send({ type: 'error', code: `http_${upstream.status}`, message: explainStatus(upstream.status, text, provider) });
      return;
    }
  }

  send({ type: 'meta', model: provider.model, provider: provider.label });

  const splitter = new ThinkSplitter();
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of upstream.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.error) {
        send({ type: 'error', code: 'upstream', message: `Erreur du modèle : ${json.error.message || JSON.stringify(json.error)}` });
        continue;
      }
      const choice = json.choices?.[0];
      const delta = choice?.delta;
      if (delta) {
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === 'string' && reasoning) send({ type: 'reasoning', text: reasoning });
        if (typeof delta.content === 'string' && delta.content) {
          for (const evt of splitter.push(delta.content)) send(evt);
        }
      }
      if (choice?.finish_reason) send({ type: 'finish', reason: choice.finish_reason });
      if (json.usage && typeof json.usage.completion_tokens === 'number') send({ type: 'usage', usage: json.usage });
    }
  }
  for (const evt of splitter.flush()) send(evt);
}

async function handleForge(req, res) {
  if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Origine refusée' });
  if (!String(req.headers['content-type'] || '').includes('application/json')) {
    return sendJson(res, 415, { error: 'JSON attendu' });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 1024 * 1024));
  } catch {
    return sendJson(res, 400, { error: 'Requête invalide' });
  }
  const messages = sanitizeMessages(body.messages);
  if (!messages) return sendJson(res, 400, { error: 'Conversation invalide' });
  const effort = ['deep', 'medium', 'off'].includes(body.effort) ? body.effort : 'deep';
  const provider = resolveProvider();

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());
  const send = (evt) => {
    if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(evt) + '\n');
  };

  try {
    if (provider.kind === 'mock') {
      for await (const evt of mockStream(messages, effort, ctrl.signal)) send(evt);
    } else if (provider.kind === 'none') {
      send({ type: 'error', code: 'no_key', message: 'Aucune clé API configurée. Ajoute NVIDIA_API_KEY dans le fichier .env puis relance le serveur.' });
    } else {
      await streamUpstream(provider, messages, effort, send, ctrl.signal);
    }
  } catch (err) {
    if (!ctrl.signal.aborted) {
      const cause = err?.cause?.code || err?.code || err?.message || String(err);
      send({ type: 'error', code: 'network', message: `Connexion au modèle impossible (${cause}). Vérifie ta connexion internet.` });
      console.error('[forge]', err);
    }
  }
  send({ type: 'done' });
  res.end();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/config' && req.method === 'GET') {
      const p = resolveProvider();
      return sendJson(res, 200, {
        provider: p.kind,
        providerLabel: p.label,
        model: p.model,
        ready: p.kind !== 'none',
        mock: p.kind === 'mock',
        maxTokens: MAX_TOKENS,
      });
    }
    if (url.pathname === '/api/forge' && req.method === 'POST') return await handleForge(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(url.pathname, res, req.method);
    sendJson(res, 405, { error: 'Méthode non autorisée' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Erreur interne' });
    else res.end();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Le port ${PORT} est déjà utilisé. Lance avec un autre port : définis PORT=5178 dans .env.`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  const p = resolveProvider();
  const url = `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`;
  console.log('\n  Ultra Forge est prêt');
  console.log(`  ${url}`);
  console.log(`  Fournisseur : ${p.label}${p.kind === 'none' ? ' (ajoute NVIDIA_API_KEY dans .env)' : ''}`);
  console.log(`  Modèle      : ${p.model}\n`);
});
