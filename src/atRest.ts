/**
 * Cifra em repouso por campo (elevação 16/12/2026).
 *
 * O SQLite guarda contato_jid, texto de mensagens e outbox — dado
 * pessoal do titular. Com DATA_ENCRYPTION_KEY configurada (32 bytes
 * em base64 ou hex, fora do banco), esses campos são gravados com
 * AES-256-GCM (IV aleatório por campo, tag de autenticação) no
 * formato `enc:v1:<base64(iv|tag|ciphertext)>`. Linhas legadas em
 * claro são migradas na abertura do banco; leitura de linha cifrada
 * sem chave falha fechada (nunca devolve ciphertext como se fosse
 * texto). Sem chave, o comportamento antigo permanece (compatível),
 * mas a subida avisa em voz alta — ver configWarnings.
 *
 * Limite honesto: metadados (status, datas, hashes, auditoria) seguem
 * em claro no arquivo; isto não é SQLCipher. A proteção completa do
 * arquivo continua sendo permissão 0600/0700 + disco cifrado do host
 * (docs/THREAT-MODEL.md).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';
let activeKey: Buffer | null = null;

export function parseEncryptionKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  if (buf.length !== 32) {
    throw new Error(
      'DATA_ENCRYPTION_KEY inválida: precisa de 32 bytes (base64 de 44 chars ou hex de 64). Gere com: openssl rand -base64 32',
    );
  }
  return buf;
}

export function configureAtRestKey(key: Buffer | null): void {
  activeKey = key;
}

export function atRestEnabled(): boolean {
  return activeKey !== null;
}

export function isEncrypted(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function encryptField(value: string): string;
export function encryptField(value: string | null): string | null;
export function encryptField(value: string | null): string | null {
  if (value === null || value === '' || !activeKey || isEncrypted(value)) return value;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', activeKey, iv, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64');
}

export function decryptField(value: string): string;
export function decryptField(value: string | null): string | null;
export function decryptField(value: string | null): string | null {
  if (value === null || !isEncrypted(value)) return value;
  if (!activeKey) {
    throw new Error(
      'Campo cifrado em repouso, mas DATA_ENCRYPTION_KEY não está configurada — recuso devolver ciphertext.',
    );
  }
  const raw = Buffer.from(value.slice(PREFIX.length), 'base64');
  if (raw.length < 28) throw new Error('Campo cifrado truncado — recuso decifrar.');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', activeKey, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
