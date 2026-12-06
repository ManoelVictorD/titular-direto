import { z } from 'zod';

/**
 * Configuração por variáveis de ambiente.
 * Falha fechada: sem senha de admin na primeira subida, ou webhook sem
 * segredo, o servidor se recusa a subir — nunca roda inseguro por padrão.
 */
const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    DATABASE_PATH: z.string().min(1).default('./data/titular-direto.db'),
    ADMIN_USERNAME: z.string().min(1).default('admin'),
    ADMIN_PASSWORD: z.string().optional(),
    WEBHOOK_URL: z.string().url().optional().or(z.literal('')),
    WEBHOOK_SECRET: z.string().optional(),
    WHATSAPP_PROVIDER: z.enum(['baileys', 'mock', 'cloud']).default('baileys'),
    SLA_DAYS: z.coerce.number().int().min(1).max(90).default(15),
    SLA_ALERT_DAYS: z.coerce.number().int().min(1).max(14).default(3),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(8),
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
  return cfg;
}
