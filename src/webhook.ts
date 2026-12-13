/**
 * Repasse por webhook aos sistemas da empresa.
 *
 * POST assinado com HMAC-SHA256 do corpo (header `X-Titular-Signature:
 * sha256=<hmac>`), timeout de 5 s, retry 3x com backoff. O payload contém
 * os 2 dados de confirmação — é o repasse para a empresa validar a
 * identidade nos próprios sistemas. O payload NUNCA é registrado em log
 * e nunca é persistido no banco.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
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

/** Assinatura com envelope anti-replay: HMAC de `timestamp.nonce.corpo`. */
export function signWebhookEnvelope(
  secret: string,
  timestamp: string,
  nonce: string,
  body: string,
): string {
  return signWebhook(secret, `${timestamp}.${nonce}.${body}`);
}

export function verifyWebhookEnvelope(
  secret: string,
  timestamp: string | undefined,
  nonce: string | undefined,
  body: string,
  signature: string | undefined,
  now = new Date(),
  toleranceSeconds = 300,
): boolean {
  if (!timestamp || !nonce || !signature) return false;
  if (!/^[A-Za-z0-9._-]{8,128}$/.test(nonce)) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  // Timestamp em segundos (aceita ms se vier com 13 dígitos).
  const tsMs = ts > 1e12 ? ts : ts * 1000;
  if (Math.abs(now.getTime() - tsMs) > toleranceSeconds * 1000) return false;
  return verifyWebhookSignature(secret, `${timestamp}.${nonce}.${body}`, signature);
}

/** Allowlist de esquema do webhook de saída: https, ou http só local. */
export function isAllowedWebhookUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    const local =
      u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]';
    return u.protocol === 'http:' && local;
  } catch {
    return false;
  }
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
  if (!isAllowedWebhookUrl(opts.url)) {
    // Nunca envia CPF/DOB para esquema/host fora da allowlist.
    return { ok: false, attempts: 0, lastStatus: null, lastError: 'URL de webhook fora da allowlist (https, ou http local)' };
  }
  const backoff = opts.backoffMs ?? DEFAULT_BACKOFF;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const fetchFn = opts.fetchImpl ?? fetch;
  const body = JSON.stringify(opts.payload);
  const signature = signWebhook(opts.secret, body);
  // Idempotência do repasse: a mesma chave em todos os retries, para a
  // empresa deduplicar. Nonce/timestamp identificam esta entrega.
  const nonce = randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));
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
          'x-titular-timestamp': timestamp,
          'x-titular-nonce': nonce,
          'idempotency-key': opts.payload.ticket_id,
        },
        // Redirect nunca é seguido: 307/308 reenviaria CPF+DOB para outro
        // destino (downgrade https→http ou endereço interno — SSRF).
        redirect: 'error',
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
