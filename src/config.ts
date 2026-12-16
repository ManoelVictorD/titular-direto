import { z } from 'zod';

/**
 * Configuração por variáveis de ambiente.
 * Falha fechada: sem senha de admin na primeira subida, ou webhook sem
 * segredo, o servidor se recusa a subir — nunca roda inseguro por padrão.
 */
const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default('127.0.0.1'),
    DATABASE_PATH: z.string().min(1).default('./data/titular-direto.db'),
    // Cifra em repouso por campo (AES-256-GCM): 32 bytes base64/hex,
    // fora do banco. Sem ela, dado pessoal fica em claro no SQLite
    // (só permissão 0600) e a subida avisa — elevação 16/12.
    DATA_ENCRYPTION_KEY: z.string().optional().or(z.literal('')),
    ADMIN_USERNAME: z.string().min(1).default('admin'),
    ADMIN_PASSWORD: z.string().min(12, 'ADMIN_PASSWORD deve ter ao menos 12 caracteres').optional(),
    WEBHOOK_URL: z.string().url().optional().or(z.literal('')),
    WEBHOOK_SECRET: z.string().min(16, 'WEBHOOK_SECRET deve ter ao menos 16 caracteres').optional(),
    WHATSAPP_PROVIDER: z.enum(['baileys', 'mock', 'cloud']).default('baileys'),
    SLA_DAYS: z.coerce.number().int().min(1).max(90).default(15),
    SLA_ALERT_DAYS: z.coerce.number().int().min(1).max(14).default(3),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(8),
    SESSION_COOKIE_SECURE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.WEBHOOK_URL && !env.WEBHOOK_SECRET) {
      ctx.addIssue({
        code: 'custom',
        message:
          'WEBHOOK_SECRET é obrigatório quando WEBHOOK_URL está configurado (o repasse é assinado com HMAC-SHA256).',
        path: ['WEBHOOK_SECRET'],
      });
    }
    if (env.WEBHOOK_URL) {
      // CPF + data de nascimento trafegam no repasse: http:// em claro só
      // vale para localhost em desenvolvimento. O .url() do Zod já rejeita
      // URLs inválidas antes de chegar aqui.
      const u = new URL(env.WEBHOOK_URL);
      const local =
        u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]';
      if (u.username || u.password) {
        ctx.addIssue({
          code: 'custom',
          message: 'WEBHOOK_URL não pode conter usuário/senha embutidos na URL.',
          path: ['WEBHOOK_URL'],
        });
      }
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
        ctx.addIssue({
          code: 'custom',
          message:
            'WEBHOOK_URL deve usar HTTPS (allowlist de esquema) — CPF e data de nascimento trafegariam em claro (http:// só é permitido para localhost em desenvolvimento; outros esquemas são recusados).',
          path: ['WEBHOOK_URL'],
        });
      }
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Configuração inválida: ${details}`);
  }
  const cfg = parsed.data;
  if (cfg.WEBHOOK_URL === '') cfg.WEBHOOK_URL = undefined;
  if (cfg.DATA_ENCRYPTION_KEY === '') cfg.DATA_ENCRYPTION_KEY = undefined;
  if (cfg.DATA_ENCRYPTION_KEY) {
    // Valida formato já na subida (falha fechada, nunca cifra fraca).
    const raw = cfg.DATA_ENCRYPTION_KEY.trim();
    const bytes = /^[0-9a-fA-F]{64}$/.test(raw)
      ? Buffer.from(raw, 'hex').length
      : Buffer.from(raw, 'base64').length;
    if (bytes !== 32) {
      throw new Error(
        'DATA_ENCRYPTION_KEY inválida: precisa de 32 bytes (base64 ou hex). Gere com: openssl rand -base64 32',
      );
    }
  }
  return cfg;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Avisos de exposição para logar na subida (defaults seguros, desvio explícito avisa). */
export function configWarnings(cfg: AppConfig): string[] {
  const warnings: string[] = [];
  if (!LOOPBACK_HOSTS.has(cfg.HOST)) {
    warnings.push(
      'HOST expõe o painel além do loopback — garanta TLS/reverse-proxy e firewall; o padrão seguro é 127.0.0.1.',
    );
  }
  if (!cfg.DATA_ENCRYPTION_KEY) {
    warnings.push(
      'DATA_ENCRYPTION_KEY não configurada: contato/mensagens/outbox ficam em claro no SQLite (só permissão de arquivo). Configure 32 bytes base64/hex fora do banco para cifra em repouso AES-256-GCM.',
    );
  }
  if (cfg.WHATSAPP_PROVIDER === 'baileys') {
    warnings.push(
      'WHATSAPP_PROVIDER=baileys é API NÃO OFICIAL: risco de banimento do número e quebra por mudança de protocolo. Use número dedicado, volume baixo e humano; o caminho oficial é a Cloud API (docs/whatsapp-evolucao.md).',
    );
  }
  if (!cfg.SESSION_COOKIE_SECURE) {
    warnings.push(
      'SESSION_COOKIE_SECURE=false: cookie de sessão sem Secure (só aceitável em HTTP local de desenvolvimento); o padrão seguro é true.',
    );
  }
  return warnings;
}
