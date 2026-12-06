/**
 * Job de retenção (LGPD — minimização de dados).
 *
 * Apaga o texto das mensagens com mais de RETENTION_DAYS (padrão: 30 dias);
 * as linhas ficam, só com metadados (quem, quando, direção), para a
 * auditoria continuar completa. Também limpa outbox já enviado e sessões
 * expiradas. Roda 1x por dia no servidor e pode ser disparado manualmente
 * pelo painel.
 */
import type Database from 'better-sqlite3';

export interface RetentionResult {
  mensagensApagadas: number;
  outboxRemovido: number;
  sessoesRemovidas: number;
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
  const outbox = db
    .prepare(`DELETE FROM outbox WHERE status = 'sent' AND created_at < ?`)
    .run(cutoff);
  const sessoes = db
    .prepare(`DELETE FROM sessions WHERE expires_at < ?`)
    .run(now.toISOString());
  return {
    mensagensApagadas: mensagens.changes,
    outboxRemovido: outbox.changes,
    sessoesRemovidas: sessoes.changes,
  };
}
