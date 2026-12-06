/**
 * Auditoria append-only — SÓ metadados, nunca dado pessoal.
 *
 * Cada evento registra: ticket, tipo de evento, quando, e um objeto `meta`
 * com chaves de uma allowlist fechada (status, tentativas, canal, ator).
 * CPF, data de nascimento, texto de mensagem e número de telefone NUNCA
 * entram aqui. A função rejeita chaves fora da allowlist — e a suíte de
 * testes verifica, com dados marcados, que nenhum evento contém dado pessoal.
 */
import type Database from 'better-sqlite3';
import type { AuditEvent, AuditRow } from './db.js';

const ALLOWED_META_KEYS = new Set([
  'status',
  'webhook_status',
  'attempts',
  'channel',
  'actor',
  'reason',
]);

export type AuditMeta = Partial<Record<string, string | number | boolean>>;

export function appendAudit(
  db: Database.Database,
  ticketId: string,
  evento: AuditEvent,
  meta: AuditMeta = {},
  at?: Date,
): AuditRow {
  for (const key of Object.keys(meta)) {
    if (!ALLOWED_META_KEYS.has(key)) {
      throw new Error(
        `Chave de auditoria não permitida: "${key}". A auditoria aceita só metadados (allowlist).`,
      );
    }
  }
  const row = {
    ticket_id: ticketId,
    evento,
    meta: JSON.stringify(meta),
    created_at: (at ?? new Date()).toISOString(),
  };
  const info = db
    .prepare(
      'INSERT INTO auditoria (ticket_id, evento, meta, created_at) VALUES (@ticket_id, @evento, @meta, @created_at)',
    )
    .run(row);
  return { id: Number(info.lastInsertRowid), ...row } as AuditRow;
}

export function listAudit(
  db: Database.Database,
  ticketId?: string,
): AuditRow[] {
  if (ticketId) {
    return db
      .prepare('SELECT * FROM auditoria WHERE ticket_id = ? ORDER BY created_at ASC, id ASC')
      .all(ticketId) as AuditRow[];
  }
  return db
    .prepare('SELECT * FROM auditoria ORDER BY created_at ASC, id ASC')
    .all() as AuditRow[];
}

/** Exporta o registro de auditoria como CSV (só metadados — seguro para exportar). */
export function auditToCsv(rows: AuditRow[]): string {
  const esc = (v: string): string =>
    /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const lines = ['id,ticket_id,evento,meta,created_at'];
  for (const r of rows) {
    lines.push(
      [String(r.id), r.ticket_id, r.evento, r.meta, r.created_at]
        .map(esc)
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}
