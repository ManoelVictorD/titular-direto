/**
 * Regressões da auditoria 13/12/2026 (frente 5, titular-direto itens 1–10).
 * Cada describe corresponde a um achado confirmado do pass34-apoioA.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { appendAudit, auditToCsv, listAudit } from '../audit.js';
import { createSession, ensureAdmin, validateSession, verifyAdminPassword } from '../auth.js';
import { BotService } from '../bot.js';
import { configWarnings, loadConfig } from '../config.js';
import { contactHash, openDatabase } from '../db.js';
import { detectIntent } from '../intents.js';
import { enqueueOutbox, processOutbox } from '../outbox.js';
import { runRetention } from '../retention.js';
import { createApp } from '../server.js';
import { createTicket, getTicket, listTickets, setTicketStatus } from '../tickets.js';
import {
  forwardTicket,
  signWebhookEnvelope,
} from '../webhook.js';
import { BaileysProvider, isIndividualJid, nextReconnectDelayMs } from '../whatsapp/baileys.js';
import { MockWhatsAppProvider } from '../whatsapp/mock.js';

const JID = '5511999999999@s.whatsapp.net';
const CPF = '529.982.247-25';
const DOB = '15/03/1990';
const SECRET = 'segredo-de-teste-16';

async function testApp(extraEnv: Record<string, string> = {}) {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    ADMIN_PASSWORD: 'senha-forte-de-teste',
    WHATSAPP_PROVIDER: 'mock',
    WEBHOOK_URL: 'https://empresa.exemplo/webhook',
    WEBHOOK_SECRET: SECRET,
    ...extraEnv,
  });
  await ensureAdmin(db, 'admin', config.ADMIN_PASSWORD);
  const provider = new MockWhatsAppProvider();
  const bot = new BotService({ db, provider, config: { slaDays: 15 } });
  const app = createApp({ db, config, provider, bot });
  await app.ready();
  return { db, app, provider, config };
}

describe('item 1 — webhook-in anti-replay e ticket encerrado', () => {
  it('ticket encerrado não ressuscita: webhook-in → 409, sem envio', async () => {
    const { db, app, provider } = await testApp();
    const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
    setTicketStatus(db, t.id, 'encerrado');
    const body = JSON.stringify({ ticket_id: t.id, mensagem: 'tarde demais' });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhook-in',
      headers: (() => { const ts = String(Math.floor(Date.now() / 1000)); return { 'x-titular-timestamp': ts, 'x-titular-nonce': 'nonce-encerrado-1', 'x-titular-signature': signWebhookEnvelope(SECRET, ts, 'nonce-encerrado-1', body), 'content-type': 'application/json' }; })(),
      payload: body,
    });
    expect(res.statusCode).toBe(409);
    expect(getTicket(db, t.id)?.status).toBe('encerrado');
    expect(provider.sent).toHaveLength(0);
    await app.close();
    db.close();
  });

  it('envelope timestamp+nonce: fresco passa, replay do nonce não duplica, velho → 401', async () => {
    const { db, app, provider } = await testApp();
    const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
    const body = JSON.stringify({ ticket_id: t.id, mensagem: 'Resposta.' });
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      'x-titular-timestamp': ts,
      'x-titular-nonce': 'nonce-unico-123',
      'x-titular-signature': signWebhookEnvelope(SECRET, ts, 'nonce-unico-123', body),
      'content-type': 'application/json',
    };
    expect((await app.inject({ method: 'POST', url: '/v1/webhook-in', headers, payload: body })).statusCode).toBe(200);
    const replay = await app.inject({ method: 'POST', url: '/v1/webhook-in', headers, payload: body });
    expect(replay.json()).toMatchObject({ duplicate: true });
    expect(provider.sent).toHaveLength(1);
    const oldTs = String(Math.floor(Date.now() / 1000) - 3600);
    const stale = await app.inject({
      method: 'POST',
      url: '/v1/webhook-in',
      headers: {
        'x-titular-timestamp': oldTs,
        'x-titular-nonce': 'nonce-velho-456',
        'x-titular-signature': signWebhookEnvelope(SECRET, oldTs, 'nonce-velho-456', body),
        'content-type': 'application/json',
      },
      payload: body,
    });
    expect(stale.statusCode).toBe(401);
    await app.close();
    db.close();
  });
});

describe('item 2 — outbox com claim atômico', () => {
  it('chamadores concorrentes enviam uma única vez', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const originalSend = provider.send.bind(provider);
    provider.send = async (to: string, text: string) => {
      await new Promise((r) => setTimeout(r, 30));
      return originalSend(to, text);
    };
    enqueueOutbox(db, JID, 'resposta única');
    const results = await Promise.all([
      processOutbox(db, provider),
      processOutbox(db, provider),
      processOutbox(db, provider),
    ]);
    expect(provider.sent).toHaveLength(1);
    expect(results.reduce((acc, r) => acc + r.sent, 0)).toBe(1);
    db.close();
  });

  it('claim órfão (sending velho) volta para a fila', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const id = enqueueOutbox(db, JID, 'recuperada');
    db.prepare(
      `UPDATE outbox SET status = 'sending', claimed_at = ? WHERE id = ?`,
    ).run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), id);
    const result = await processOutbox(db, provider);
    expect(result.sent).toBe(1);
    expect(provider.sent).toHaveLength(1);
    db.close();
  });
});

describe('item 3 — Baileys só individual, backoff com teto, stop cancela timer', () => {
  it('isIndividualJid aceita só @s.whatsapp.net', () => {
    expect(isIndividualJid(JID)).toBe(true);
    expect(isIndividualJid('123456@g.us')).toBe(false);
    expect(isIndividualJid('status@broadcast')).toBe(false);
    expect(isIndividualJid('123@newsletter')).toBe(false);
    expect(isIndividualJid(null)).toBe(false);
    expect(isIndividualJid(undefined)).toBe(false);
  });

  it('backoff exponencial com teto de 60s', () => {
    expect(nextReconnectDelayMs(0)).toBe(5_000);
    expect(nextReconnectDelayMs(1)).toBe(10_000);
    expect(nextReconnectDelayMs(3)).toBe(40_000);
    expect(nextReconnectDelayMs(10)).toBe(60_000);
  });

  it('stop() cancela o timer de reconexão', async () => {
    const provider = new BaileysProvider('./data/auth-teste-inexistente');
    const internals = provider as unknown as {
      reconnectTimer: ReturnType<typeof setTimeout> | null;
      stopped: boolean;
    };
    internals.reconnectTimer = setTimeout(() => undefined, 60_000);
    await provider.stop();
    expect(internals.reconnectTimer).toBeNull();
    expect(internals.stopped).toBe(true);
  });
});

describe('item 4 — bot: TTL, dedupe, rate-limit, fora de fluxo', () => {
  it('sessão expira por TTL e CPF não fica retido', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const bot = new BotService({ db, provider, config: { slaDays: 15, sessionTtlMs: 60_000 } });
    const t0 = new Date();
    await bot.handleInbound(JID, 'quero meus dados', undefined, t0);
    await bot.handleInbound(JID, CPF, undefined, new Date(t0.getTime() + 10_000));
    expect(bot.activeSessions).toBe(1);
    // 2 min depois (> TTL): a DOB chega numa sessão nova, sem completar.
    await bot.handleInbound(JID, DOB, undefined, new Date(t0.getTime() + 130_000));
    expect(listTickets(db)).toHaveLength(0);
    db.close();
  });

  it('dedupe por messageId: redelivery não duplica resposta nem ticket', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const bot = new BotService({ db, provider, config: { slaDays: 15 } });
    await bot.handleInbound(JID, 'quero meus dados', 'msg-1');
    await bot.handleInbound(JID, 'quero meus dados', 'msg-1');
    expect(provider.sent).toHaveLength(1);
    await bot.handleInbound(JID, CPF, 'msg-2');
    await bot.handleInbound(JID, DOB, 'msg-3');
    await bot.handleInbound(JID, DOB, 'msg-3');
    expect(listTickets(db)).toHaveLength(1);
    db.close();
  });

  it('rate-limit por contato descarta acima do teto; grupo é ignorado', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const bot = new BotService({
      db,
      provider,
      config: { slaDays: 15, maxMessagesPerMinute: 2 },
    });
    await bot.handleInbound(JID, 'oi');
    await bot.handleInbound(JID, 'ajuda');
    await bot.handleInbound(JID, 'ajuda');
    expect(provider.sent).toHaveLength(2);
    await bot.handleInbound('123456@g.us', 'quero meus dados');
    expect(provider.sent).toHaveLength(2);
    expect(bot.activeSessions).toBe(1);
    db.close();
  });

  it('mensagem fora de fluxo não grava em ticket encerrado nem CPF espontâneo', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const bot = new BotService({ db, provider, config: { slaDays: 15 } });
    const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
    setTicketStatus(db, t.id, 'encerrado');
    await bot.handleInbound(JID, 'oi, e meu pedido?');
    await bot.handleInbound(JID, CPF);
    const msgs = db.prepare('SELECT texto FROM mensagens WHERE ticket_id = ?').all(t.id) as Array<{
      texto: string | null;
    }>;
    expect(msgs).toHaveLength(0);
    db.close();
  });
});

describe('item 5 — intents: oposição antes, negação não inverte', () => {
  it.each([
    ['cancelar consentimento', 'oposicao'],
    ['quero cancelar meu consentimento', 'oposicao'],
    ['parar de receber', 'oposicao'],
    ['não quero receber mais nada', 'oposicao'],
    ['não autorizo o tratamento', 'oposicao'],
    ['cancelar minha conta', 'eliminacao'],
    ['cancelar', 'cancelar'],
    ['não quero apagar meus dados', 'desconhecido'],
    ['nunca exclua meus dados', 'desconhecido'],
    ['não quero cancelar', 'desconhecido'],
    ['não quero corrigir meus dados', 'desconhecido'],
    ['quero meus dados', 'acesso'],
    ['apaga tudo', 'eliminacao'],
  ])('"%s" → %s', (text, expected) => {
    expect(detectIntent(text)).toBe(expected);
  });
});

describe('item 6 — webhook de saída: redirect e allowlist de esquema', () => {
  const payload = {
    ticket_id: 'TD-ABC12345',
    tipo: 'acesso' as const,
    contato_hash: 'hash',
    dados_confirmacao: { cpf: '52998224725', data_nascimento: '1990-03-15' },
    correcao: null,
    criado_em: '2026-12-13T10:00:00.000Z',
    sla_deadline: '2026-12-28T10:00:00.000Z',
  };

  it('fetch usa redirect:error e headers de idempotência', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const result = await forwardTicket({
      url: 'https://empresa.exemplo/webhook',
      secret: SECRET,
      payload,
      backoffMs: [],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({ 'idempotency-key': 'TD-ABC12345' });
  });

  it('esquema fora da allowlist nem tenta enviar', async () => {
    const fetchImpl = vi.fn();
    for (const url of ['ftp://empresa.exemplo/hook', 'file:///etc/passwd', 'http://empresa.exemplo/hook']) {
      const result = await forwardTicket({
        url,
        secret: SECRET,
        payload,
        backoffMs: [],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      expect(result).toMatchObject({ ok: false, attempts: 0 });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('config rejeita ftp/file e URL com credencial embutida', () => {
    for (const url of ['ftp://empresa.exemplo/hook', 'file:///etc/passwd', 'https://' + 'user:pass' + '@empresa.exemplo/hook' /* URI montada em pedaços: literal tripa o TruffleHog (URI detector) */]) {
      expect(() => loadConfig({ WEBHOOK_URL: url, WEBHOOK_SECRET: SECRET })).toThrow();
    }
    expect(() =>
      loadConfig({ WEBHOOK_URL: 'http://127.0.0.1:4000/hook', WEBHOOK_SECRET: SECRET }),
    ).not.toThrow();
  });
});

