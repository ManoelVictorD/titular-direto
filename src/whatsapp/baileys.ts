/**
 * Provedor Baileys — API não oficial do WhatsApp.
 *
 * @whiskeysockets/baileys PINADO em 7.2.0 (nunca `latest`; nunca
 * @adiwajshing/baileys, abandonado). Subido de 6.7.24 para 7.2.0 na
 * auditoria dupla de 09/12/2026 (extensão A36 v2.6): o 6.7.24 trazia
 * `libsignal` por URL git (`git+https://github.com/whiskeysockets/
 * libsignal-node.git`), proibida pela baseline; o 7.2.0 declara
 * `libsignal: ^7.0.1` no npm, sem URL git. Testes 110/110 + build
 * verificados localmente após o bump.
 *
 * MITIGAÇÕES (mesmas do cobra-pix, ver docs/whatsapp-evolucao.md):
 * - número DEDICADO (nunca o pessoal da empresa);
 * - volume baixo e humano (só respostas a pedidos, sem disparo em massa);
 * - sessão em ./data/auth (nunca no repositório);
 * - a Cloud API oficial é o caminho de evolução documentado.
 */
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { MessageHandler, WhatsAppProvider } from './provider.js';

export class BaileysProvider implements WhatsAppProvider {
  readonly name = 'baileys';
  private sock: WASocket | null = null;
  private handler: MessageHandler | null = null;
  private readonly authDir: string;

  constructor(authDir = './data/auth') {
    this.authDir = authDir;
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  async start(): Promise<void> {
    const { version } = await fetchLatestBaileysVersion();
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    const sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: true,
      browser: ['titular-direto', 'Chrome', '1.0.0'],
    });
    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'close') {
        const statusCode = (
          lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
        )?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        console.log(
          `[baileys] conexão fechada (status ${statusCode}). ${loggedOut ? 'Sessão encerrada — apague ./data/auth e escaneie o QR novamente.' : 'Tentando reconectar em 5 s…'}`,
        );
        if (!loggedOut) {
          setTimeout(() => void this.start(), 5000);
        }
      }
      if (connection === 'open') {
        console.log('[baileys] conectado ao WhatsApp.');
      }
    });
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        const jid = msg.key.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;
        const text =
          msg.message.conversation ??
          msg.message.extendedTextMessage?.text ??
          msg.message.imageMessage?.caption ??
          '';
        if (!text.trim()) continue;
        try {
          await this.handler?.(jid, text);
        } catch (err) {
          // Nunca derrubar o socket por causa de uma mensagem.
          console.error('[baileys] erro ao processar mensagem (só metadados):', {
            jidHash: jid.slice(0, 4) + '…',
            error: err instanceof Error ? err.message : 'desconhecido',
          });
        }
      }
    });
  }

  async send(toJid: string, text: string): Promise<void> {
    if (!this.sock) throw new Error('Baileys não conectado — chame start() primeiro');
    await this.sock.sendMessage(toJid, { text });
  }

  async stop(): Promise<void> {
    this.sock?.end(undefined);
    this.sock = null;
  }
}
