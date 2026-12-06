/**
 * Autenticação do painel de administração.
 *
 * - Senha em Argon2id (nunca em claro). Na primeira subida, a senha vem de
 *   ADMIN_PASSWORD e é convertida em hash; depois, só o hash existe.
 * - Sessão por token aleatório (128 bits), guardado como SHA-256, com
 *   expiração (padrão: 8 h). Cookie HttpOnly + SameSite=Lax.
 * - CSRF: token por sessão, exigido em todo POST que muda estado.
 * - Rate limit de login em memória: 5 tentativas por IP em 15 min.
 */
import { createHash, randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import type Database from 'better-sqlite3';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function ensureAdmin(
  db: Database.Database,
  username: string,
  passwordFromEnv: string | undefined,
): Promise<void> {
  const existing = db.prepare('SELECT id FROM admins WHERE username = ?').get(username);
  if (existing) return;
  if (!passwordFromEnv) {
    throw new Error(
      'ADMIN_PASSWORD não configurado: defina a senha do painel no .env antes da primeira subida (falha fechada).',
    );
  }
  const passwordHash = await argon2.hash(passwordFromEnv, { type: argon2.argon2id });
  db.prepare(
    'INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)',
  ).run(username, passwordHash, new Date().toISOString());
}

export async function verifyAdminPassword(
  db: Database.Database,
  username: string,
  password: string,
): Promise<boolean> {
  const row = db
    .prepare('SELECT password_hash FROM admins WHERE username = ?')
    .get(username) as { password_hash: string } | undefined;
  if (!row) return false;
  try {
    return await argon2.verify(row.password_hash, password);
  } catch {
    return false;
  }
}

export interface SessionInfo {
  id: string;
  adminId: number;
  username: string;
  csrfToken: string;
  expiresAt: string;
}

export function createSession(
  db: Database.Database,
  adminId: number,
  username: string,
  ttlHours = 8,
  now = new Date(),
): { token: string; session: SessionInfo } {
  const token = randomBytes(16).toString('hex');
  const csrfToken = randomBytes(16).toString('hex');
  const id = randomBytes(8).toString('hex');
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, admin_id, token_hash, csrf_token, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, adminId, hashToken(token), csrfToken, expiresAt, now.toISOString());
  return {
    token,
    session: { id, adminId, username, csrfToken, expiresAt },
  };
}

export function validateSession(
  db: Database.Database,
  token: string | undefined,
  now = new Date(),
): SessionInfo | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT s.id, s.admin_id AS adminId, s.csrf_token AS csrfToken, s.expires_at AS expiresAt,
              a.username AS username
       FROM sessions s JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token)) as
    | { id: string; adminId: number; csrfToken: string; expiresAt: string; username: string }
    | undefined;
  if (!row) return null;
  if (new Date(row.expiresAt).getTime() <= now.getTime()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return null;
  }
  return row;
}

export function deleteSession(db: Database.Database, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

/** Rate limit simples em memória para o login (5 tentativas / 15 min por chave). */
export class LoginRateLimiter {
  private attempts = new Map<string, number[]>();
  constructor(
    private readonly maxAttempts = 5,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const list = (this.attempts.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.maxAttempts) {
      this.attempts.set(key, list);
      return false;
    }
    list.push(now);
    this.attempts.set(key, list);
    return true;
  }
}
