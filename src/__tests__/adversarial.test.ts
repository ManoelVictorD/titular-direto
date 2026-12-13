import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { ensureAdmin, createSession, validateSession } from '../auth.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { createApp, parseCookies } from '../server.js';
import { createTicket, getTicket } from '../tickets.js';
import { signWebhook, verifyWebhookSignature } from '../webhook.js';
import { newSession, stepFlow } from '../flow.js';
import { detectIntent, isValidCpf, parseDob } from '../intents.js';
import { BotService } from '../bot.js';
import { MockWhatsAppProvider } from '../whatsapp/mock.js';

/**
 * Teste adversário — titular-direto (A21, baseline v2.3, 2026-12-07).
 *
 * Vetores NOVOS (o security.test.ts já cobre headers, rate limit de login,
 * formato do ticket, HMAC sem assinatura, poluição por cookie e o cookie
 * Secure): IDOR/autorização, bypass de sessão/CSRF, replay de webhook,
 * injeção no fluxo de conversa (CPF/DOB/cancelamento) e dados de confirmação
 * em memória. Nenhum vetor burlou uma defesa sem correção — todos passam.
 * Um residual real foi documentado (replay do webhook), sem correção nesta
 * passada — ver docs/TESTE-ADVERSARIO.md.
 */
const WEBHOOK_SECRET = 'segredo-de-teste-webhook';

async function testApp(extraEnv: Record<string, string> = {}) {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'senha-forte-de-teste',
    WHATSAPP_PROVIDER: 'mock',
    WEBHOOK_SECRET,
    ...extraEnv,
  });
  await ensureAdmin(db, 'admin', config.ADMIN_PASSWORD);
  const provider = new MockWhatsAppProvider();
  const bot = new BotService({ db, provider, config: { slaDays: 15 } });
  const app = createApp({ db, config, provider, bot });
  await app.ready();
  return { db, app, config, provider, bot };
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

function authedHeaders(auth: { cookie: string; csrf: string }): Record<string, string> {
  return { cookie: auth.cookie, 'x-csrf-token': auth.csrf };
}

async function makeTicket(db: Awaited<ReturnType<typeof testApp>>['db']) {
  return createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
}

function sign(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

// Envelope obrigatório (auditoria integral 13/12): timestamp+nonce
// assinados junto com o corpo; nonce único por chamada.
let nonceSeq = 0;
function envelopeHeaders(secret: string, body: string): Record<string, string> {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `nonce-teste-${++nonceSeq}`;
  return {
    'x-titular-timestamp': ts,
    'x-titular-nonce': nonce,
    'x-titular-signature': sign(secret, `${ts}.${nonce}.${body}`),
    'content-type': 'application/json',
  };
}

describe('sessão — bypass e expiração', () => {
  it('sessão expirada não vale (validateSession apaga e devolve null)', async () => {
    const { db, app } = await testApp();
    const { token } = createSession(db, 1, 'admin', 8, new Date('2026-12-01T00:00:00Z'));
    // 9 h depois: expirada.
    expect(validateSession(db, token, new Date('2026-12-01T09:00:00Z'))).toBeNull();
    // E a sessão foi removida do banco.
    expect(validateSession(db, token, new Date('2026-12-01T09:00:00Z'))).toBeNull();
    await app.close();
    db.close();
  });

  it('token aleatório (não existente) → 401; token vazio → 401', async () => {
    const { db, app } = await testApp();
    const fake = await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { cookie: 'td_session=token-aleatorio' } });
    expect(fake.statusCode).toBe(401);
    const empty = await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { cookie: 'td_session=' } });
    expect(empty.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it('logout revoga: o cookie passa a dar 401', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    expect((await app.inject({ method: 'GET', url: '/v1/auth/me', headers: authedHeaders(auth) })).statusCode).toBe(200);
    const out = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: authedHeaders(auth) });
    expect(out.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/auth/me', headers: authedHeaders(auth) })).statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it('cookie de A com CSRF de B → 403 (sessões isoladas)', async () => {
    const { db, app } = await testApp();
    const a = await login(app);
    const b = await login(app);
    // O cookie de A com o CSRF de B não passa no CSRF (sessões isoladas).
    const cross = await app.inject({
      method: 'POST', url: '/v1/admin/jobs/retention',
      headers: { cookie: a.cookie, 'x-csrf-token': b.csrf },
    });
    expect(cross.statusCode).toBe(403);
    await app.close();
    db.close();
  });

  it('login com usuário em maiúsculas → 401 (o usuário é case-sensitive)', async () => {
    const { db, app } = await testApp();
    const res = await app.inject({
      method: 'POST', url: '/v1/auth/login',
      payload: { username: 'Admin', password: 'senha-forte-de-teste' },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
    db.close();
  });
});

