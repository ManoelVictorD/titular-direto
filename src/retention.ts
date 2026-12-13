/**
 * Job de retenção (LGPD — minimização de dados).
 *
 * Após RETENTION_DAYS (padrão: 30 dias):
 * - texto das mensagens apagado (linhas ficam só com metadados);
 * - outbox removida em QUALQUER status (sent/failed/pending/sending) —
 *   o texto da resposta não fica guardado para sempre numa fila travada;
 * - contato_jid de tickets encerrados/respondidos anonimizado ('') —
 *   o número em claro não fica para sempre; tickets ainda abertos
 *   mantêm o contato porque a resposta ainda precisa ser enviada;
 * - chaves de idempotência do webhook e de dedupe de mensagens expiram.
 * Sessões expiradas também são limpas. Roda 1x por dia no servidor e
 * pode ser disparado manualmente pelo painel.
 */
import type Database from 'better-sqlite3';

export interface RetentionResult {
  mensagensApagadas: number;
  outboxRemovido: number;
  sessoesRemovidas: number;
  contatosAnonimizados: number;
  chavesExpiradas: number;
}

export function runRetention(
  db: Database.Database,
  retentionDays = 30,
  now = new Date(),
): RetentionResult {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const mensagens = db
    .prepare(
      `UPDATE mensagens SET texto = NULL WHERE created_at < ? AND texto IS NOT NULL`,
    )
    .run(cutoff);
  const outbox = db.prepare(`DELETE FROM outbox WHERE created_at < ?`).run(cutoff);
  const contatos = db
    .prepare(
      `UPDATE tickets SET contato_jid = ''
       WHERE contato_jid <> ''
         AND status IN ('encerrado', 'respondido')
         AND COALESCE(closed_at, responded_at, created_at) < ?`,
    )
    .run(cutoff);
  const webhookKeys = db
    .prepare(`DELETE FROM webhook_events WHERE created_at < ?`)
    .run(cutoff);
  const inboundKeys = db
    .prepare(`DELETE FROM inbound_messages WHERE created_at < ?`)
    .run(cutoff);
  const sessoes = db
    .prepare(`DELETE FROM sessions WHERE expires_at < ?`)
    .run(now.toISOString());
  return {
    mensagensApagadas: mensagens.changes,
    outboxRemovido: outbox.changes,
    sessoesRemovidas: sessoes.changes,
    contatosAnonimizados: contatos.changes,
    chavesExpiradas: webhookKeys.changes + inboundKeys.changes,
  };
}
