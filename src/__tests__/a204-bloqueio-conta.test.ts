// A204 (2027-01-01): ESP-11 teste de mecanismo de bloqueio de conta
// (OWASP WSTG-ATHN-03) e ESP-14 ramificacoes do LoginRateLimiter.
// Conta descartavel de teste: 5 senhas erradas vindas de origens
// diferentes bloqueiam a conta, a senha correta e recusada durante
// o bloqueio e o desbloqueio por tempo devolve o acesso. CAPTCHA
// nao substitui o bloqueio neste produto.
import { describe, expect, it } from 'vitest';
import { LoginRateLimiter, ensureAdmin } from '../auth.js';
import { BotService } from '../bot.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { createApp } from '../server.js';
import { MockWhatsAppProvider } from '../whatsapp/mock.js';

async function testApp() {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    ADMIN_PASSWORD: 'senha-forte-de-teste',
    WHATSAPP_PROVIDER: 'mock',
  });
  await ensureAdmin(db, 'admin', config.ADMIN_PASSWORD);
  const provider = new MockWhatsAppProvider();
  const bot = new BotService({ db, provider, config: { slaDays: 15 } });
  const app = createApp({ db, config, provider, bot });
  await app.ready();
  return { db, app };
}

describe('A204 ESP-11 bloqueio por conta', () => {
  it('falhas distribuidas bloqueiam a conta e a senha correta espera', async () => {
    const { db, app } = await testApp();
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({
        method: 'POST', url: '/v1/auth/login',
        remoteAddress: `203.0.113.${10 + i}`,
        payload: { username: 'admin', password: 'errada' },
      });
      expect(r.statusCode).toBe(401);
    }
    const correta = await app.inject({
      method: 'POST', url: '/v1/auth/login',
      remoteAddress: '198.51.100.7',
      payload: { username: 'admin', password: 'senha-forte-de-teste' },
    });
    expect(correta.statusCode).toBe(429);
    expect(Number(correta.headers['retry-after'])).toBeGreaterThan(0);
    await app.close(); db.close();
  });

  it('sucesso antes do limiar limpa a conta', async () => {
    const { db, app } = await testApp();
    for (let i = 0; i < 4; i++) {
      await app.inject({ method: 'POST', url: '/v1/auth/login',
        remoteAddress: `203.0.113.${30 + i}`,
        payload: { username: 'admin', password: 'errada' } });
    }
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/login',
      remoteAddress: '198.51.100.9',
      payload: { username: 'admin', password: 'senha-forte-de-teste' } });
    expect(ok.statusCode).toBe(200);
    await app.close(); db.close();
  });
});

describe('A204 ESP-14 ramificacoes do LoginRateLimiter', () => {
  it('limiar, bloqueio, expiracao, reincidencia e sucesso', () => {
    const lim = new LoginRateLimiter();
    const t0 = 1_000_000;
    expect(lim.isBlocked('conta:x', t0)).toBe(false);
    expect(lim.retryAfterSeconds('conta:x', t0)).toBe(0);
    for (let i = 0; i < 5; i++) lim.recordFailure('conta:x', t0 + i);
    expect(lim.isBlocked('conta:x', t0 + 10)).toBe(true);
    expect(lim.retryAfterSeconds('conta:x', t0 + 10)).toBeGreaterThan(0);
    // Tentativa durante o bloqueio nao estende o prazo.
    lim.recordFailure('conta:x', t0 + 60_000);
    const fim = t0 + 4 + 15 * 60 * 1000;
    expect(lim.isBlocked('conta:x', fim + 1)).toBe(false);
    // Reincidencia dentro da hora dobra para 60 minutos.
    for (let i = 0; i < 5; i++) lim.recordFailure('conta:x', fim + 2 + i);
    expect(lim.isBlocked('conta:x', fim + 30 * 60 * 1000)).toBe(true);
    lim.recordSuccess('conta:x');
    expect(lim.isBlocked('conta:x', fim + 30 * 60 * 1000)).toBe(false);
  });
});
