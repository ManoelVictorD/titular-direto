/**
 * Fila de envio persistida (tabela `outbox`).
 *
 * A mensagem de resposta ao titular nunca se perde se o processo cair:
 * ela é gravada no banco antes de tentar enviar. O processador tenta
 * de novo com backoff; após 5 tentativas, marca como `failed` e o painel
 * mostra o problema (falha fechada, sem sumiço silencioso).
 */
import type Database from 'better-sqlite3';
import type { OutboxRow } from './db.js';
import type { WhatsAppProvider } from './whatsapp/provider.js';

export const MAX_OUTBOX_ATTEMPTS = 5;
const RETRY_BACKOFF_MS = [5_000, 30_000, 120_000, 300_000];

export function enqueueOutbox(
  db: Database.Database,
  toJid: string,
  texto: string,
  ticketId: string | null = null,
  now = new Date(),
): number {
  const info = db
    .prepare(
      `INSERT INTO outbox (ticket_id, to_jid, texto, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
    )
    .run(ticketId, toJid, texto, now.toISOString(), now.toISOString());
  return Number(info.lastInsertRowid);
}

export function pendingOutbox(db: Database.Database, now = new Date()): OutboxRow[] {
  return db
    .prepare(
      `SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at ASC`,
    )
    .all(now.toISOString()) as OutboxRow[];
}

export interface ProcessOutboxResult {
  sent: number;
  failed: number;
  pending: number;
}

/** Envia tudo que está vencido na fila. Retorna o resumo do que aconteceu. */
export async function processOutbox(
  db: Database.Database,
  provider: WhatsAppProvider,
  now = new Date(),
): Promise<ProcessOutboxResult> {
  const rows = pendingOutbox(db, now);
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await provider.send(row.to_jid, row.texto);
      db.prepare(`UPDATE outbox SET status = 'sent', attempts = attempts + 1 WHERE id = ?`).run(
        row.id,
      );
      sent += 1;
    } catch {
      const attempts = row.attempts + 1;
      if (attempts >= MAX_OUTBOX_ATTEMPTS) {
        db.prepare(
          `UPDATE outbox SET status = 'failed', attempts = ? WHERE id = ?`,
        ).run(attempts, row.id);
        failed += 1;
      } else {
        const delay = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)];
        const next = new Date(now.getTime() + delay).toISOString();
        db.prepare(
          `UPDATE outbox SET attempts = ?, next_attempt_at = ? WHERE id = ?`,
        ).run(attempts, next, row.id);
      }
    }
  }
  const pending = pendingOutbox(db, now).length;
  return { sent, failed, pending };
}
