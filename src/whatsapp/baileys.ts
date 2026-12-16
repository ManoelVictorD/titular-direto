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
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';
import { chmodSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { MessageHandler, WhatsAppProvider } from './provider.js';

/** Só conversa individual conduz pedido LGPD — grupo/broadcast, nunca. */
export function isIndividualJid(jid: string | null | undefined): boolean {
  return typeof jid === 'string' && jid.endsWith('@s.whatsapp.net');
}

/** Backoff de reconexão com teto: 5s, 10s, 20s, 40s, 60s, 60s… */
export function nextReconnectDelayMs(attempt: number): number {
  return Math.min(60_000, 5_000 * 2 ** Math.max(0, attempt));
}

export class BaileysProvider implements WhatsAppProvider {
  readonly name = 'baileys';
  private sock: WASocket | null = null;
  private handler: MessageHandler | null = null;
  private readonly authDir: string;
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;

  constructor(authDir = './data/auth') {
    this.authDir = authDir;
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  async start(): Promise<void> {
    this.stopped = false;
    // Sem fetchLatestBaileysVersion(): a versão do protocolo é a da lib
    // PINADA no package.json — nada de versão buscada em runtime.
    // Sessão Baileys = credencial do número: diretório 0700 e arquivos
    // 0600 (best-effort POSIX), nunca no repositório (elevação 16/12).
    try {
      mkdirSync(this.authDir, { recursive: true, mode: 0o700 });
      chmodSync(this.authDir, 0o700);
    } catch { /* FS sem permissões POSIX */ }
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    this.tightenAuthPermissions();
    if (this.stopped) return;
    const sock = makeWASocket({
      auth: state,
      printQRInTerminal: true,
      browser: ['titular-direto', 'Chrome', '1.0.0'],
    });
    this.sock = sock;

    sock.ev.on('creds.update', async () => {
      await saveCreds();
      this.tightenAuthPermissions();
    });
    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'close') {
        const statusCode = (
          lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
        )?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        const delay = nextReconnectDelayMs(this.reconnectAttempts);
        console.log(
          `[baileys] conexão fechada (status ${statusCode}). ${loggedOut ? 'Sessão encerrada — apague ./data/auth e escaneie o QR novamente.' : `Tentando reconectar em ${Math.round(delay / 1000)} s…`}`,
        );
        if (!loggedOut && !this.stopped) {
          this.reconnectAttempts += 1;
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.stopped) void this.start();
          }, delay);
          this.reconnectTimer.unref?.();
        }
      }
      if (connection === 'open') {
        this.reconnectAttempts = 0;
        console.log('[baileys] conectado ao WhatsApp.');
      }
    });
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        const jid = msg.key.remoteJid;
        // Só @s.whatsapp.net: @g.us (grupo), broadcast e newsletter fora —
        // pedido LGPD em grupo exporia CPF/DOB aos participantes.
        if (!jid || !isIndividualJid(jid)) continue;
        const text =
          msg.message.conversation ??
          msg.message.extendedTextMessage?.text ??
          msg.message.imageMessage?.caption ??
          '';
        if (!text.trim()) continue;
        try {
          await this.handler?.(jid, text, msg.key.id ?? undefined);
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

  private tightenAuthPermissions(): void {
    try {
      if (!existsSync(this.authDir)) return;
      for (const nome of readdirSync(this.authDir)) {
        try { chmodSync(path.join(this.authDir, nome), 0o600); } catch { /* best-effort */ }
      }
    } catch { /* best-effort */ }
  }

  async send(toJid: string, text: string): Promise<void> {
    if (!isIndividualJid(toJid)) {
      throw new Error('Destino recusado: só conversa individual (@s.whatsapp.net)');
    }
    if (!this.sock) throw new Error('Baileys não conectado — chame start() primeiro');
    await this.sock.sendMessage(toJid, { text });
  }

  async stop(): Promise<void> {
    // stop() cancela a reconexão agendada: nada ressuscita após shutdown.
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.sock?.end(undefined);
    this.sock = null;
  }
}
