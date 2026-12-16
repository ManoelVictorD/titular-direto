/**
 * Tickets: criação, SLA de 15 dias, transições de status.
 *
 * SLA — LGPD art. 18, § 3º: a confirmação de existência ou o acesso em
 * declaração clara e completa deve ser fornecido em até 15 dias contados
 * do requerimento. O sistema aplica 15 dias a TODOS os tipos de pedido,
 * como SLA operacional conservador (ver docs/lgpd-notas.md).
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { contactHashForDb, type TicketRow, type TicketStatus, type TicketType } from './db.js';
import { normalizePage, type PageOptions } from './audit.js';
import { decryptField, encryptField } from './atRest.js';

export const SLA_DAYS_DEFAULT = 15;

export function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

export function slaDaysLeft(ticket: TicketRow, now = new Date()): number {
  const ms = new Date(ticket.sla_deadline).getTime() - now.getTime();
  return Math.floor(ms / (24 * 60 * 60 * 1000));
}

export type SlaStatus = 'ok' | 'atencao' | 'vencido';

/** 'atencao' quando faltam SLA_ALERT_DAYS dias ou menos; 'vencido' após o prazo. */
export function slaStatus(
  ticket: TicketRow,
  now = new Date(),
  alertDays = 3,
): SlaStatus {
  if (ticket.status === 'respondido' || ticket.status === 'encerrado') return 'ok';
  const left = slaDaysLeft(ticket, now);
  if (left < 0) return 'vencido';
  if (left <= alertDays) return 'atencao';
  return 'ok';
}

export interface CreateTicketInput {
  tipo: TicketType;
  contatoJid: string;
  slaDays?: number;
  createdAt?: Date;
}

export function createTicket(
  db: Database.Database,
  input: CreateTicketInput,
): TicketRow {
  const created = (input.createdAt ?? new Date()).toISOString();
  const slaDays = input.slaDays ?? SLA_DAYS_DEFAULT;
  const insert = db.prepare(
    `INSERT INTO tickets (id, tipo, status, canal, contato_hash, contato_jid,
      created_at, sla_deadline, responded_at, closed_at, webhook_status, webhook_attempts)
     VALUES (@id, @tipo, @status, @canal, @contato_hash, @contato_jid,
      @created_at, @sla_deadline, @responded_at, @closed_at, @webhook_status, @webhook_attempts)`,
  );
  // Protocolo TD-XXXXXXXX (32 bits): colisão de PK não pode derrubar o
  // pedido — regenera e tenta de novo (retry limitado).
  for (let attempt = 0; attempt < 10; attempt++) {
    const row: TicketRow = {
      id: `TD-${randomUUID().slice(0, 8).toUpperCase()}`,
      tipo: input.tipo,
      status: 'aberto',
      canal: 'whatsapp',
      contato_hash: contactHashForDb(db, input.contatoJid),
      contato_jid: input.contatoJid,
      created_at: created,
      sla_deadline: addDays(created, slaDays),
      responded_at: null,
      closed_at: null,
      webhook_status: 'nao_configurado',
      webhook_attempts: 0,
    };
    try {
      insert.run({ ...row, contato_jid: encryptField(row.contato_jid) });
      return row;
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      const message = err instanceof Error ? err.message : '';
      const isCollision = code.startsWith('SQLITE_CONSTRAINT') || /UNIQUE/i.test(message);
      if (!isCollision || attempt === 9) throw err;
    }
  }
  throw new Error('Não foi possível gerar um protocolo único para o ticket.');
}

function decryptTicket(row: TicketRow | undefined): TicketRow | undefined {
  if (row) row.contato_jid = decryptField(row.contato_jid);
  return row;
}

export function getTicket(db: Database.Database, id: string): TicketRow | undefined {
  return decryptTicket(
    db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as TicketRow | undefined,
  );
}

export function listTickets(
  db: Database.Database,
  status?: string,
  page: PageOptions = {},
): TicketRow[] {
  const { limit, offset } = normalizePage(page, 200, 500);
  if (status) {
    return (db
      .prepare(
        'SELECT * FROM tickets WHERE status = ? ORDER BY sla_deadline ASC LIMIT ? OFFSET ?',
      )
      .all(status, limit, offset) as TicketRow[]).map((r) => decryptTicket(r)!);
  }
  return (db
    .prepare('SELECT * FROM tickets ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .all(limit, offset) as TicketRow[]).map((r) => decryptTicket(r)!);
}

export function setTicketStatus(
  db: Database.Database,
  id: string,
  status: TicketStatus,
  at?: Date,
): void {
  const now = (at ?? new Date()).toISOString();
  const extra =
    status === 'respondido'
      ? ', responded_at = @now'
      : status === 'encerrado'
        ? ', closed_at = @now'
        : '';
  db.prepare(`UPDATE tickets SET status = @status${extra} WHERE id = @id`).run({
    id,
    status,
    now,
  });
}

export function setWebhookResult(
  db: Database.Database,
  id: string,
  webhookStatus: string,
  attempts: number,
): void {
  db.prepare(
    'UPDATE tickets SET webhook_status = ?, webhook_attempts = ? WHERE id = ?',
  ).run(webhookStatus, attempts, id);
}

/** Vista pública do ticket para o painel: nunca expõe o JID completo. */
export function ticketToPublic(
  ticket: TicketRow,
  now = new Date(),
  alertDays = 3,
): Record<string, unknown> {
  const { contato_jid, contato_hash, ...rest } = ticket;
  void contato_jid;
  return {
    ...rest,
    contato_hash: contato_hash.slice(0, 12),
    sla_dias_restantes: slaDaysLeft(ticket, now),
    sla_status: slaStatus(ticket, now, alertDays),
  };
}
