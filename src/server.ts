/**
 * Servidor HTTP: API do painel de administração + webhook de retorno da
 * empresa + painel web (React, servido de web/dist).
 *
 * Segurança: senha Argon2 (mín. 12), sessão HttpOnly com expiração
 * (+ Secure atrás de TLS, via SESSION_COOKIE_SECURE), CSRF em todo
 * POST que muda estado, rate limit no login (bloqueio progressivo) e na API
 * (429 + Retry-After), HMAC no webhook de retorno, security headers em
 * todas as respostas, CORS ausente por decisão (same-origin). Nenhuma rota
 * expõe o número do titular em claro (só máscara/hash).
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { appendAudit, auditToCsv, listAudit } from './audit.js';
import { decryptField, encryptField } from './atRest.js';
import {
  createSession,
  deleteSession,
  ensureAdmin,
  LoginRateLimiter,
  validateSession,
  verifyAdminPassword,
  type SessionInfo,
} from './auth.js';
import { BotService } from './bot.js';
import { configWarnings, loadConfig, type AppConfig } from './config.js';
import { maskContact, openDatabase, type TicketRow } from './db.js';
import { enqueueOutbox, processOutbox } from './outbox.js';
import { runRetention } from './retention.js';
import { getTicket, listTickets, setTicketStatus, ticketToPublic } from './tickets.js';
import { verifyWebhookEnvelope } from './webhook.js';
import { RateLimiter } from './rateLimit.js';
import { registerSecurityHeaders } from './securityHeaders.js';
import { BaileysProvider } from './whatsapp/baileys.js';
import { CloudApiProvider } from './whatsapp/cloud.js';
import { MockWhatsAppProvider } from './whatsapp/mock.js';
import type { WhatsAppProvider } from './whatsapp/provider.js';

export interface AppDeps {
  db: Database.Database;
  config: AppConfig;
  provider: WhatsAppProvider;
  bot: BotService;
}

const SESSION_COOKIE = 'td_session';

/**
 * Parseia o header Cookie e devolve um `Map` (nunca um objeto comum).
 *
 * Por que `Map`: o CodeQL (`js/remote-property-injection`, alerta #21,
 * 11/12/2026) sinaliza `out[k] = ...` com `k` vindo do cliente — mesmo
 * com a denylist de `__proto__`/`constructor`/`prototype` e o
 * `Object.create(null)` que o código tinha antes, o padrão em si é o
 * que a query flagra. Num `Map` não existe escrita de propriedade:
 * `__proto__` vira só mais uma chave, sem tocar em protótipo nenhum —
 * a classe de ataque some por construção, e a denylist deixa de ser
 * necessária. Cookie malformado (ex.: `td_session=%`) continua sendo
 * descartado sem derrubar a requisição (o decodeURIComponent levanta
 * URIError → 401, não 500; A10).
 */
export function parseCookies(req: FastifyRequest): Map<string, string> {
  const header = req.headers.cookie ?? '';
  const out = new Map<string, string>();
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (!k) continue;
    try {
      out.set(k, decodeURIComponent(v.join('=')));
    } catch {
      continue;
    }
  }
  return out;
}