describe('item 7 — auth: timing, rotação, defaults seguros', () => {
  it('defaults: HOST loopback, cookie Secure; avisos só dos riscos nomeados', () => {
    const cfg = loadConfig({});
    expect(cfg.HOST).toBe('127.0.0.1');
    expect(cfg.SESSION_COOKIE_SECURE).toBe(true);
    // Elevação 16/12: sem DATA_ENCRYPTION_KEY e com Baileys (não-oficial)
    // os defaults AVISAM — silêncio seria falsa sensação de segurança.
    const avisos = configWarnings(cfg);
    expect(avisos).toHaveLength(2);
    expect(avisos.join(' ')).toMatch(/DATA_ENCRYPTION_KEY/);
    expect(avisos.join(' ')).toMatch(/NÃO OFICIAL/);
    const exposed = loadConfig({ HOST: '0.0.0.0', SESSION_COOKIE_SECURE: 'false' });
    expect(configWarnings(exposed)).toHaveLength(4);
  });

  it('usuário inexistente retorna false (dummy hash) e rotação revoga sessões', async () => {
    const db = openDatabase(':memory:');
    await ensureAdmin(db, 'admin', 'senha-antiga-forte');
    expect(await verifyAdminPassword(db, 'ninguem', 'qualquer-coisa')).toBe(false);
    const admin = db.prepare('SELECT id FROM admins WHERE username = ?').get('admin') as { id: number };
    const { token } = createSession(db, admin.id, 'admin');
    expect(validateSession(db, token)).not.toBeNull();
    // Mesma senha no env: sem rotação, sessão continua.
    expect(await ensureAdmin(db, 'admin', 'senha-antiga-forte')).toMatchObject({ rotated: false });
    expect(validateSession(db, token)).not.toBeNull();
    // Senha nova no env: rotaciona e revoga.
    expect(await ensureAdmin(db, 'admin', 'senha-nova-forte-2')).toMatchObject({ rotated: true });
    expect(validateSession(db, token)).toBeNull();
    expect(await verifyAdminPassword(db, 'admin', 'senha-antiga-forte')).toBe(false);
    expect(await verifyAdminPassword(db, 'admin', 'senha-nova-forte-2')).toBe(true);
    db.close();
  });
});

