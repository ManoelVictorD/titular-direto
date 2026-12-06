/**
 * Provedor da API oficial do WhatsApp (Meta Cloud API) — ESQUELETO na v1.
 *
 * A v1 usa o Baileys (não oficial). A Cloud API é o caminho de evolução
 * documentado em docs/whatsapp-evolucao.md: exige conta Meta Business,
 * número verificado e token de acesso — nada disso existe sem a empresa
 * criar a conta, por isso a v1 nasce só com o esqueleto e a troca por env.
 *
 * A interface é idêntica à do BaileysProvider: quando implementado, basta
 * trocar WHATSAPP_PROVIDER=cloud. Nada no resto do código muda.
 */
import type { MessageHandler, WhatsAppProvider } from './provider.js';

export class CloudApiProvider implements WhatsAppProvider {
  readonly name = 'cloud';

  onMessage(_handler: MessageHandler): void {
    // O webhook da Meta (POST /webhook-meta) alimenta o handler na v2.
  }

  async start(): Promise<void> {
    throw new Error(
      'Cloud API não implementada na v1 (WHATSAPP_PROVIDER=cloud). ' +
        'Para migrar para a API oficial da Meta, siga docs/whatsapp-evolucao.md: ' +
        'criar conta Meta Business, verificar o número, gerar o token e implementar ' +
        'send() + o webhook de recebimento neste arquivo. A v1 usa Baileys.',
    );
  }

  async send(_toJid: string, _text: string): Promise<void> {
    throw new Error(
      'Cloud API não implementada na v1 — ver docs/whatsapp-evolucao.md.',
    );
  }

  async stop(): Promise<void> {
    // Nada a desconectar.
  }
}
