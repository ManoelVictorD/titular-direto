import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db.js';
import { runRetention } from '../retention.js';
import { createTicket } from '../tickets.js';

describe('job de retenção (30 dias)', () => {
  it('apaga o texto das mensagens antigas e mantém os metadados', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    const oldDate = new Date('2026-10-01T10:00:00.000Z').toISOString();
    const newDate = new Date('2026-12-06T10:00:00.000Z').toISOString();
    db.prepare(
      `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'in', ?, ?)`,
    ).run(t.id, 'quero meus dados', oldDate);
    db.prepare(
      `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'out', ?, ?)`,
    ).run(t.id, 'resposta recente', newDate);
    const result = runRetention(db, 30, new Date('2026-12-06T10:00:00.000Z'));
    expect(result.mensagensApagadas).toBe(1);
    const rows = db
      .prepare('SELECT texto FROM mensagens ORDER BY created_at ASC')
      .all() as Array<{ texto: string | null }>;
    expect(rows[0].texto).toBeNull(); // antiga: só metadados ficam
    expect(rows[1].texto).toBe('resposta recente'); // recente: intacta
    db.close();
  });

  it('não apaga nada quando tudo está dentro do prazo', () => {
    const db = openDatabase(':memory:');
    const t = createTicket(db, { tipo: 'acesso', contatoJid: '5511999999999@s.whatsapp.net' });
    db.prepare(
      `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'in', ?, ?)`,
    ).run(t.id, 'quero meus dados', new Date('2026-12-06T10:00:00.000Z').toISOString());
    const result = runRetention(db, 30, new Date('2026-12-06T10:00:00.000Z'));
    expect(result.mensagensApagadas).toBe(0);
    db.close();
  });
});