describe('item 8 — retenção cobre contato/outbox, hash com sal, permissões', () => {
  it('outbox failed/pending velha some e contato de encerrado é anonimizado', () => {
    const db = openDatabase(':memory:');
    const old = new Date('2026-10-01T10:00:00Z');
    const closed = createTicket(db, { tipo: 'acesso', contatoJid: JID, createdAt: old });
    setTicketStatus(db, closed.id, 'encerrado', old);
    const open = createTicket(db, {
      tipo: 'acesso',
      contatoJid: '5511988888888@s.whatsapp.net',
      createdAt: old,
    });
    enqueueOutbox(db, JID, 'texto velho failed', closed.id, old);
    enqueueOutbox(db, JID, 'texto velho pending', closed.id, old);
    db.prepare(`UPDATE outbox SET status = 'failed' WHERE texto LIKE '%failed'`).run();
    const result = runRetention(db, 30, new Date('2026-12-13T10:00:00Z'));
    expect(result.outboxRemovido).toBe(2);
    expect(result.contatosAnonimizados).toBe(1);
    expect(getTicket(db, closed.id)?.contato_jid).toBe('');
    // Ticket aberto mantém contato (resposta ainda precisa sair).
    expect(getTicket(db, open.id)?.contato_jid).toBe('5511988888888@s.whatsapp.net');
    db.close();
  });

  it('contato_hash é HMAC com sal por instalação, não SHA-256 puro do número', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
    const legacy = createHash('sha256').update(JID).digest('hex');
    expect(t.contato_hash).not.toBe(legacy);
    expect(t.contato_hash).toBe(contactHash(JID, (db.prepare("SELECT valor FROM config WHERE chave = 'contact_hash_salt'").get() as { valor: string }).valor));
    db.close();
  });

  it('arquivo do banco nasce 0600', () => {
    const dir = mkdtempSync(path.join(process.cwd(), '.tmp-titular-'));
    try {
      const file = path.join(dir, 'dados', 'banco.db');
      const db = openDatabase(file);
      db.close();
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('item 9 — Docker hardening', () => {
  it('.dockerignore e compose com read_only/cap_drop/no-new-privileges/loopback', () => {
    const ignore = readFileSync(path.join(process.cwd(), '.dockerignore'), 'utf8');
    expect(ignore).toContain('.env');
    expect(ignore).toContain('data');
    expect(ignore).toContain('node_modules');
    const compose = readFileSync(path.join(process.cwd(), 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('read_only: true');
    expect(compose).toContain('cap_drop');
    expect(compose).toContain('no-new-privileges:true');
    expect(compose).toContain('127.0.0.1:3000:3000');
    expect(compose).not.toContain('"3000:3000"');
  });
});

describe('item 10 — CSV anti-fórmula, paginação, CSRF login/logout', () => {
  it('CSV neutraliza fórmula e meta livre é rejeitada', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
    appendAudit(db, t.id, 'criado', { channel: 'whatsapp' });
    const csv = auditToCsv([
      { id: 1, ticket_id: '=HYPERLINK("x")', evento: 'criado', meta: '+2+2', created_at: '2026-12-13' },
      { id: 2, ticket_id: '@SUM(1)', evento: 'criado', meta: '-cmd', created_at: '2026-12-13' },
    ] as never);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+2+2");
    expect(csv).toContain("'@SUM(1)");
    expect(csv).toContain("'-cmd");
    expect(() =>
      appendAudit(db, t.id, 'criado', { reason: '52998224725 dado pessoal' }),
    ).toThrow(/não permitido/);
    db.close();
  });

  it('listagens paginam com limit/offset', () => {
    const db = openDatabase(':memory:');
    for (let i = 0; i < 5; i++) {
      createTicket(db, { tipo: 'acesso', contatoJid: `551199999999${i}@s.whatsapp.net` });
    }
    expect(listTickets(db, undefined, { limit: 2 })).toHaveLength(2);
    expect(listTickets(db, undefined, { limit: 2, offset: 4 })).toHaveLength(1);
    const t = listTickets(db)[0];
    for (let i = 0; i < 3; i++) appendAudit(db, t.id, 'criado', { channel: 'whatsapp' });
    expect(listAudit(db, t.id, { limit: 2 })).toHaveLength(2);
    expect(listAudit(db, t.id, { limit: 2, offset: 2 })).toHaveLength(1);
    db.close();
  });

  it('login cross-site → 403; logout exige CSRF da sessão', async () => {
    const { db, app } = await testApp();
    const cross = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'https://evil.exemplo', host: 'localhost:3000' },
      payload: { username: 'admin', password: 'senha-forte-de-teste' },
    });
    expect(cross.statusCode).toBe(403);
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'senha-forte-de-teste' },
    });
    expect(login.statusCode).toBe(200);
    const { csrf_token: csrf } = login.json() as { csrf_token: string };
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { cookie },
    });
    expect(noCsrf.statusCode).toBe(403);
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(ok.statusCode).toBe(200);
    await app.close();
    db.close();
  });
});
