import { describe, expect, it } from 'vitest';
import { appendAudit, auditToCsv, listAudit } from '../audit.js';
import { openDatabase } from '../db.js';
import { createTicket } from '../tickets.js';

describe('auditoria — só metadados, nunca dado pessoal', () => {
  it('registra eventos em ordem e exporta CSV', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    appendAudit(db, t.id, 'criado', { channel: 'whatsapp' });
    appendAudit(db, t.id, 'repassado', { webhook_status: 'entregue', attempts: 1 });
    const rows = listAudit(db, t.id);
    expect(rows.map((r) => r.evento)).toEqual(['criado', 'repassado']);
    const csv = auditToCsv(rows);
    expect(csv).toContain('ticket_id,evento,meta,created_at');
    expect(csv).toContain(t.id);
    db.close();
  });

  it('rejeita chave de meta fora da allowlist', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    expect(() =>
      appendAudit(db, t.id, 'criado', { cpf: '52998224725' } as never),
    ).toThrow(/não permitida/);
    expect(listAudit(db, t.id)).toHaveLength(0);
    db.close();
  });

  it('nenhum evento contém os dados marcados do titular', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'correcao', contatoJid: '5511999999999@s.whatsapp.net' });
    // Dados "marcados": se qualquer um deles aparecer na auditoria, o teste falha.
    const marked = [
      '52998224725',
      '529.982.247-25',
      '1990-03-15',
      '15/03/1990',
      'Rua dos Testes Marcados 123',
      '5511999999999',
      'Fulano Marcado',
    ];
    appendAudit(db, t.id, 'criado', { channel: 'whatsapp' });
    appendAudit(db, t.id, 'repassado', { webhook_status: 'entregue', attempts: 1 });
    appendAudit(db, t.id, 'respondido', { actor: 'admin', channel: 'whatsapp' });
    const dump = JSON.stringify(listAudit(db, t.id));
    for (const marker of marked) {
      expect(dump).not.toContain(marker);
    }
    db.close();
  });

  it('o número do titular não aparece em claro nem como hash parcial no CSV', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511987654321@s.whatsapp.net' });
    appendAudit(db, t.id, 'criado', { channel: 'whatsapp' });
    const csv = auditToCsv(listAudit(db));
    expect(csv).not.toContain('5511987654321');
    expect(csv).not.toContain('987654321');
    db.close();
  });
});
