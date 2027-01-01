/**
 * Autenticação do painel de administração.
 *
 * - Senha em Argon2id (nunca em claro). Na primeira subida, a senha vem de
 *   ADMIN_PASSWORD e é convertida em hash; depois, só o hash existe.
 * - Sessão por token aleatório (128 bits), guardado como SHA-256, com
 *   expiração (padrão: 8 h). Cookie HttpOnly + SameSite=Lax.
 * - CSRF: token por sessão, exigido em todo POST que muda estado.
 * - Rate limit de login em memória: 5 tentativas por IP em 15 min, com
 *   bloqueio progressivo (15 min; 60 min em reincidência na última hora).
 */
import { createHash, randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import type Database from 'better-sqlite3';

// Hash Argon2id de uma senha descartável, só para equalizar o timing do
// login quando o usuário não existe (não é credencial de ninguém).
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$cnPdVUy+f9Ze/q3ZooRFUA$bMxvMtGiLSiRxrhkuqiHId53MhWzycOUyc6Z2JK6qfE';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface EnsureAdminResult {
  created: boolean;
  /** true quando ADMIN_PASSWORD mudou: hash trocado e sessões revogadas. */
  rotated: boolean;
}

/**
 * Cria o admin na primeira subida. ROTAÇÃO: se o admin já existe e
 * ADMIN_PASSWORD está definido e DIFERE da senha atual, a senha é
 * rotacionada (novo hash Argon2) e TODAS as sessões do admin são
 * revogadas — trocar a senha no .env e reiniciar é o procedimento de
 * rotação. Se a senha do .env é a atual, nada muda. Sem ADMIN_PASSWORD
 * e com admin existente, segue com o hash guardado.
 */
export async function ensureAdmin(
  db: Database.Database,
  username: string,
  passwordFromEnv: string | undefined,
): Promise<EnsureAdminResult> {
  const existing = db.prepare('SELECT id FROM admins WHERE username = ?').get(username) as
    | { id: number }
    | undefined;
  if (existing) {
    if (!passwordFromEnv) return { created: false, rotated: false };
    const currentOk = await verifyAdminPassword(db, username, passwordFromEnv);
    if (currentOk) return { created: false, rotated: false };
    await rotateAdminPassword(db, username, passwordFromEnv);
    return { created: false, rotated: true };
  }
  if (!passwordFromEnv) {
    throw new Error(
      'ADMIN_PASSWORD não configurado: defina a senha do painel no .env antes da primeira subida (falha fechada).',
    );
  }
  const passwordHash = await argon2.hash(passwordFromEnv, { type: argon2.argon2id });
  db.prepare(
    'INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)',
  ).run(username, passwordHash, new Date().toISOString());
  return { created: true, rotated: false };
}

/** Troca a senha do admin e revoga todas as sessões dele. */
export async function rotateAdminPassword(
  db: Database.Database,
  username: string,
  newPassword: string,
): Promise<void> {
  if (newPassword.length < 12) {
    throw new Error('ADMIN_PASSWORD deve ter pelo menos 12 caracteres.');
  }
  const row = db.prepare('SELECT id FROM admins WHERE username = ?').get(username) as
    | { id: number }
    | undefined;
  if (!row) throw new Error(`Admin não encontrado: ${username}`);
  const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(passwordHash, row.id);
  db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(row.id);
}

export async function verifyAdminPassword(
  db: Database.Database,
  username: string,
  password: string,
): Promise<boolean> {
  const row = db
    .prepare('SELECT password_hash FROM admins WHERE username = ?')
    .get(username) as { password_hash: string } | undefined;
  if (!row) {
    // Dummy hash: usuário inexistente paga o mesmo custo Argon2 de um
    // usuário real — sem enumeração de usuários por timing.
    try {
      await argon2.verify(DUMMY_PASSWORD_HASH, password);
    } catch {
      /* resultado descartado de propósito */
    }
    return false;
  }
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

/**
 * Rate limit de login em memória, com bloqueio PROGRESSIVO:
 * 5 tentativas falhas por IP e por conta em 15 min -> bloqueio
 * de 15 min nas duas chaves (A204 ESP-11, WSTG-ATHN-03);
 * se houver outro bloqueio na última hora, o bloqueio seguinte é de 60 min.
 * O sucesso limpa o contador. CAPTCHA não foi adotado (sem provedor externo
 * e sem segredo de terceiros neste projeto auto-hospedado — ver THREAT-MODEL).
 *
 * Uso: `isBlocked(chave)` antes de validar a senha; `recordFailure(chave)`
 * só quando a senha está errada; `recordSuccess(chave)` no login certo.
 * (A versão anterior contava até o login certo como tentativa — corrigido.)
 */
export class LoginRateLimiter {
  private attempts = new Map<
    string,
    { failures: number[]; blockedUntil: number; lastBlockAt: number; blocks: number }
  >();

  constructor(
    private readonly maxAttempts = 5,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly firstBlockMs = 15 * 60 * 1000,
    private readonly repeatBlockMs = 60 * 60 * 1000,
  ) {}

  isBlocked(key: string, now = Date.now()): boolean {
    const entry = this.attempts.get(key);
    if (!entry) return false;
    return now < entry.blockedUntil;
  }

  /** Segundos até o fim do bloqueio (0 se não bloqueado) — para `Retry-After`. */
  retryAfterSeconds(key: string, now = Date.now()): number {
    const entry = this.attempts.get(key);
    if (!entry || now >= entry.blockedUntil) return 0;
    return Math.max(0, Math.ceil((entry.blockedUntil - now) / 1000));
  }

  recordFailure(key: string, now = Date.now()): void {
    let entry = this.attempts.get(key);
    if (!entry) {
      entry = { failures: [], blockedUntil: 0, lastBlockAt: 0, blocks: 0 };
      this.attempts.set(key, entry);
    }
    if (now < entry.blockedUntil) return; // já bloqueado: não estende por tentativa
    entry.failures = entry.failures.filter((t) => now - t < this.windowMs);
    entry.failures.push(now);
    if (entry.failures.length >= this.maxAttempts) {
      const repeat = entry.blocks > 0 && now - entry.lastBlockAt < 60 * 60 * 1000;
      entry.blocks += 1;
      entry.lastBlockAt = now;
      entry.blockedUntil = now + (repeat ? this.repeatBlockMs : this.firstBlockMs);
      entry.failures = [];
    }
  }

  recordSuccess(key: string): void {
    this.attempts.delete(key);
  }
}
