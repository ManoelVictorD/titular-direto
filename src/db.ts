import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';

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
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  next_attempt_at: string;
  created_at: string;
}

/** SHA-256 do contato — é o que aparece no log de auditoria, nunca o número. */
export function contactHash(jid: string): string {
  return createHash('sha256').update(jid.toLowerCase().trim()).digest('hex');
}

/** Máscara para exibição no painel: +55 ••• ••• ••42 (nunca o número completo). */
export function maskContact(jid: string): string {
  const digits = jid.replace(/\D/g, '');
  const tail = digits.slice(-2);
  return `+${digits.slice(0, 2) || '??'} ••• ••• ••${tail}`;
}

export function openDatabase(path: string): Database.Database {
  const db = new Database(path);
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
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      created_at TEXT NOT NULL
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
  `);
  return db;
}
