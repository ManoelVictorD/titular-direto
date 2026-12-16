/**
 * BotService — orquestra mensagem → fluxo → ticket → webhook → resposta.
 *
 * Privacidade por desenho (a regra central do projeto):
 * - os 2 dados de confirmação vivem SÓ na sessão em memória e são
 *   apagados quando o ticket é criado (a sessão é destruída);
 * - o texto bruto das mensagens de CPF/data de nascimento NUNCA é gravado:
 *   na tabela `mensagens` essas mensagens viram uma linha com texto NULL
 *   (só o fato de que um dado foi recebido);
 * - o log de auditoria recebe só metadados (allowlist em audit.ts);
 * - logs de aplicação nunca incluem conteúdo de mensagem.
 */
import type Database from 'better-sqlite3';
import { appendAudit } from './audit.js';
import { encryptField } from './atRest.js';
import { contactHash, contactHashForDb } from './db.js';
import { isValidCpf, parseDob } from './intents.js';
import { RateLimiter } from './rateLimit.js';
import { newSession, stepFlow, type FlowSession } from './flow.js';
import { enqueueOutbox, processOutbox } from './outbox.js';
import { createTicket, setTicketStatus, setWebhookResult } from './tickets.js';
import { forwardTicket, type WebhookPayload } from './webhook.js';
import type { WhatsAppProvider } from './whatsapp/provider.js';

export interface BotConfig {
  webhookUrl?: string;
  webhookSecret?: string;
  slaDays: number;
  /** Para testes: backoff curto no repasse. */
  webhookBackoffMs?: number[];
  fetchImpl?: typeof fetch;
  /** TTL de inatividade da sessão do fluxo (padrão: 15 min). */
  sessionTtlMs?: number;
  /** Máximo de mensagens por contato por minuto (padrão: 20). */
  maxMessagesPerMinute?: number;
}

export interface BotDeps {
  db: Database.Database;
  provider: WhatsAppProvider;
  config: BotConfig;
}

const TYPE_LABEL_PT: Record<string, string> = {
  acesso: 'acesso aos seus dados',
  correcao: 'correção dos seus dados',
  eliminacao: 'eliminação dos seus dados',
  oposicao: 'oposição ao tratamento dos seus dados',
};

