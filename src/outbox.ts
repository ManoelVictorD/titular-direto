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
import { decryptField, encryptField } from './atRest.js';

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
    .run(ticketId, encryptField(toJid), encryptField(texto), now.toISOString(), now.toISOString());
  return Number(info.lastInsertRowid);
}

export function pendingOutbox(db: Database.Database, now = new Date()): OutboxRow[] {
  return (db
    .prepare(
      `SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at ASC`,
    )
    .all(now.toISOString()) as OutboxRow[]).map((r) => ({
    ...r,
    to_jid: decryptField(r.to_jid),
    texto: decryptField(r.texto),
  }));
}

export interface ProcessOutboxResult {
  sent: number;
  failed: number;
  pending: number;
}

/** Envia tudo que está vencido na fila. Retorna o resumo do que aconteceu. */
const CLAIM_STALE_MS = 5 * 60 * 1000;

/**
 * Envia tudo que está vencido na fila. CLAIM ATÔMICO: cada linha é
 * reivindicada com UPDATE ... WHERE status='pending' antes do envio —
 * chamadores concorrentes (timer, respond, webhook, bot) nunca enviam a
 * mesma mensagem duas vezes; quem perde o claim pula a linha. Claim
 * órfão (processo caiu no meio do envio) volta a 'pending' após 5 min.
 */
export async function processOutbox(
  db: Database.Database,
  provider: WhatsAppProvider,
  now = new Date(),
): Promise<ProcessOutboxResult> {
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS).toISOString();
  db.prepare(
    `UPDATE outbox SET status = 'pending', claimed_at = NULL
     WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at < ?)`,
  ).run(staleBefore);
  const rows = pendingOutbox(db, now);
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const claim = db
      .prepare(
        `UPDATE outbox SET status = 'sending', claimed_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(now.toISOString(), row.id);
    if (claim.changes === 0) continue; // outro chamador já reivindicou
    try {
      await provider.send(row.to_jid, row.texto);
      db.prepare(
        `UPDATE outbox SET status = 'sent', attempts = attempts + 1, claimed_at = NULL
         WHERE id = ? AND status = 'sending'`,
      ).run(row.id);
      sent += 1;
    } catch {
      const attempts = row.attempts + 1;
      if (attempts >= MAX_OUTBOX_ATTEMPTS) {
        db.prepare(
          `UPDATE outbox SET status = 'failed', attempts = ?, claimed_at = NULL
           WHERE id = ? AND status = 'sending'`,
        ).run(attempts, row.id);
        failed += 1;
      } else {
        const delay = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)];
        const next = new Date(now.getTime() + delay).toISOString();
        db.prepare(
          `UPDATE outbox SET status = 'pending', attempts = ?, next_attempt_at = ?, claimed_at = NULL
           WHERE id = ? AND status = 'sending'`,
        ).run(attempts, next, row.id);
      }
    }
  }
  const pending = pendingOutbox(db, now).length;
  return { sent, failed, pending };
}