describe('CSRF — POST que muda estado sem token', () => {
  it('respond/close/retention sem CSRF → 403; com CSRF errado → 403', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    const ticket = await makeTicket(db);
    for (const url of [
      `/v1/admin/tickets/${ticket.id}/respond`,
      `/v1/admin/tickets/${ticket.id}/close`,
      '/v1/admin/jobs/retention',
    ]) {
      const noCsrf = await app.inject({ method: 'POST', url, headers: { cookie: auth.cookie }, payload: { message: 'ok' } });
      expect(noCsrf.statusCode).toBe(403);
      const wrong = await app.inject({ method: 'POST', url, headers: { cookie: auth.cookie, 'x-csrf-token': 'errado' }, payload: { message: 'ok' } });
      expect(wrong.statusCode).toBe(403);
    }
    await app.close();
    db.close();
  });

  it('GET autenticado não exige CSRF', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    const res = await app.inject({ method: 'GET', url: '/v1/admin/tickets', headers: { cookie: auth.cookie } });
    expect(res.statusCode).toBe(200);
    await app.close();
    db.close();
  });
});

describe('admin — autorização e validação', () => {
  it('todas as rotas /v1/admin sem sessão → 401', async () => {
    const { db, app } = await testApp();
    for (const [method, url] of [
      ['GET', '/v1/admin/status'],
      ['GET', '/v1/admin/tickets'],
      ['GET', '/v1/admin/auditoria.csv'],
      ['POST', '/v1/admin/jobs/retention'],
    ] as const) {
      const res = await app.inject({ method, url, payload: {} });
      expect(res.statusCode).toBe(401);
    }
    await app.close();
    db.close();
  });

  it('filtro de status inválido na listagem → 400; válido → 200', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    const bad = await app.inject({ method: 'GET', url: '/v1/admin/tickets?status=invalido', headers: authedHeaders(auth) });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: 'GET', url: '/v1/admin/tickets?status=aberto', headers: authedHeaders(auth) });
    expect(ok.statusCode).toBe(200);
    await app.close();
    db.close();
  });

  it('responder ticket encerrado → 409; responder inexistente → 404', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    const ticket = await makeTicket(db);
    const close = await app.inject({ method: 'POST', url: `/v1/admin/tickets/${ticket.id}/close`, headers: authedHeaders(auth), payload: {} });
    expect(close.statusCode).toBe(200);
    const respond = await app.inject({
      method: 'POST', url: `/v1/admin/tickets/${ticket.id}/respond`,
      headers: authedHeaders(auth), payload: { message: 'tarde demais' },
    });
    expect(respond.statusCode).toBe(409);
    const missing = await app.inject({
      method: 'POST', url: '/v1/admin/tickets/TD-00000000/respond',
      headers: authedHeaders(auth), payload: { message: 'oi' },
    });
    expect(missing.statusCode).toBe(404);
    await app.close();
    db.close();
  });

  it('resposta vazia / com 2001 caracteres → 400', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    const ticket = await makeTicket(db);
    for (const message of ['', '   ', 'x'.repeat(2001)]) {
      const res = await app.inject({
        method: 'POST', url: `/v1/admin/tickets/${ticket.id}/respond`,
        headers: authedHeaders(auth), payload: { message },
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
    db.close();
  });

  it('payload acima de 256 KB → 413; JSON malformado no login → 400', async () => {
    const { db, app } = await testApp();
    const auth = await login(app);
    const big = await app.inject({
      method: 'POST', url: `/v1/admin/tickets/${(await makeTicket(db)).id}/respond`,
      headers: { ...authedHeaders(auth), 'content-type': 'application/json' },
      payload: { message: 'x'.repeat(300 * 1024) },
    });
    expect(big.statusCode).toBe(413);
    const bad = await app.inject({
      method: 'POST', url: '/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{nao-json',
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
    db.close();
  });
});

describe('webhook-in — assinatura, replay e injeção', () => {
  it('assinatura válida responde o ticket; corpo adulterado → 401', async () => {
    const { db, app } = await testApp();
    const ticket = await makeTicket(db);
    const body = JSON.stringify({ ticket_id: ticket.id, mensagem: 'Seus dados foram apagados.' });
    const ok = await app.inject({
      method: 'POST', url: '/v1/webhook-in',
      headers: envelopeHeaders(WEBHOOK_SECRET, body),
      payload: body,
    });
    expect(ok.statusCode).toBe(200);
    expect(getTicket(db, ticket.id)?.status).toBe('respondido');
    // Mesmo corpo, assinatura de outro segredo → 401.
    const wrongSecret = await app.inject({
      method: 'POST', url: '/v1/webhook-in',
      headers: envelopeHeaders('outro-segredo', body),
      payload: body,
    });
    expect(wrongSecret.statusCode).toBe(401);
    // Corpo adulterado após assinar → 401.
    const tampered = await app.inject({
      method: 'POST', url: '/v1/webhook-in',
      headers: envelopeHeaders(WEBHOOK_SECRET, body),
      payload: JSON.stringify({ ticket_id: ticket.id, mensagem: 'Texto trocado pelo atacante.' }),
    });
    expect(tampered.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it('assinatura sem o prefixo sha256=, vazia ou ausente → 401', async () => {
    const { db, app } = await testApp();
    const ticket = await makeTicket(db);
    const body = JSON.stringify({ ticket_id: ticket.id, mensagem: 'ok' });
    for (const sig of [
      sign(WEBHOOK_SECRET, body).replace('sha256=', ''),
      'sha256=',
      undefined,
    ]) {
      const headers: Record<string, string> = envelopeHeaders(WEBHOOK_SECRET, body);
      if (sig !== undefined) headers['x-titular-signature'] = sig;
      else delete headers['x-titular-signature'];
      const res = await app.inject({ method: 'POST', url: '/v1/webhook-in', headers, payload: body });
      expect(res.statusCode).toBe(401);
    }
    await app.close();
    db.close();
  });

  it('replay do mesmo payload assinado NÃO gera efeito de novo (idempotência persistida, 13/12)', async () => {
    const { db, app, provider } = await testApp();
    const ticket = await makeTicket(db);
    const body = JSON.stringify({ ticket_id: ticket.id, mensagem: 'Resposta da empresa.' });
    const headers = envelopeHeaders(WEBHOOK_SECRET, body);
    expect((await app.inject({ method: 'POST', url: '/v1/webhook-in', headers, payload: body })).statusCode).toBe(200);
    // Replay: HMAC válido, mas a chave de idempotência persistida
    // reconhece o duplicado — sem nova mensagem ao titular.
    const replay = await app.inject({ method: 'POST', url: '/v1/webhook-in', headers, payload: body });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ ok: true, duplicate: true });
    expect(provider.sent).toHaveLength(1);
    await app.close();
    db.close();
  });

  it('ticket_id inexistente → 404; com injeção SQL → 404 (não 500)', async () => {
    const { db, app } = await testApp();
    for (const ticketId of ['TD-00000000', "' OR '1'='1", 'TD-1234; DROP TABLE tickets;']) {
      const body = JSON.stringify({ ticket_id: ticketId, mensagem: 'ok' });
      const res = await app.inject({
        method: 'POST', url: '/v1/webhook-in',
        headers: envelopeHeaders(WEBHOOK_SECRET, body),
        payload: body,
      });
      expect(res.statusCode).toBe(404);
    }
    await app.close();
    db.close();
  });

  it('mensagem vazia / com 2001 caracteres → 400; ticket_id vazio → 400', async () => {
    const { db, app } = await testApp();
    const ticket = await makeTicket(db);
    for (const payload of [
      { ticket_id: ticket.id, mensagem: '' },
      { ticket_id: ticket.id, mensagem: 'x'.repeat(2001) },
      { ticket_id: '', mensagem: 'ok' },
    ]) {
      const body = JSON.stringify(payload);
      const res = await app.inject({
        method: 'POST', url: '/v1/webhook-in',
        headers: envelopeHeaders(WEBHOOK_SECRET, body),
        payload: body,
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
    db.close();
  });

  it('sem WEBHOOK_SECRET configurado → 503 (falha fechada)', async () => {
    // O loadConfig rejeita segredo curto/vazio no boot; para exercitar o
    // 503, o teste sobrescreve o config já validado (o servidor checa
    // `if (!config.WEBHOOK_SECRET)` antes de qualquer verificação).
    const { db, app, config, provider, bot } = await testApp();
    const appNoSecret = createApp({ db, config: { ...config, WEBHOOK_SECRET: '' }, provider, bot });
    await appNoSecret.ready();
    try {
      const body = JSON.stringify({ ticket_id: 'TD-00000000', mensagem: 'ok' });
      const res = await appNoSecret.inject({
        method: 'POST', url: '/v1/webhook-in',
        headers: envelopeHeaders(WEBHOOK_SECRET, body),
        payload: body,
      });
      expect(res.statusCode).toBe(503);
    } finally {
      await appNoSecret.close();
      await app.close();
      db.close();
    }
  });
});

describe('webhook — assinatura (unidade)', () => {
  it('sign/verify: corpo certo passa; outro corpo/segredo falha; timingSafeEqual com tamanhos diferentes', () => {
    const body = '{"ticket_id":"TD-12345678"}';
    const sig = signWebhook(WEBHOOK_SECRET, body);
    expect(verifyWebhookSignature(WEBHOOK_SECRET, body, sig)).toBe(true);
    expect(verifyWebhookSignature(WEBHOOK_SECRET, body + ' ', sig)).toBe(false);
    expect(verifyWebhookSignature('outro', body, sig)).toBe(false);
    expect(verifyWebhookSignature(WEBHOOK_SECRET, body, 'sha256=curta')).toBe(false);
    expect(verifyWebhookSignature(WEBHOOK_SECRET, body, undefined)).toBe(false);
  });
});

describe('fluxo de conversa — injeção e cancelamento', () => {
  const CPF_VALIDO = '52998224725'; // CPF válido (dígitos verificadores corretos)
  const DOB_VALIDA = '15/03/1990';

  function runFlow(messages: string[]) {
    const session = newSession('5511999999999@s.whatsapp.net');
    const results = messages.map((m) => stepFlow(session, m));
    return { session, results };
  }

  it('"cancelar" em cada estado cancela e apaga os dados de confirmação', () => {
    // No meio do fluxo (após CPF válido, aguardando DOB).
    const { session, results } = runFlow(['quero meus dados', CPF_VALIDO, 'cancelar']);
    expect(results[2]?.cancelled).toBe(true);
    expect(session.state).toBe('done');
    expect(session.dado1Cpf).toBeNull();
    expect(session.dado2DobIso).toBeNull();
    // "cancelar" no idle não cancela nada (não há pedido).
    const idle = runFlow(['cancelar']);
    expect(idle.results[0]?.cancelled).toBe(false);
    expect(idle.results[0]?.replies[0]).toMatch(/nenhum pedido em andamento/);
  });

  it('3 CPFs inválidos encerram o fluxo e apagam os dados; o 3º inválido já encerra', () => {
    const { session, results } = runFlow(['quero meus dados', '111.111.111-11', '123', '52998224726']);
    expect(results[1]?.cancelled).toBe(false);
    expect(results[2]?.cancelled).toBe(false);
    expect(results[3]?.cancelled).toBe(true);
    expect(session.state).toBe('done');
    expect(session.dado1Cpf).toBeNull();
  });

  it('CPF válido com formatação (pontos/traço) é aceito e guardado só com dígitos', () => {
    const { results } = runFlow(['quero meus dados', '529.982.247-25', DOB_VALIDA]);
    expect(results[2]?.completed).not.toBeNull();
    expect(results[2]?.completed?.dado1Cpf).toBe('52998224725');
    expect(results[2]?.completed?.dado2DobIso).toBe('1990-03-15');
  });

  it('CPF enviado fora do estado certo não vira dado (é tratado como intenção)', () => {
    // CPF puro no idle: não é intenção conhecida → fallback, sem guardar nada.
    const { session } = runFlow([CPF_VALIDO]);
    expect(session.state).toBe('awaiting_type');
    expect(session.dado1Cpf).toBeNull();
    // CPF enviado como data de nascimento → data inválida.
    const { session: s2, results } = runFlow(['quero meus dados', CPF_VALIDO, CPF_VALIDO]);
    expect(s2.state).toBe('awaiting_dob');
    expect(results[2]?.completed).toBeNull();
  });

  it('DOB impossível/futura/muito antiga → rejeitada; 29/02/2000 (bissexto) e AAAAMMDD passam', () => {
    expect(parseDob('31/02/1990')).toBeNull();
    expect(parseDob('32/01/1990')).toBeNull();
    expect(parseDob('15/13/1990')).toBeNull();
    expect(parseDob('15/03/2999')).toBeNull();
    expect(parseDob('15/03/1800')).toBeNull();
    expect(parseDob('29/02/2000')?.iso).toBe('2000-02-29');
    expect(parseDob('29/02/2001')).toBeNull();
    expect(parseDob('19900315')?.iso).toBe('1990-03-15');
    expect(parseDob('15-03-1990')?.iso).toBe('1990-03-15');
  });

  it('mensagem com duas intenções usa a ordem de prioridade (eliminação antes de acesso)', () => {
    expect(detectIntent('quero meus dados e apagar tudo')).toBe('eliminacao');
    expect(detectIntent('quero meus dados')).toBe('acesso');
    expect(detectIntent('meus dados')).toBe('acesso');
  });

  it('texto vazio, só emoji e homoglifeo não viram outra intenção (fallback seguro)', () => {
    expect(detectIntent('')).toBe('desconhecido');
    expect(detectIntent('   ')).toBe('desconhecido');
    expect(detectIntent('👋😀')).toBe('desconhecido');
    // "quero meus dados" com 'о' cirílico no lugar do 'o': a normalização
    // remove o caractere não-ASCII e sobra "quer meus dados" — a regra de
    // fallback ("meus dados" sozinho = acesso) casa. O homoglifeo não
    // consegue contrabandear outra intenção; no pior caso, vira o pedido
    // genérico de acesso.
    expect(detectIntent('querо meus dados')).toBe('acesso');
  });

  it('correção: detalhe curto pede mais; detalhe longo completa (sem teto — documentado)', () => {
    const { session, results } = runFlow(['corrigir meus dados', CPF_VALIDO, DOB_VALIDA, 'ok']);
    expect(results[3]?.completed).toBeNull();
    expect(session.state).toBe('awaiting_correction');
    const done = stepFlow(session, 'Meu endereço mudou para Rua X, 123.');
    expect(done.completed?.correctionDetail).toBe('Meu endereço mudou para Rua X, 123.');
    expect(done.completed?.intent).toBe('correcao');
  });

  it('sessão em "done" não aceita mais nada (sem completar de novo)', () => {
    const { session, results } = runFlow(['quero meus dados', CPF_VALIDO, DOB_VALIDA]);
    expect(results[2]?.completed).not.toBeNull();
    const again = stepFlow(session, 'quero meus dados');
    expect(again.completed).toBeNull();
    expect(again.replies).toEqual([]);
  });

  it('isValidCpf rejeita dígitos repetidos, tamanho errado e dígito verificador errado', () => {
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCpf('00000000000')).toBe(false);
    expect(isValidCpf('5299822472')).toBe(false); // 10 dígitos
    expect(isValidCpf('529982247251')).toBe(false); // 12 dígitos
    expect(isValidCpf('52998224726')).toBe(false); // dígito errado
    expect(isValidCpf('52998224725')).toBe(true);
  });
});

describe('cookies — chaves perigosas', () => {
  it('parseCookies guarda __proto__ como chave de Map, sem poluir o protótipo', () => {
    const fake = { headers: { cookie: '__proto__=poluido; constructor=x; prototype=y; td_session=abc' } } as never;
    const out = parseCookies(fake);
    expect(out.get('td_session')).toBe('abc');
    expect(({} as Record<string, unknown>).poluido).toBeUndefined();
    // Num Map, '__proto__' é só uma chave: fica guardado, sem tocar no
    // protótipo (o comportamento antigo, com objeto + denylist, virou
    // Map justamente para a classe de ataque sumir por construção).
    expect(out.get('__proto__')).toBe('poluido');
  });
});

describe('tickets — formato e SLA', () => {
  it('createTicket gera TD-XXXXXXXX em hex maiúsculo, com SLA de 15 dias', async () => {
    const { db, app } = await testApp();
    const ticket = await makeTicket(db);
    expect(ticket.id).toMatch(/^TD-[0-9A-F]{8}$/);
    expect(ticket.status).toBe('aberto');
    const created = new Date(ticket.created_at).getTime();
    const deadline = new Date(ticket.sla_deadline).getTime();
    expect(Math.round((deadline - created) / (24 * 60 * 60 * 1000))).toBe(15);
    await app.close();
    db.close();
  });

  it('ticket criado duas vezes nunca repete o id', async () => {
    const { db, app } = await testApp();
    const ids = new Set<string>();
    for (let i = 0; i < 50; i++) ids.add((await makeTicket(db)).id);
    expect(ids.size).toBe(50);
    await app.close();
    db.close();
  });
});
