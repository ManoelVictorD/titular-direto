import { createHash, createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  atRestEnabled,
  configureAtRestKey,
  decryptField,
  encryptField,
  isEncrypted,
  parseEncryptionKey,
} from './atRest.js';

export type TicketType = 'acesso' | 'correcao' | 'eliminacao' | 'oposicao';
export type TicketStatus =
  | 'aberto'
  | 'aguardando_empresa'
  | 'respondido'
  | 'encerrado';
export type AuditEvent =
  | 'criado'
  | 'repassado'
  | 'aguardando_empresa'
  | 'respondido'
  | 'encerrado'
  | 'webhook_falhou';

export interface TicketRow {
  id: string;
  tipo: TicketType;
  status: TicketStatus;
  canal: string;
  contato_hash: string;
  /** JID do WhatsApp — necessário para responder ao titular. Nunca sai do servidor (o painel exibe só máscara). */
  contato_jid: string;
  created_at: string;
  sla_deadline: string;
  responded_at: string | null;
  closed_at: string | null;
  webhook_status: string;
  webhook_attempts: number;
}

export interface MensagemRow {
  id: number;
  ticket_id: string;
  direcao: 'in' | 'out';
  /** Texto da mensagem. NULL quando a mensagem era dado de confirmação (nunca persistido) ou após a retenção de 30 dias. */
  texto: string | null;
  created_at: string;
}

export interface AuditRow {
  id: number;
  ticket_id: string;
  evento: AuditEvent;
  /** JSON com METADADOS apenas (status, tentativas, canal). Nunca dado pessoal. */
  meta: string;
  created_at: string;
}

export interface OutboxRow {
  id: number;
  ticket_id: string | null;
  to_jid: string;
  texto: string;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  next_attempt_at: string;
  created_at: string;
  claimed_at: string | null;
}

/**
 * Hash do contato. Com `secret` (sal por instalação, ver contactHashForDb)
 * é HMAC-SHA256: sem o sal, um dicionário de números de telefone não
 * consegue reverter o hash. Sem secret mantém o SHA-256 legado — só para
 * compatibilidade de leitura; código novo deve usar contactHashForDb.
 */
export function contactHash(jid: string, secret?: string): string {
  const normalized = jid.toLowerCase().trim();
  return secret
    ? createHmac('sha256', secret).update(normalized).digest('hex')
    : createHash('sha256').update(normalized).digest('hex');
}

const contactSaltCache = new WeakMap<Database.Database, string>();

/**
 * Sal/HMAC por instalação, gerado uma vez e guardado na tabela `config`
 * (nunca sai do servidor). Na primeira geração, os contato_hash legados
 * (SHA-256 sem sal) são recalculados a partir do contato_jid ainda presente.
 */
export function contactHashForDb(db: Database.Database, jid: string): string {
  let salt = contactSaltCache.get(db);
  if (!salt) {
    const row = db
      .prepare("SELECT valor FROM config WHERE chave = 'contact_hash_salt'")
      .get() as { valor: string } | undefined;
    if (row) {
      salt = row.valor;
    } else {
      salt = randomBytes(32).toString('hex');
      db.prepare(
        "INSERT OR IGNORE INTO config (chave, valor) VALUES ('contact_hash_salt', ?)",
      ).run(salt);
      const stored = db
        .prepare("SELECT valor FROM config WHERE chave = 'contact_hash_salt'")
        .get() as { valor: string };
      salt = stored.valor;
      const legacy = db
        .prepare("SELECT id, contato_jid FROM tickets WHERE contato_jid <> ''")
        .all() as Array<{ id: string; contato_jid: string }>;
      const update = db.prepare('UPDATE tickets SET contato_hash = ? WHERE id = ?');
      for (const t of legacy) update.run(contactHash(decryptField(t.contato_jid), salt), t.id);
    }
    contactSaltCache.set(db, salt);
  }
  return contactHash(jid, salt);
}

/** Máscara para exibição no painel: +55 ••• ••• ••42 (nunca o número completo). */
export function maskContact(jid: string): string {
  if (!jid) return '••• (removido pela retenção)';
  const digits = jid.replace(/\D/g, '');
  const tail = digits.slice(-2);
  return `+${digits.slice(0, 2) || '??'} ••• ••• ••${tail}`;
}

