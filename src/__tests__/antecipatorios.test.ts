// Testes antecipatórios (A109): metamórfico, golden e combinatorial/DST.
import { describe, expect, it } from 'vitest';
import { addDays, slaDaysLeft, slaStatus, SLA_DAYS_DEFAULT } from '../tickets.js';
import type { TicketRow } from '../db.js';

function ticket(status: TicketRow['status'], deadline: string): TicketRow {
  return {
    id: 'TD-TESTE',
    tipo: 'acesso',
    status,
    contato_hash: 'hash',
    contato_mascarado: '***',
    created_at: '2026-12-01T00:00:00.000Z',
    sla_deadline: deadline,
    webhook_status: 'entregue',
  } as unknown as TicketRow;
}

describe('antecipatório metamórfico: tempo passando nunca aumenta SLA restante', () => {
  it('dias restantes decrescem com o relógio', () => {
    const t = ticket('aberto', '2026-12-16T00:00:00.000Z');
    let anterior = Infinity;
    for (let d = 0; d <= 20; d++) {
      const left = slaDaysLeft(t, new Date(Date.UTC(2026, 11, 1 + d)));
      expect(left).toBeLessThanOrEqual(anterior);
      anterior = left;
    }
  });
});

describe('antecipatório golden: SLA de 15 dias', () => {
  it('prazo = criação + 15 dias', () => {
    expect(SLA_DAYS_DEFAULT).toBe(15);
    expect(addDays('2026-12-01T00:00:00.000Z', SLA_DAYS_DEFAULT)).toBe('2026-12-16T00:00:00.000Z');
  });
});

describe('antecipatório combinatorial/DST: status × dias restantes', () => {
  it('respondido/encerrado sempre ok; aberto vencido após prazo', () => {
    const agora = new Date('2026-12-20T12:00:00.000Z');
    for (const status of ['respondido', 'encerrado'] as const) {
      expect(slaStatus(ticket(status, '2026-12-16T00:00:00.000Z'), agora)).toBe('ok');
    }
    expect(slaStatus(ticket('aberto', '2026-12-16T00:00:00.000Z'), agora)).toBe('vencido');
    expect(slaStatus(ticket('aberto', '2026-12-22T00:00:00.000Z'), agora)).toBe('atencao');
    expect(slaStatus(ticket('aberto', '2027-01-10T00:00:00.000Z'), agora)).toBe('ok');
  });
});
