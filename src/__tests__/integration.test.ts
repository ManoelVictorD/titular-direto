import { describe, expect, it, vi } from 'vitest';
import { listAudit } from '../audit.js';
import { BotService } from '../bot.js';
import { openDatabase } from '../db.js';
import { listTickets } from '../tickets.js';
import { verifyWebhookSignature } from '../webhook.js';
import { MockWhatsAppProvider } from '../whatsapp/mock.js';

const JID = '5511999999999@s.whatsapp.net';
const CPF = '529.982.247-25';
const DOB = '15/03/1990';

describe('integração — Baileys mockado, fluxo completo', () => {
  it('mensagem entra → ticket criado → webhook HMAC disparado → resposta no WhatsApp', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const captured: Array<{ url: string; body: string; signature: string }> = [];
    const fetchImpl = vi.fn().mockImplementation(async (url: string, init: RequestInit) => {
      captured.push({
        url,
        body: init.body as string,
        signature: (init.headers as Record<string, string>)['x-titular-signature'],
      });
      return new Response('{}', { status: 200 });
    });
    const bot = new BotService({
      db,
      provider,
      config: {
        webhookUrl: 'https://empresa.exemplo/webhook',
        webhookSecret: 'segredo-da-empresa',
        slaDays: 15,
        webhookBackoffMs: [0, 0, 0],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    });
    await bot.start();

    await provider.receive(JID, 'quero meus dados');
    await provider.receive(JID, CPF);
    await provider.receive(JID, DOB);

    const tickets = listTickets(db);
    expect(tickets).toHaveLength(1);
    expect(tickets[0].tipo).toBe('acesso');
    expect(tickets[0].status).toBe('aberto');
    expect(tickets[0].webhook_status).toBe('entregue');

    // Webhook disparado com HMAC válido e com os dados de confirmação.
    expect(captured).toHaveLength(1);
    expect(
      verifyWebhookSignature('segredo-da-empresa', captured[0].body, captured[0].signature),
    ).toBe(true);
    const payload = JSON.parse(captured[0].body) as Record<string, unknown>;
    expect(payload.ticket_id).toBe(tickets[0].id);
    expect(payload.dados_confirmacao).toEqual({
      cpf: '52998224725',
      data_nascimento: '1990-03-15',
    });

    // O titular recebeu a confirmação com o protocolo — sem nenhum dado pessoal.
    const confirmacao = provider.sent[provider.sent.length - 1];
    expect(confirmacao.to).toBe(JID);
    expect(confirmacao.text).toContain(tickets[0].id);
    expect(confirmacao.text).toContain('15 dias');
    expect(confirmacao.text).not.toContain('52998224725');
    expect(confirmacao.text).not.toContain('1990-03-15');

    // Os dados de confirmação NÃO estão persistidos em lugar nenhum do banco.
    const dump = JSON.stringify({
      tickets: db.prepare('SELECT * FROM tickets').all(),
      mensagens: db.prepare('SELECT * FROM mensagens').all(),
      auditoria: db.prepare('SELECT * FROM auditoria').all(),
      outbox: db.prepare('SELECT * FROM outbox').all(),
    });
    expect(dump).not.toContain('52998224725');
    expect(dump).not.toContain('529.982.247-25');
    expect(dump).not.toContain('1990-03-15');
    expect(dump).not.toContain('15/03/1990');

    // Auditoria tem os eventos certos, sem dado pessoal.
    const events = listAudit(db, tickets[0].id).map((r) => r.evento);
    expect(events).toEqual(['criado', 'repassado']);
    await bot.stop();
    db.close();
  });

  it('sem webhook configurado → ticket fica aguardando_empresa (falha fechada)', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const bot = new BotService({
      db,
      provider,
      config: { slaDays: 15 },
    });
    await bot.start();
    await provider.receive(JID, 'apaga tudo');
    await provider.receive(JID, CPF);
    await provider.receive(JID, DOB);
    const tickets = listTickets(db);
    expect(tickets).toHaveLength(1);
    expect(tickets[0].status).toBe('aguardando_empresa');
    expect(tickets[0].webhook_status).toBe('nao_configurado');
    const confirmacao = provider.sent[provider.sent.length - 1];
    expect(confirmacao.text).toContain(tickets[0].id);
    await bot.stop();
    db.close();
  });

  it('webhook fora do ar → ticket fica aguardando_empresa, não some', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    const fetchImpl = vi.fn().mockResolvedValue(new Response('erro', { status: 500 }));
    const bot = new BotService({
      db,
      provider,
      config: {
        webhookUrl: 'https://empresa.exemplo/webhook',
        webhookSecret: 'segredo',
        slaDays: 15,
        webhookBackoffMs: [0, 0, 0],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    });
    await bot.start();
    await provider.receive(JID, 'quero meus dados');
    await provider.receive(JID, CPF);
    await provider.receive(JID, DOB);
    const tickets = listTickets(db);
    expect(tickets[0].status).toBe('aguardando_empresa');
    expect(tickets[0].webhook_status).toBe('falhou');
    expect(tickets[0].webhook_attempts).toBe(4);
    await bot.stop();
    db.close();
  });

  it('resposta que falha no envio fica na outbox e é reenviada depois', async () => {
    const db = openDatabase(':memory:');
    const provider = new MockWhatsAppProvider();
    provider.failNextSends(1);
    const bot = new BotService({ db, provider, config: { slaDays: 15 } });
    await bot.start();
    await provider.receive(JID, 'oi');
    // A saudação falhou no envio: nada enviado, mas 1 item pendente na outbox.
    expect(provider.sent).toHaveLength(0);
    const pending = db
      .prepare(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'`)
      .get() as { n: number };
    expect(pending.n).toBe(1);
    // Na próxima tentativa, o envio funciona.
    const { processOutbox } = await import('../outbox.js');
    const result = await processOutbox(db, provider, new Date(Date.now() + 60_000));
    expect(result.sent).toBe(1);
    expect(provider.sent).toHaveLength(1);
    await bot.stop();
    db.close();
  });
});
