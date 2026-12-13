/**
 * Abstração do provedor de WhatsApp (mesma ideia do cobra-pix).
 *
 * A troca é por variável de ambiente (WHATSAPP_PROVIDER):
 * - `baileys` — API não oficial, v1 (número dedicado, volume baixo).
 * - `cloud` — API oficial da Meta, esqueleto na v1 (ver docs/whatsapp-evolucao.md).
 * - `mock` — em memória, para testes e demonstração.
 */
/** messageId (quando o provedor fornece) permite dedupe de redelivery. */
export type MessageHandler = (
  fromJid: string,
  text: string,
  messageId?: string,
) => Promise<void> | void;

export interface WhatsAppProvider {
  readonly name: string;
  send(toJid: string, text: string): Promise<void>;
  onMessage(handler: MessageHandler): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}
