import type { MessageHandler, WhatsAppProvider } from './provider.js';

/** Provedor em memória: nada sai da máquina. Usado nos testes e no modo demo. */
export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'mock';
  readonly sent: Array<{ to: string; text: string; at: string }> = [];
  private handler: MessageHandler | null = null;
  private failNext = 0;

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  async start(): Promise<void> {
    // Nada a conectar.
  }

  async stop(): Promise<void> {
    // Nada a desconectar.
  }

  async send(toJid: string, text: string): Promise<void> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error('falha simulada no envio');
    }
    this.sent.push({ to: toJid, text, at: new Date().toISOString() });
  }

  /** Faz os próximos N envios falharem (para testar a fila de retry). */
  failNextSends(n: number): void {
    this.failNext = n;
  }

  /** Simula uma mensagem chegando do titular. */
  async receive(fromJid: string, text: string, messageId?: string): Promise<void> {
    if (!this.handler) throw new Error('nenhum handler registrado (chame onMessage primeiro)');
    await this.handler(fromJid, text, messageId);
  }
}
