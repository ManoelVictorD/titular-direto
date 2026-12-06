/**
 * Repasse por webhook aos sistemas da empresa.
 *
 * POST assinado com HMAC-SHA256 do corpo (header `X-Titular-Signature:
 * sha256=<hmac>`), timeout de 5 s, retry 3x com backoff. O payload contém
 * os 2 dados de confirmação — é o repasse para a empresa validar a
 * identidade nos próprios sistemas. O payload NUNCA é registrado em log
 * e nunca é persistido no banco.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { TicketType } from './db.js';

export interface WebhookPayload {
  ticket_id: string;
  tipo: TicketType;
  contato_hash: string;
  dados_confirmacao: {
    cpf: string;
    data_nascimento: string;
  };
  correcao: string | null;
  criado_em: string;
  sla_deadline: string;
}

export function signWebhook(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** Verifica a assinatura de um webhook recebido (ex.: /v1/webhook-in). */
export function verifyWebhookSignature(
  secret: string,
  body: string,
  signature: string | undefined,
): boolean {
  if (!signature) return false;
  const expected = signWebhook(secret, body);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface ForwardResult {
  ok: boolean;
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
}

export interface ForwardOptions {
  url: string;
  secret: string;
  payload: WebhookPayload;
  /** Backoff entre tentativas, em ms. Padrão: [1000, 5000, 25000]. */
  backoffMs?: number[];
  /** Timeout por tentativa, em ms. Padrão: 5000. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_BACKOFF = [1000, 5000, 25000];

/**
 * Envia o pedido à empresa. Retorna ok=false após esgotar as tentativas —
 * quem chama marca o ticket como `aguardando_empresa` (falha fechada:
 * nunca finge que repassou).
 */
export async function forwardTicket(opts: ForwardOptions): Promise<ForwardResult> {
  const backoff = opts.backoffMs ?? DEFAULT_BACKOFF;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const fetchFn = opts.fetchImpl ?? fetch;
  const body = JSON.stringify(opts.payload);
  const signature = signWebhook(opts.secret, body);
  let attempts = 0;
  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let i = 0; i <= backoff.length; i++) {
    attempts += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(opts.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-titular-signature': signature,
          'x-titular-event': 'pedido.titular',
        },
        body,
        signal: controller.signal,
      });
      lastStatus = res.status;
      if (res.ok) return { ok: true, attempts, lastStatus, lastError: null };
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'erro de rede';
    } finally {
      clearTimeout(timer);
    }
    if (i < backoff.length) {
      await new Promise((resolve) => setTimeout(resolve, backoff[i]));
    }
  }
  return { ok: false, attempts, lastStatus, lastError };
}