function sessionCookieHeader(token: string, maxAgeSeconds: number, secure = false): string {
  const secureFlag = secure ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly${secureFlag}; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

/** IDs de ticket têm o formato TD-XXXXXXXX (8 hex maiúsculos, ver tickets.ts). */
const TICKET_ID_RE = /^TD-[0-9A-F]{8}$/;

/** Valida o :id do ticket; responde 400 e retorna null se fora do formato. */
function parseTicketId(reply: FastifyReply, id: string): string | null {
  if (!TICKET_ID_RE.test(id)) {
    reply.code(400).send({ error: 'Identificador de ticket inválido.' });
    return null;
  }
  return id;
}

const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

const respondSchema = z.object({
  message: z.string().trim().min(1).max(2000),
});

const webhookInSchema = z.object({
  ticket_id: z.string().min(1).max(64),
  mensagem: z.string().trim().min(1).max(2000),
});

export function createApp(deps: AppDeps): FastifyInstance {
  const { db, config, provider } = deps;
  // Limite de payload + timeouts (DoS por payload gigante / conexão lenta).
  const app = Fastify({ genReqId: () => randomUUID(), logger: false, bodyLimit: 256 * 1024, connectionTimeout: 30_000, requestTimeout: 30_000 });
  const loginLimiter = new LoginRateLimiter();
  // Rate limit geral da API (por IP): 200 req/min em /v1/*; o webhook de
  // retorno da empresa é mais restrito (60 req/min) por ser público e assinado.
  const apiLimiter = new RateLimiter(200, 60_000);
  const webhookLimiter = new RateLimiter(60, 60_000);

  registerSecurityHeaders(app);
  // Rate-limit global (plugin oficial): teto por IP em toda rota; os
  // limitadores manuais abaixo aplicam tetos mais estritos por superfície
  // (login progressivo, webhook 60/min, API 200/min).
  void app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/health',
  });

  // --- Rate limit geral (antes da autenticação) ------------------------------
  app.addHook('onRequest', async (request, reply) => {
    const url = request.url;
    if (url === '/health') return;
    const limiter = url.startsWith('/v1/webhook-in') ? webhookLimiter : url.startsWith('/v1/') ? apiLimiter : null;
    if (!limiter) return;
    const retryAfter = limiter.check(request.ip);
    if (retryAfter > 0) {
      return reply
        .header('Retry-After', String(retryAfter))
        .code(429)
        .send({ error: 'Muitas requisições. Tente novamente em breve.' });
    }
  });

  // Guarda o corpo bruto para verificar o HMAC do webhook de retorno.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (req, body, done) => {
      (req as unknown as { rawBody: string }).rawBody = body as string;
      try {
        done(null, JSON.parse(body as string));
      } catch {
        // JSON malformado é erro do cliente (400), não interno (500): o
        // erro do parser precisa carregar o statusCode, senão o Fastify
        // devolve 500. Achado do teste adversário (A21, 2026-12-07).
        const err = new Error('Corpo JSON inválido.');
        (err as unknown as { statusCode: number }).statusCode = 400;
        done(err, undefined);
      }
    },
  );

  const requireAuth = async (
    req: FastifyRequest,
  ): Promise<SessionInfo | null> => {
    const token = parseCookies(req).get(SESSION_COOKIE);
    return validateSession(db, token);
  };

  const requireCsrf = (req: FastifyRequest, session: SessionInfo): boolean => {
    const header = req.headers['x-csrf-token'];
    if (typeof header !== 'string') return false;
    const a = Buffer.from(header);
    const b = Buffer.from(session.csrfToken);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  /**
   * CSRF de login/logout (pré-sessão / encerramento): requisição
   * cross-site é recusada por Origin/Sec-Fetch-Site quando presentes.
   * Cliente sem esses headers (curl/teste) não é bloqueado por aqui —
   * o logout com sessão exige ainda o token CSRF da sessão.
   */
  const isCrossSite = (req: FastifyRequest): boolean => {
    const fetchSite = req.headers['sec-fetch-site'];
    if (typeof fetchSite === 'string' && fetchSite === 'cross-site') return true;
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin) {
      try {
        return new URL(origin).host !== (req.headers.host ?? '');
      } catch {
        return true;
      }
    }
    return false;
  };

  const parsePage = (req: FastifyRequest): { limit?: number; offset?: number } => {
    const q = req.query as { limit?: string; offset?: string };
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    const offset = q.offset !== undefined ? Number(q.offset) : undefined;
    return {
      limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
      offset: offset !== undefined && Number.isFinite(offset) ? offset : undefined,
    };
  };


  // Observabilidade (ESP-05/20): request-id em toda resposta + métricas
  // RED agregadas sem dado pessoal.
  const metricas = { requisicoes: 0, erros: 0 };
  app.addHook('onSend', async (request, reply) => {
    metricas.requisicoes += 1;
    if (reply.statusCode >= 400) metricas.erros += 1;
    reply.header('X-Request-ID', request.id);
  });
  app.get('/metrics', async () => ({ ...metricas }));

  app.get('/health', async () => ({
    ok: true,
    service: 'titular-direto',
    provider: provider.name,
    webhook_configurado: Boolean(config.WEBHOOK_URL),
  }));

  // ---- Autenticação -------------------------------------------------------
  app.post('/v1/auth/login', async (req, reply) => {
    if (isCrossSite(req)) {
      return reply.code(403).send({ error: 'Requisição cross-site recusada (CSRF).' });
    }
    const ip = req.ip ?? 'desconhecido';
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Usuário e senha são obrigatórios.' });
    }
    const { username, password } = parsed.data;
    // A204 ESP-11 (WSTG-ATHN-03): o bloqueio conta por conta e por
    // IP. So por IP, tentativa distribuida e pulverizacao de senha
    // passavam trocando de origem; a chave da conta usa o nome
    // tentado normalizado, exista a conta ou nao, para nao virar
    // oraculo de existencia. Senha correta tambem e recusada
    // durante o bloqueio e volta a valer apos o prazo.
    const conta = `conta:${username.trim().toLowerCase()}`;
    if (loginLimiter.isBlocked(ip) || loginLimiter.isBlocked(conta)) {
      const espera = Math.max(
        loginLimiter.retryAfterSeconds(ip),
        loginLimiter.retryAfterSeconds(conta),
      );
      return reply
        .header('Retry-After', String(espera))
        .code(429)
        .send({
          error: 'Muitas tentativas. Aguarde 15 minutos e tente novamente.',
        });
    }
    const ok = await verifyAdminPassword(db, username, password);
    if (!ok) {
      loginLimiter.recordFailure(ip);
      loginLimiter.recordFailure(conta);
      return reply.code(401).send({ error: 'Usuário ou senha inválidos.' });
    }
    loginLimiter.recordSuccess(ip);
    loginLimiter.recordSuccess(conta);
    const admin = db
      .prepare('SELECT id FROM admins WHERE username = ?')
      .get(username) as { id: number };
    const { token, session } = createSession(
      db,
      admin.id,
      username,
      config.SESSION_TTL_HOURS,
    );
    const maxAge = config.SESSION_TTL_HOURS * 60 * 60;
    return reply
      .header('set-cookie', sessionCookieHeader(token, maxAge, config.SESSION_COOKIE_SECURE))
      .send({
        csrf_token: session.csrfToken,
        username: session.username,
        expires_at: session.expiresAt,
      });
  });

  app.post('/v1/auth/logout', async (req, reply) => {
    if (isCrossSite(req)) {
      return reply.code(403).send({ error: 'Requisição cross-site recusada (CSRF).' });
    }
    const session = await requireAuth(req);
    // Com sessão ativa, logout exige o token CSRF dela (anti logout-CSRF).
    if (session && !requireCsrf(req, session)) {
      return reply.code(403).send({ error: 'Token CSRF inválido.' });
    }
    const token = parseCookies(req).get(SESSION_COOKIE);
    if (token) deleteSession(db, token);
    const secureFlag = config.SESSION_COOKIE_SECURE ? '; Secure' : '';
    return reply
      .header('set-cookie', `${SESSION_COOKIE}=; HttpOnly${secureFlag}; SameSite=Lax; Path=/; Max-Age=0`)
      .send({ ok: true });
  });

  app.get('/v1/auth/me', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    return { username: session.username, expires_at: session.expiresAt };
  });

  // ---- Painel (admin) -----------------------------------------------------
  app.get('/v1/admin/status', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    const counts = db
      .prepare('SELECT status, COUNT(*) AS n FROM tickets GROUP BY status')
      .all() as Array<{ status: string; n: number }>;
    const failed = db
      .prepare(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'failed'`)
      .get() as { n: number };
    return {
      webhook_configurado: Boolean(config.WEBHOOK_URL),
      webhook_url_host: config.WEBHOOK_URL
        ? new URL(config.WEBHOOK_URL).host
        : null,
      provider: provider.name,
      sla_days: config.SLA_DAYS,
      sla_alert_days: config.SLA_ALERT_DAYS,
      retention_days: config.RETENTION_DAYS,
      tickets_por_status: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      outbox_failed: failed.n,
    };
  });

  app.get('/v1/admin/tickets', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    const status = (req.query as { status?: string }).status;
    const allowed = ['aberto', 'aguardando_empresa', 'respondido', 'encerrado'];
    if (status && !allowed.includes(status)) {
      return reply.code(400).send({ error: 'Status inválido.' });
    }
    const rows = listTickets(db, status, parsePage(req));
    return rows.map((t) => ticketToPublic(t, new Date(), config.SLA_ALERT_DAYS));
  });

  app.get('/v1/admin/tickets/:id', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    const { id: rawId } = req.params as { id: string };
    const id = parseTicketId(reply, rawId);
    if (!id) return;
    const ticket = getTicket(db, id);
    if (!ticket) return reply.code(404).send({ error: 'Ticket não encontrado.' });
    const mensagens = (
      db
        .prepare(
          'SELECT id, direcao, texto, created_at FROM mensagens WHERE ticket_id = ? ORDER BY created_at ASC, id ASC LIMIT 500',
        )
        .all(id) as Array<{ id: number; direcao: string; texto: string | null; created_at: string }>
    ).map((m) => ({ ...m, texto: decryptField(m.texto) }));
    const auditoria = listAudit(db, id, { limit: 500 });
    return {
      ...ticketToPublic(ticket, new Date(), config.SLA_ALERT_DAYS),
      contato_mascarado: maskContact(ticket.contato_jid),
      mensagens,
      auditoria,
    };
  });

  app.post('/v1/admin/tickets/:id/respond', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    if (!requireCsrf(req, session)) {
      return reply.code(403).send({ error: 'Token CSRF inválido.' });
    }
    const { id: rawId } = req.params as { id: string };
    const id = parseTicketId(reply, rawId);
    if (!id) return;
    const ticket = getTicket(db, id);
    if (!ticket) return reply.code(404).send({ error: 'Ticket não encontrado.' });
    if (ticket.status === 'encerrado') {
      return reply.code(409).send({ error: 'Ticket encerrado, não é possível responder.' });
    }
    if (!ticket.contato_jid) {
      return reply
        .code(409)
        .send({ error: 'Contato removido pela retenção, não é possível responder.' });
    }
    const parsed = respondSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Mensagem inválida (1 a 2000 caracteres).' });
    }
    const text =
      `Resposta ao seu pedido (protocolo ${ticket.id}):\n\n${parsed.data.message}`;
    enqueueOutbox(db, ticket.contato_jid, text, ticket.id);
    db.prepare(
      `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'out', ?, ?)`,
    ).run(ticket.id, encryptField(text), new Date().toISOString());
    setTicketStatus(db, ticket.id, 'respondido');
    appendAudit(db, ticket.id, 'respondido', { actor: 'admin', channel: 'whatsapp' });
    await processOutbox(db, provider);
    return { ok: true, ticket: ticketToPublic(getTicket(db, id) as TicketRow, new Date(), config.SLA_ALERT_DAYS) };
  });

  app.post('/v1/admin/tickets/:id/close', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    if (!requireCsrf(req, session)) {
      return reply.code(403).send({ error: 'Token CSRF inválido.' });
    }
    const { id: rawId } = req.params as { id: string };
    const id = parseTicketId(reply, rawId);
    if (!id) return;
    const ticket = getTicket(db, id);
    if (!ticket) return reply.code(404).send({ error: 'Ticket não encontrado.' });
    setTicketStatus(db, ticket.id, 'encerrado');
    appendAudit(db, ticket.id, 'encerrado', { actor: 'admin' });
    return { ok: true };
  });

  app.get('/v1/admin/auditoria.csv', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    const csv = auditToCsv(listAudit(db, undefined, parsePage(req)));
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="auditoria.csv"')
      .send(csv);
  });

  app.post('/v1/admin/jobs/retention', async (req, reply) => {
    const session = await requireAuth(req);
    if (!session) return reply.code(401).send({ error: 'Não autenticado.' });
    if (!requireCsrf(req, session)) {
      return reply.code(403).send({ error: 'Token CSRF inválido.' });
    }
    return runRetention(db, config.RETENTION_DAYS);
  });

  // ---- Webhook de retorno da empresa --------------------------------------
  // A empresa responde ao pedido por aqui (POST assinado com o mesmo segredo
  // do repasse). O sistema repassa a mensagem ao titular e marca respondido.
  app.post('/v1/webhook-in', async (req, reply) => {
    if (!config.WEBHOOK_SECRET) {
      return reply.code(503).send({ error: 'Webhook não configurado neste servidor.' });
    }
    const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? '';
    const signature = req.headers['x-titular-signature'];
    const sig = typeof signature === 'string' ? signature : undefined;
    const timestampHeader = req.headers['x-titular-timestamp'];
    const nonceHeader = req.headers['x-titular-nonce'];
    const timestamp = typeof timestampHeader === 'string' ? timestampHeader : undefined;
    const nonce = typeof nonceHeader === 'string' ? nonceHeader : undefined;
    // Anti-replay: o envelope (timestamp+nonce) é OBRIGATÓRIO — a
    // assinatura cobre timestamp.nonce.corpo com janela de 5 min e a
    // chave de idempotência é PERSISTIDA. O modo legado (só corpo) foi
    // removido na auditoria integral 13/12: quem chamava escolhia o
    // modo omitindo headers (CodeQL js/user-controlled-bypass).
    const signatureOk = verifyWebhookEnvelope(
      config.WEBHOOK_SECRET, timestamp, nonce, rawBody, sig,
    );
    if (!signatureOk) {
      return reply.code(401).send({ error: 'Assinatura inválida.' });
    }
    const parsed = webhookInSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Payload inválido.' });
    }
    const ticket = getTicket(db, parsed.data.ticket_id);
    if (!ticket) return reply.code(404).send({ error: 'Ticket não encontrado.' });
    // Chave derivada só de material ASSINADO (nonce do envelope ou
    // assinatura+corpo): header não assinado não contorna o dedupe.
    const idempotencyKey = createHash('sha256')
      .update(`env:${nonce}:${sig}`)
      .digest('hex');
    const already = db
      .prepare('SELECT idempotency_key FROM webhook_events WHERE idempotency_key = ?')
      .get(idempotencyKey);
    if (already) return { ok: true, duplicate: true };
    if (ticket.status === 'encerrado') {
      // Ticket encerrado não ressuscita por webhook.
      return reply.code(409).send({ error: 'Ticket encerrado, resposta recusada.' });
    }
    if (!ticket.contato_jid) {
      return reply
        .code(409)
        .send({ error: 'Contato removido pela retenção, resposta recusada.' });
    }
    const claim = db
      .prepare(
        'INSERT OR IGNORE INTO webhook_events (idempotency_key, ticket_id, created_at) VALUES (?, ?, ?)',
      )
      .run(idempotencyKey, ticket.id, new Date().toISOString());
    if (claim.changes === 0) return { ok: true, duplicate: true };
    const text =
      `Resposta ao seu pedido (protocolo ${ticket.id}):\n\n${parsed.data.mensagem}`;
    enqueueOutbox(db, ticket.contato_jid, text, ticket.id);
    db.prepare(
      `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'out', ?, ?)`,
    ).run(ticket.id, encryptField(text), new Date().toISOString());
    setTicketStatus(db, ticket.id, 'respondido');
    appendAudit(db, ticket.id, 'respondido', {
      actor: 'webhook_empresa',
      channel: 'whatsapp',
    });
    await processOutbox(db, provider);
    return { ok: true };
  });

  // ---- Painel web ---------------------------------------------------------
  const webDist = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../web/dist',
  );
  try {
    readFileSync(path.join(webDist, 'index.html'));
    app.register(fastifyStatic, { root: webDist, prefix: '/', dotfiles: 'deny' });
    app.get('/', async (_req, reply) => reply.sendFile('index.html'));
  } catch {
    app.get('/', async () => ({
      service: 'titular-direto',
      painel: 'indisponível, rode `npm run build` para gerar o painel web.',
    }));
  }

  return app;
}

export function buildProvider(config: AppConfig): WhatsAppProvider {
  switch (config.WHATSAPP_PROVIDER) {
    case 'mock':
      return new MockWhatsAppProvider();
    case 'cloud':
      return new CloudApiProvider();
    case 'baileys':
    default:
      return new BaileysProvider();
  }
}

export async function startServer(): Promise<void> {
  const config = loadConfig();
  for (const warning of configWarnings(config)) {
    console.warn(`[titular-direto] AVISO: ${warning}`);
  }
  const db = openDatabase(config.DATABASE_PATH, config.DATA_ENCRYPTION_KEY);
  const adminResult = await ensureAdmin(db, config.ADMIN_USERNAME, config.ADMIN_PASSWORD);
  if (adminResult.rotated) {
    console.log(
      '[titular-direto] ADMIN_PASSWORD mudou: senha do admin rotacionada e sessões anteriores revogadas.',
    );
  }
  const provider = buildProvider(config);
  const bot = new BotService({
    db,
    provider,
    config: {
      webhookUrl: config.WEBHOOK_URL,
      webhookSecret: config.WEBHOOK_SECRET,
      slaDays: config.SLA_DAYS,
    },
  });
  const app = createApp({ db, config, provider, bot });

  await app.listen({ host: config.HOST, port: config.PORT });
  console.log('[titular-direto] painel no ar (host/porta conforme HOST/PORT).');
  console.log(
    config.WEBHOOK_URL
      ? '[titular-direto] webhook da empresa configurado.'
      : '[titular-direto] webhook da empresa NÃO configurado (tickets ficam aguardando_empresa).',
  );
  await bot.start();

  // Processa a fila de envio a cada 10 s (caso algum envio tenha ficado pendente).
  const outboxTimer = setInterval(() => {
    void processOutbox(db, provider).catch(() => {
      console.error('[outbox] erro ao processar fila (detalhes omitidos do log).');
    });
  }, 10_000);
  // Job de retenção 1x por dia.
  const retentionTimer = setInterval(
    () => {
      const r = runRetention(db, config.RETENTION_DAYS);
      console.log('[retencao] textos apagados:', r.mensagensApagadas);
    },
    24 * 60 * 60 * 1000,
  );

  const shutdown = async (): Promise<void> => {
    clearInterval(outboxTimer);
    clearInterval(retentionTimer);
    await bot.stop();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer().catch(() => {
    console.error('[titular-direto] falha ao subir (detalhes omitidos do log).');
    process.exit(1);
  });
}
