import { describe, expect, it, vi } from 'vitest';
import { forwardTicket, signWebhook, verifyWebhookSignature } from '../webhook.js';

const PAYLOAD = {
  ticket_id: 'TD-ABC12345',
  tipo: 'acesso' as const,
  contato_hash: 'hash-do-contato',
  dados_confirmacao: { cpf: '52998224725', data_nascimento: '1990-03-15' },
  correcao: null,
  criado_em: '2026-12-06T10:00:00.000Z',
  sla_deadline: '2026-12-21T10:00:00.000Z',
};

describe('webhook de repasse (HMAC-SHA256)', () => {
  it('assina e verifica o corpo; qualquer alteração invalida', () => {
    const body = JSON.stringify(PAYLOAD);
    const sig = signWebhook('segredo', body);
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifyWebhookSignature('segredo', body, sig)).toBe(true);
    expect(verifyWebhookSignature('segredo', body + ' ', sig)).toBe(false);
    expect(verifyWebhookSignature('outro-segredo', body, sig)).toBe(false);
    expect(verifyWebhookSignature('segredo', body, undefined)).toBe(false);
  });

  it('entrega na primeira tentativa com a assinatura certa no header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const result = await forwardTicket({
      url: 'https://empresa.exemplo/webhook',
      secret: 'segredo',
      payload: PAYLOAD,
      backoffMs: [0, 0, 0],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ ok: true, attempts: 1, lastStatus: 200 });
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({ 'x-titular-event': 'pedido.titular' });
    const sig = (init.headers as Record<string, string>)['x-titular-signature'];
    expect(verifyWebhookSignature('segredo', init.body as string, sig)).toBe(true);
  });

  it('retry 3x com backoff e depois desiste (ok=false)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('erro', { status: 500 }));
    const result = await forwardTicket({
      url: 'https://empresa.exemplo/webhook',
      secret: 'segredo',
      payload: PAYLOAD,
      backoffMs: [0, 0, 0],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(4); // 1 tentativa + 3 retries
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('timeout de 5 s: servidor que não responde conta como falha e tenta de novo', async () => {
    const slow = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('AbortError', 'AbortError')),
          );
        }),
    );
    const result = await forwardTicket({
      url: 'https://empresa.exemplo/webhook',
      secret: 'segredo',
      payload: PAYLOAD,
      backoffMs: [0],
      timeoutMs: 50,
      fetchImpl: slow as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(2);
  });
});
