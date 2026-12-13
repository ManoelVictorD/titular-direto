import { describe, expect, it } from 'vitest';
import { ensureAdmin } from '../auth.js';
import { BotService } from '../bot.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { createApp } from '../server.js';
import { createTicket } from '../tickets.js';
import { MockWhatsAppProvider } from '../whatsapp/mock.js';

async function testApp(extraEnv: Record<string, string> = {}) {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    ADMIN_PASSWORD: 'senha-forte-de-teste',
    WHATSAPP_PROVIDER: 'mock',
    ...extraEnv,
  });
  await ensureAdmin(db, 'admin', config.ADMIN_PASSWORD);
  const provider = new MockWhatsAppProvider();
  const bot = new BotService({ db, provider, config: { slaDays: 15 } });
  const app = createApp({ db, config, provider, bot });
  await app.ready();
  return { db, app, provider };
}

async function login(app: Awaited<ReturnType<typeof testApp>>['app']) {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/login',
    payload: { username: 'admin', password: 'senha-forte-de-teste' },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { csrf_token: string };
  const cookie = (res.headers['set-cookie'] as string | string[] | undefined)?.toString() ?? '';
  const sessionCookie = cookie.split(';')[0];
  return { csrf: body.csrf_token, cookie: sessionCookie };
}

describe('API do painel (auth, CSRF, tickets)', () => {
  it('health responde ok', async () => {
    const { db, app } = await testApp();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, webhook_configurado: false });
    await app.close();
    db.close();
  });

  it('login com senha errada → 401; sem login → 401 no painel', async () => {
    const { db, app } = await testApp();
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'errada' },
    });
    expect(bad.statusCode).toBe(401);
    const anon = await app.inject({ method: 'GET', url: '/v1/admin/tickets' });
    expect(anon.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it('cookie malformado não dá 500: sessão inválida → 401 (A10)', async () => {
    // Achado da auditoria 11/12/2026: decodeURIComponent('%') levanta
    // URIError e o Fastify devolvia 500. Agora a parte inválida é
    // descartada e a sessão segue sem ela → 401.
    const { db, app } = await testApp();
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/tickets',
      headers: { cookie: 'td_session=%' },
    });
    expect(res.statusCode).toBe(401);
    const res2 = await app.inject({
      method: 'GET',
      url: '/v1/admin/tickets',
      headers: { cookie: 'td_session=%zz; outro=ok' },
    });
    expect(res2.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it('login certo → lista tickets; POST sem CSRF → 403; com CSRF → funciona', async () => {
    const { db, app, provider } = await testApp();
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    const { csrf, cookie } = await login(app);

    const list = await app.inject({
      method: 'GET',
      url: '/v1/admin/tickets',
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(1);

    const noCsrf = await app.inject({
      method: 'POST',
      url: `/v1/admin/tickets/${t.id}/respond`,
      headers: { cookie },
      payload: { message: 'Olá' },
    });
    expect(noCsrf.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: `/v1/admin/tickets/${t.id}/respond`,
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { message: 'Seus dados seguem em anexo.' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().ticket.status).toBe('respondido');
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].text).toContain('Seus dados seguem em anexo.');

    const csv = await app.inject({
      method: 'GET',
      url: '/v1/admin/auditoria.csv',
      headers: { cookie },
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('respondido');
    await app.close();
    db.close();
  });

  it('webhook-in sem segredo configurado → 503 (endpoint desativado)', async () => {
    const { db, app, provider } = await testApp();
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    const body = JSON.stringify({ ticket_id: t.id, mensagem: 'Pedido atendido.' });
    const noSig = await app.inject({
      method: 'POST',
      url: '/v1/webhook-in',
      payload: JSON.parse(body),
    });
    expect(noSig.statusCode).toBe(503);
    expect(provider.sent).toHaveLength(0);
    await app.close();
    db.close();
  });

  it('webhook-in com segredo configurado e HMAC certo → responde ao titular', async () => {
    const { db, app, provider } = await testApp({
      WEBHOOK_URL: 'https://empresa.exemplo/webhook',
      WEBHOOK_SECRET: 'segredo-de-teste-16',
    });
    const { signWebhookEnvelope } = await import('../webhook.js');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    const body = JSON.stringify({ ticket_id: t.id, mensagem: 'Pedido atendido.' });
    // Sem assinatura → 401, mesmo com o segredo configurado.
    const noSig = await app.inject({
      method: 'POST',
      url: '/v1/webhook-in',
      payload: JSON.parse(body),
    });
    expect(noSig.statusCode).toBe(401);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhook-in',
      headers: (() => { const ts = String(Math.floor(Date.now() / 1000)); return { 'x-titular-timestamp': ts, 'x-titular-nonce': 'nonce-server-1', 'x-titular-signature': signWebhookEnvelope('segredo-de-teste-16', ts, 'nonce-server-1', body) }; })(),
      payload: JSON.parse(body),
    });
    expect(res.statusCode).toBe(200);
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].text).toContain('Pedido atendido.');
    const updated = (await import('../tickets.js')).getTicket(db, t.id);
    expect(updated?.status).toBe('respondido');
    await app.close();
    db.close();
  });
});

describe('configuração (falha fechada)', () => {
  it('webhook sem segredo é rejeitado na carga da config', () => {
    expect(() =>
      loadConfig({ WEBHOOK_URL: 'https://empresa.exemplo/webhook' }),
    ).toThrow(/WEBHOOK_SECRET/);
  });

  it('provedor inválido é rejeitado', () => {
    expect(() => loadConfig({ WHATSAPP_PROVIDER: 'telegram' })).toThrow();
  });

  it('webhook http:// (não-localhost) é rejeitado — CPF/DOB em claro', () => {
    expect(() =>
      loadConfig({
        WEBHOOK_URL: 'http://empresa.exemplo/webhook',
        WEBHOOK_SECRET: 'segredo-de-teste-16',
      }),
    ).toThrow(/HTTPS/);
  });

  it('webhook http://localhost é aceito (desenvolvimento)', () => {
    expect(() =>
      loadConfig({
        WEBHOOK_URL: 'http://localhost:4000/hook',
        WEBHOOK_SECRET: 'segredo-de-teste-16',
      }),
    ).not.toThrow();
  });

  it('ADMIN_PASSWORD com menos de 12 caracteres é rejeitada', () => {
    expect(() => loadConfig({ ADMIN_PASSWORD: 'curta123' })).toThrow(/12/);
  });

  it('WEBHOOK_SECRET com menos de 16 caracteres é rejeitado', () => {
    expect(() =>
      loadConfig({
        WEBHOOK_URL: 'https://empresa.exemplo/webhook',
        WEBHOOK_SECRET: 'curto',
      }),
    ).toThrow(/16/);
  });
});
