import { describe, expect, it } from 'vitest';
import { ensureAdmin } from '../auth.js';
import { BotService } from '../bot.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { createApp, parseCookies } from '../server.js';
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
  return { db, app };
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
  return { csrf: body.csrf_token, cookie: cookie.split(';')[0] };
}

describe('camadas adicionais de segurança', () => {
  it('respostas carregam security headers (CSP restritiva)', async () => {
    const { db, app } = await testApp();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['strict-transport-security']).toBeTruthy();
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const csp = String(res.headers['content-security-policy'] ?? '');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    await app.close();
    db.close();
  });

  it('após 5 logins errados, o 6º é bloqueado (429) com Retry-After', async () => {
    const { db, app } = await testApp();
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { username: 'admin', password: 'errada' },
      });
      expect(r.statusCode).toBe(401);
    }
    const blocked = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'errada' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    await app.close();
    db.close();
  });

  it('ticket com id fora do formato -> 400', async () => {
    const { db, app } = await testApp();
    const { cookie } = await login(app);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/tickets/123',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
    const res2 = await app.inject({
      method: 'GET',
      url: '/v1/admin/tickets/TD-zzzzzzzz',
      headers: { cookie },
    });
    expect(res2.statusCode).toBe(400);
    await app.close();
    db.close();
  });

  it('ticket com id válido mas inexistente -> 404', async () => {
    const { db, app } = await testApp();
    const { cookie } = await login(app);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/tickets/TD-ABCDEF01',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
    db.close();
  });

  it('webhook-in sem assinatura continua 401 (HMAC verificado)', async () => {
    const { db, app } = await testApp({
      WEBHOOK_URL: 'https://empresa.exemplo/webhook',
      WEBHOOK_SECRET: 'segredo-de-teste',
    });
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhook-in',
      payload: { ticket_id: t.id, mensagem: 'Atendido.' },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
    db.close();
  });
});

describe('parseCookies (prototype pollution)', () => {
  it('Cookie com __proto__ não polui Object.prototype', async () => {
    const { db, app } = await testApp();
    const res = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: '__proto__=polluted; td_session=abc' },
    });
    expect(res.statusCode).toBe(401);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // Unidade: __proto__ vira chave do Map (não polui) e a normal é lida.
    const parsed = parseCookies({ headers: { cookie: 'td_session=abc; __proto__=x; constructor=y' } } as never);
    expect(parsed.get('td_session')).toBe('abc');
    expect(parsed.get('__proto__')).toBe('x');
    await app.close();
    db.close();
  });
});

describe('cookie de sessão (B1)', () => {
  it('login com SESSION_COOKIE_SECURE=true emite cookie Secure', async () => {
    const { db, app } = await testApp({ SESSION_COOKIE_SECURE: 'true' });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'senha-forte-de-teste' },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'] ?? '')).toContain('Secure');
    await app.close();
    db.close();
  });

  it('por padrão o cookie TEM Secure (default seguro, auditoria 13/12)', async () => {
    const { db, app } = await testApp();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'senha-forte-de-teste' },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'] ?? '')).toContain('Secure');
    await app.close();
    db.close();
  });

  it('SESSION_COOKIE_SECURE=false explícito remove o Secure (HTTP local)', async () => {
    const { db, app } = await testApp({ SESSION_COOKIE_SECURE: 'false' });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'senha-forte-de-teste' },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'] ?? '')).not.toContain('Secure');
    await app.close();
    db.close();
  });
});