function slaDatePt(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

const DEFAULT_SESSION_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_MESSAGES_PER_MINUTE = 20;

interface SessionEntry {
  session: FlowSession;
  lastActivityAt: number;
}

export class BotService {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly contactLimiter: RateLimiter;

  constructor(private readonly deps: BotDeps) {
    this.contactLimiter = new RateLimiter(
      deps.config.maxMessagesPerMinute ?? DEFAULT_MAX_MESSAGES_PER_MINUTE,
      60_000,
    );
  }

  /** Quantas conversas estão no meio do fluxo (só para observabilidade). */
  get activeSessions(): number {
    this.pruneExpired(Date.now());
    return this.sessions.size;
  }

  async start(): Promise<void> {
    this.deps.provider.onMessage((jid, text, messageId) =>
      this.handleInbound(jid, text, messageId),
    );
    await this.deps.provider.start();
  }

  async stop(): Promise<void> {
    // Sessões (com CPF/DOB em memória) morrem junto com o processo.
    this.sessions.clear();
    await this.deps.provider.stop();
  }

  /** Expira sessões paradas além do TTL — CPF/DOB não ficam retidos. */
  private pruneExpired(nowMs: number): void {
    const ttl = this.deps.config.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    for (const [key, entry] of this.sessions) {
      if (nowMs - entry.lastActivityAt > ttl) {
        entry.session.dado1Cpf = null;
        entry.session.dado2DobIso = null;
        this.sessions.delete(key);
      }
    }
  }

  /** Processa uma mensagem que chegou do titular. */
  async handleInbound(
    contactJid: string,
    rawText: string,
    messageId?: string,
    now = new Date(),
  ): Promise<void> {
    const { db, provider } = this.deps;
    // Só conversa individual: grupo/broadcast nunca conduz pedido LGPD
    // (defesa em profundidade — o provedor Baileys também filtra).
    if (!contactJid.endsWith('@s.whatsapp.net')) return;
    const key = contactHashForDb(db, contactJid);
    // Rate limit por contato: acima do teto, descarta em silêncio
    // (responder geraria mais tráfego/outbox para o abusador).
    if (this.contactLimiter.check(key, now.getTime()) > 0) return;
    // Dedupe por messageId: redelivery do provedor não duplica ticket.
    if (messageId) {
      const dedupeKey = contactHash(`${key}:${messageId}`);
      const inserted = db
        .prepare(
          'INSERT OR IGNORE INTO inbound_messages (dedupe_key, created_at) VALUES (?, ?)',
        )
        .run(dedupeKey, now.toISOString());
      if (inserted.changes === 0) return;
    }
    this.pruneExpired(now.getTime());
    let entry = this.sessions.get(key);
    if (!entry) {
      entry = { session: newSession(contactJid), lastActivityAt: now.getTime() };
      this.sessions.set(key, entry);
    }
    entry.lastActivityAt = now.getTime();
    const session = entry.session;

    const stateBefore = session.state;
    const isConfirmationStep =
      stateBefore === 'awaiting_cpf' || stateBefore === 'awaiting_dob';
    const result = stepFlow(session, rawText);

    if (result.cancelled || session.state === 'done') {
      this.sessions.delete(key);
    }

    if (result.completed) {
      const ticket = await this.createTicketAndForward(session, result.completed);
      // Confirmação ao titular (sem nenhum dado pessoal na mensagem).
      const confirmation =
        `✅ Pedido registrado! Seu protocolo é *${ticket.id}*.\n\n` +
        `Tipo: ${TYPE_LABEL_PT[ticket.tipo]}\n` +
        `Prazo de resposta: até ${slaDatePt(ticket.sla_deadline)} (15 dias, conforme a LGPD).\n\n` +
        (ticket.status === 'aguardando_empresa'
          ? 'A empresa vai analisar o seu pedido e responder por aqui mesmo. Guarde o protocolo para acompanhar.'
          : 'Seu pedido foi enviado aos sistemas da empresa. A resposta chega por aqui mesmo. Guarde o protocolo para acompanhar.');
      enqueueOutbox(db, contactJid, confirmation, ticket.id);
      db.prepare(
        `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'out', ?, ?)`,
      ).run(ticket.id, encryptField(confirmation), new Date().toISOString());
      await processOutbox(db, provider);
      return;
    }

    for (const reply of result.replies) {
      enqueueOutbox(db, contactJid, reply, null);
    }
    await processOutbox(db, provider);
    // Registra a mensagem recebida SÓ em ticket ainda aberto do próprio
    // contato — nunca em ticket encerrado, nunca dado de confirmação
    // (nem CPF/DOB digitado espontaneamente fora do passo certo), e não
    // duplica o detalhe de correção (gravado na criação do ticket).
    const looksLikeConfirmationData =
      isValidCpf(rawText) || parseDob(rawText.trim()) !== null;
    if (!isConfirmationStep && stateBefore !== 'awaiting_correction' && !looksLikeConfirmationData) {
      const openTicket = db
        .prepare(
          `SELECT id FROM tickets
           WHERE contato_hash = ? AND status <> 'encerrado'
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(key) as { id: string } | undefined;
      if (openTicket) {
        db.prepare(
          `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'in', ?, ?)`,
        ).run(openTicket.id, encryptField(rawText.slice(0, 1000)), new Date().toISOString());
      }
    }
  }

  private async createTicketAndForward(
    session: FlowSession,
    completed: {
      intent: 'acesso' | 'correcao' | 'eliminacao' | 'oposicao';
      dado1Cpf: string;
      dado2DobIso: string;
      correctionDetail: string | null;
    },
  ) {
    const { db, config } = this.deps;
    const ticket = createTicket(db, {
      tipo: completed.intent,
      contatoJid: session.contactJid,
      slaDays: config.slaDays,
    });
    appendAudit(db, ticket.id, 'criado', { channel: 'whatsapp' });

    // O detalhe da correção (se houver) é o conteúdo do pedido — vai para
    // a tabela de mensagens, com retenção de 30 dias. CPF e data de
    // nascimento NÃO são gravados em lugar nenhum.
    if (completed.correctionDetail) {
      db.prepare(
        `INSERT INTO mensagens (ticket_id, direcao, texto, created_at) VALUES (?, 'in', ?, ?)`,
      ).run(ticket.id, encryptField(completed.correctionDetail.slice(0, 1000)), new Date().toISOString());
    }

    if (!config.webhookUrl || !config.webhookSecret) {
      setTicketStatus(db, ticket.id, 'aguardando_empresa');
      setWebhookResult(db, ticket.id, 'nao_configurado', 0);
      appendAudit(db, ticket.id, 'aguardando_empresa', {
        status: 'aguardando_empresa',
        reason: 'webhook_nao_configurado',
      });
      return { ...ticket, status: 'aguardando_empresa' as const };
    }

    const payload: WebhookPayload = {
      ticket_id: ticket.id,
      tipo: completed.intent,
      contato_hash: contactHashForDb(db, session.contactJid),
      dados_confirmacao: {
        cpf: completed.dado1Cpf,
        data_nascimento: completed.dado2DobIso,
      },
      correcao: completed.correctionDetail,
      criado_em: ticket.created_at,
      sla_deadline: ticket.sla_deadline,
    };
    const result = await forwardTicket({
      url: config.webhookUrl,
      secret: config.webhookSecret,
      payload,
      backoffMs: config.webhookBackoffMs,
      fetchImpl: config.fetchImpl,
    });
    setWebhookResult(db, ticket.id, result.ok ? 'entregue' : 'falhou', result.attempts);
    if (result.ok) {
      appendAudit(db, ticket.id, 'repassado', {
        webhook_status: 'entregue',
        attempts: result.attempts,
      });
      return ticket;
    }
    // Repasse falhou após as tentativas: o ticket NÃO some — fica
    // aguardando a empresa e o painel avisa.
    setTicketStatus(db, ticket.id, 'aguardando_empresa');
    appendAudit(db, ticket.id, 'webhook_falhou', {
      webhook_status: 'falhou',
      attempts: result.attempts,
    });
    appendAudit(db, ticket.id, 'aguardando_empresa', {
      status: 'aguardando_empresa',
      reason: 'webhook_falhou',
    });
    return { ...ticket, status: 'aguardando_empresa' as const };
  }
}
