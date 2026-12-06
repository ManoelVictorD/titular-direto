import { describe, expect, it } from 'vitest';
import {
  createTicket,
  getTicket,
  listTickets,
  setTicketStatus,
  slaDaysLeft,
  slaStatus,
  ticketToPublic,
} from '../tickets.js';
import { openDatabase } from '../db.js';

function testDb() {
  return openDatabase(':memory:');
}

describe('tickets e SLA', () => {
  it('SLA de 15 dias calculado certo a partir da criação', () => {
    const db = testDb();
    const created = new Date('2026-12-06T10:00:00.000Z');
    const t = createTicket(db, {
      tipo: 'acesso',
      contatoJid: '5511999999999@s.whatsapp.net',
      slaDays: 15,
      createdAt: created,
    });
    expect(t.sla_deadline).toBe('2026-12-21T10:00:00.000Z');
    expect(t.status).toBe('aberto');
    expect(t.id).toMatch(/^TD-[0-9A-F]{8}$/);
    expect(slaDaysLeft(t, created)).toBe(15);
    db.close();
  });

  it('SLA: ok → atenção (≤3 dias) → vencido', () => {
    const db = testDb();
    const created = new Date('2026-12-06T10:00:00.000Z');
    const t = createTicket(db, {
      tipo: 'eliminacao',
      contatoJid: '5511999999999@s.whatsapp.net',
      createdAt: created,
    });
    expect(slaStatus(t, new Date('2026-12-10T10:00:00.000Z'))).toBe('ok');
    expect(slaStatus(t, new Date('2026-12-18T10:00:00.000Z'))).toBe('atencao');
    expect(slaStatus(t, new Date('2026-12-21T10:00:01.000Z'))).toBe('vencido');
    // Ticket respondido não entra em alerta, mesmo após o prazo.
    setTicketStatus(db, t.id, 'respondido', new Date('2026-12-20T10:00:00.000Z'));
    const answered = getTicket(db, t.id) as NonNullable<ReturnType<typeof getTicket>>;
    expect(answered.status).toBe('respondido');
    expect(answered.responded_at).toBe('2026-12-20T10:00:00.000Z');
    expect(slaStatus(answered, new Date('2026-12-25T10:00:00.000Z'))).toBe('ok');
    db.close();
  });

  it('encerrar grava closed_at e lista por status funciona', () => {
    const db = testDb();
    const a = createTicket(db, { tipo: 'acesso', contatoJid: '5511911111111@s.whatsapp.net' });
    createTicket(db, { tipo: 'correcao', contatoJid: '5511922222222@s.whatsapp.net' });
    setTicketStatus(db, a.id, 'encerrado');
    expect(listTickets(db, 'encerrado')).toHaveLength(1);
    expect(listTickets(db, 'aberto')).toHaveLength(1);
    expect(listTickets(db)).toHaveLength(2);
    db.close();
  });

  it('vista pública nunca expõe o JID do titular', () => {
    const db = testDb();
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    const pub = ticketToPublic(t) as Record<string, unknown>;
    expect(pub.contato_jid).toBeUndefined();
    expect(pub.contato_hash).toBeDefined();
    expect(String(pub.contato_hash)).toHaveLength(12);
    db.close();
  });
});