export function openDatabase(dbPath: string, encryptionKey?: string): Database.Database {
  configureAtRestKey(parseEncryptionKey(encryptionKey));
  if (dbPath !== ':memory:') {
    // Diretório de dados só do dono (0700): o banco guarda contato_jid.
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true, mode: 0o700 });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      tipo TEXT NOT NULL CHECK (tipo IN ('acesso','correcao','eliminacao','oposicao')),
      status TEXT NOT NULL CHECK (status IN ('aberto','aguardando_empresa','respondido','encerrado')),
      canal TEXT NOT NULL DEFAULT 'whatsapp',
      contato_hash TEXT NOT NULL,
      contato_jid TEXT NOT NULL,
      created_at TEXT NOT NULL,
      sla_deadline TEXT NOT NULL,
      responded_at TEXT,
      closed_at TEXT,
      webhook_status TEXT NOT NULL DEFAULT 'nao_configurado',
      webhook_attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_tickets_status_deadline ON tickets(status, sla_deadline);
    CREATE INDEX IF NOT EXISTS idx_tickets_contato_hash ON tickets(contato_hash);

    CREATE TABLE IF NOT EXISTS mensagens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT NOT NULL REFERENCES tickets(id),
      direcao TEXT NOT NULL CHECK (direcao IN ('in','out')),
      texto TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mensagens_ticket ON mensagens(ticket_id, created_at);

    CREATE TABLE IF NOT EXISTS auditoria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT NOT NULL REFERENCES tickets(id),
      evento TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auditoria_ticket ON auditoria(ticket_id, created_at);

    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT REFERENCES tickets(id),
      to_jid TEXT NOT NULL,
      texto TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      claimed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox(status, next_attempt_at);

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL REFERENCES admins(id),
      token_hash TEXT NOT NULL,
      csrf_token TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS config (
      chave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    );

    -- Anti-replay do webhook de retorno: chave de idempotência persistida.
    CREATE TABLE IF NOT EXISTS webhook_events (
      idempotency_key TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Dedupe de mensagens recebidas (redelivery do provedor): só o hash
    -- de contato+messageId, nunca o texto.
    CREATE TABLE IF NOT EXISTS inbound_messages (
      dedupe_key TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
  `);
  migrateOutbox(db);
  migrateAtRest(db);
  if (dbPath !== ':memory:') {
    // Banco (e WAL/SHM) só do dono: 0600. Best-effort em FS sem POSIX.
    for (const suffix of ['', '-wal', '-shm']) {
      const file = dbPath + suffix;
      if (existsSync(file)) {
        try { chmodSync(file, 0o600); } catch { /* FS sem permissões POSIX */ }
      }
    }
  }
  return db;
}

/**
 * Migração de bancos antigos: a outbox ganha o status 'sending' (claim
 * atômico anti-duplicado) e a coluna claimed_at. O CHECK antigo não aceita
 * 'sending', então a tabela é reconstruída preservando as linhas.
 */
function migrateOutbox(db: Database.Database): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbox'")
    .get() as { sql: string } | undefined;
  if (!row) return;
  const columns = db.prepare('PRAGMA table_info(outbox)').all() as Array<{ name: string }>;
  const hasClaimedAt = columns.some((c) => c.name === 'claimed_at');
  if (row.sql.includes("'sending'")) {
    if (!hasClaimedAt) db.exec('ALTER TABLE outbox ADD COLUMN claimed_at TEXT');
    return;
  }
  db.exec(`
    CREATE TABLE outbox_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT REFERENCES tickets(id),
      to_jid TEXT NOT NULL,
      texto TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      claimed_at TEXT
    );
    INSERT INTO outbox_new (id, ticket_id, to_jid, texto, status, attempts, next_attempt_at, created_at, claimed_at)
      SELECT id, ticket_id, to_jid, texto, status, attempts, next_attempt_at, created_at, NULL FROM outbox;
    DROP TABLE outbox;
    ALTER TABLE outbox_new RENAME TO outbox;
    CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox(status, next_attempt_at);
  `);
}

/**
 * Migração cifra-em-repouso (16/12): com chave configurada, linhas
 * legadas em claro de tickets/mensagens/outbox são cifradas na
 * abertura. Idempotente; sem chave, não toca em nada.
 */
function migrateAtRest(db: Database.Database): void {
  if (!atRestEnabled()) return;
  const cifrar = (tabela: string, coluna: string, idColuna: string) => {
    const rows = db
      .prepare(`SELECT ${idColuna} AS id, ${coluna} AS valor FROM ${tabela} WHERE ${coluna} IS NOT NULL AND ${coluna} <> ''`)
      .all() as Array<{ id: string | number; valor: string }>;
    const update = db.prepare(`UPDATE ${tabela} SET ${coluna} = ? WHERE ${idColuna} = ?`);
    for (const row of rows) {
      if (!isEncrypted(row.valor)) update.run(encryptField(row.valor), row.id);
    }
  };
  db.transaction(() => {
    cifrar('tickets', 'contato_jid', 'id');
    cifrar('mensagens', 'texto', 'id');
    cifrar('outbox', 'to_jid', 'id');
    cifrar('outbox', 'texto', 'id');
  })();
}
