import { useCallback, useEffect, useState } from 'react';

type TicketStatus = 'aberto' | 'aguardando_empresa' | 'respondido' | 'encerrado';

interface Ticket {
  id: string;
  tipo: string;
  status: TicketStatus;
  contato_hash: string;
  created_at: string;
  sla_deadline: string;
  sla_dias_restantes: number;
  sla_status: 'ok' | 'atencao' | 'vencido';
  webhook_status: string;
}

interface TicketDetail extends Ticket {
  contato_mascarado: string;
  mensagens: Array<{ id: number; direcao: 'in' | 'out'; texto: string | null; created_at: string }>;
  auditoria: Array<{ id: number; evento: string; meta: string; created_at: string }>;
}

interface StatusInfo {
  webhook_configurado: boolean;
  provider: string;
  sla_days: number;
  tickets_por_status: Record<string, number>;
  outbox_failed: number;
}

const TIPO_LABEL: Record<string, string> = {
  acesso: 'Acesso aos dados',
  correcao: 'Correção de dados',
  eliminacao: 'Eliminação de dados',
  oposicao: 'Oposição ao tratamento',
};

const STATUS_LABEL: Record<TicketStatus, string> = {
  aberto: 'Aberto',
  aguardando_empresa: 'Aguardando empresa',
  respondido: 'Respondido',
  encerrado: 'Encerrado',
};

const WEBHOOK_LABEL: Record<string, string> = {
  nao_configurado: 'não configurado',
  entregue: 'entregue à empresa',
  falhou: 'falhou — responder manualmente',
};

const STATUS_DOT: Record<TicketStatus, string> = {
  aberto: 'bg-civic',
  aguardando_empresa: 'bg-attention-line',
  respondido: 'bg-civic-deep',
  encerrado: 'bg-resolved',
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function SlaBadge({ t }: { t: Ticket }) {
  if (t.status === 'respondido' || t.status === 'encerrado') {
    return (
      <span className="td-badge td-badge-resolved">
        <span aria-hidden="true">✓</span> SLA cumprido
      </span>
    );
  }
  if (t.sla_status === 'vencido') {
    return (
      <span className="td-badge td-badge-danger">
        <span aria-hidden="true">!</span> SLA vencido ({Math.abs(t.sla_dias_restantes)}d)
      </span>
    );
  }
  if (t.sla_status === 'atencao') {
    return (
      <span className="td-badge td-badge-attention">
        <span aria-hidden="true">!</span> faltam {t.sla_dias_restantes}d
      </span>
    );
  }
  return (
    <span className="td-badge td-badge-ok">
      <span aria-hidden="true">◷</span> {t.sla_dias_restantes}d restantes
    </span>
  );
}

function BrandMark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <span className="td-mark" style={size === 'lg' ? { height: '3rem', width: '3rem', fontSize: '1.25rem' } : undefined} aria-hidden="true">
      TD
    </span>
  );
}

export default function App() {
  const [csrf, setCsrf] = useState<string | null>(
    () => sessionStorage.getItem('td_csrf'),
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [statusInfo, setStatusInfo] = useState<StatusInfo | null>(null);
  const [filter, setFilter] = useState<string>('');
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [replyText, setReplyText] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  const authed = csrf !== null;

  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(path, {
        ...init,
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
          ...(init?.headers ?? {}),
        },
      });
      if (res.status === 401) {
        setCsrf(null);
        sessionStorage.removeItem('td_csrf');
        throw new Error('Sessão expirada — entre novamente.');
      }
      return res;
    },
    [csrf],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [st, tk] = await Promise.all([
        api('/v1/admin/status'),
        api(`/v1/admin/tickets${filter ? `?status=${filter}` : ''}`),
      ]);
      if (st.ok) setStatusInfo(await st.json());
      if (tk.ok) setTickets(await tk.json());
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Erro ao carregar.');
    } finally {
      setLoading(false);
    }
  }, [api, filter]);

  useEffect(() => {
    if (authed) void loadAll();
  }, [authed, loadAll]);

  const doLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    const res = await fetch('/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setLoginError(data.error ?? 'Falha no login.');
      return;
    }
    const data = await res.json();
    setCsrf(data.csrf_token);
    sessionStorage.setItem('td_csrf', data.csrf_token);
  };

  const doLogout = async () => {
    await fetch('/v1/auth/logout', {
      method: 'POST',
      headers: csrf ? { 'x-csrf-token': csrf } : {},
    });
    setCsrf(null);
    sessionStorage.removeItem('td_csrf');
    setSelected(null);
  };

  const openTicket = async (id: string) => {
    const res = await api(`/v1/admin/tickets/${id}`);
    if (res.ok) {
      setSelected(await res.json());
      setReplyText('');
    }
  };

  const respond = async () => {
    if (!selected || !replyText.trim()) return;
    const res = await api(`/v1/admin/tickets/${selected.id}/respond`, {
      method: 'POST',
      body: JSON.stringify({ message: replyText }),
    });
    if (res.ok) {
      setNotice(`Resposta enviada ao titular (protocolo ${selected.id}).`);
      await openTicket(selected.id);
      await loadAll();
    } else {
      const data = await res.json().catch(() => ({}));
      setNotice(data.error ?? 'Falha ao responder.');
    }
  };

  const closeTicket = async () => {
    if (!selected) return;
    const res = await api(`/v1/admin/tickets/${selected.id}/close`, {
      method: 'POST',
    });
    if (res.ok) {
      setNotice(`Ticket ${selected.id} encerrado.`);
      setSelected(null);
      await loadAll();
    }
  };

  const runRetention = async () => {
    const res = await api('/v1/admin/jobs/retention', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      setNotice(
        `Retenção executada: ${data.mensagensApagadas} texto(s) de mensagem com mais de 30 dias apagados.`,
      );
    }
  };

  if (!authed) {
    return (
      <div className="min-h-screen">
        <div className="td-topbar" aria-hidden="true" />
        <div className="flex min-h-[calc(100vh-6px)] items-center justify-center px-4 py-10">
          <div className="w-full max-w-md">
            <form onSubmit={doLogin} className="td-card p-8" aria-label="Entrar no painel do administrador">
              <div className="flex items-center gap-3">
                <BrandMark size="lg" />
                <div>
                  <p className="td-eyebrow">Canal do cidadão · LGPD</p>
                  <h1 className="text-2xl font-extrabold tracking-tight text-ink">
                    titular<span className="text-civic">-direto</span>
                  </h1>
                </div>
              </div>
              <p className="td-rights mt-4 border-l-2 border-civic-soft pl-3">
                “O titular tem o direito de saber, corrigir e apagar os seus dados — com
                prazo e com prova.”
              </p>
              <p className="mt-3 text-sm text-ink-soft">
                Painel do administrador — pedidos do titular, SLA de 15 dias e auditoria.
              </p>
              <div className="mt-6">
                <label className="td-label" htmlFor="username">
                  Usuário
                </label>
                <input
                  id="username"
                  className="td-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                />
              </div>
              <div className="mt-4">
                <label className="td-label" htmlFor="password">
                  Senha
                </label>
                <input
                  id="password"
                  type="password"
                  className="td-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                />
              </div>
              {loginError && (
                <p role="alert" data-estado="erro" className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-sm font-semibold text-danger">
                  {loginError}
                </p>
              )}
              <button type="submit" className="td-btn-primary td-btn-block mt-6">
                Entrar no painel
              </button>
              <p className="td-hint mt-4 text-center">
                Acesso restrito ao administrador do canal. A sessão expira por segurança.
              </p>
            </form>
            <p className="mt-4 text-center text-xs text-ink-faint">
              titular-direto · Canal de pedido do titular (LGPD) no WhatsApp
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <div className="td-topbar" aria-hidden="true" />
      <div className="mx-auto max-w-6xl px-4 pb-10 pt-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <BrandMark />
            <div>
              <p className="td-eyebrow">Canal do cidadão · LGPD</p>
              <h1 className="text-2xl font-extrabold tracking-tight text-ink">
                titular<span className="text-civic">-direto</span>
                <span className="ml-2 text-sm font-semibold text-ink-soft">painel do administrador</span>
              </h1>
              <p className="mt-0.5 text-sm text-ink-soft">
                Pedidos do titular · SLA de {statusInfo?.sla_days ?? 15} dias · provedor:{' '}
                {statusInfo?.provider ?? '—'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="/v1/admin/auditoria.csv" className="td-btn-secondary">
              Exportar auditoria (CSV)
            </a>
            <button onClick={runRetention} className="td-btn-secondary">
              Rodar retenção (30 dias)
            </button>
            <button onClick={doLogout} className="td-btn-ghost">
              Sair
            </button>
          </div>
        </header>

        {statusInfo && !statusInfo.webhook_configurado && (
          <div className="td-alert td-alert-warning" role="alert">
            <span className="td-alert-mark td-alert-mark-warning" aria-hidden="true">!</span>
            <p>
              <strong>Webhook da empresa não configurado:</strong> os pedidos ficam como
              “Aguardando empresa” e precisam ser respondidos manualmente por aqui.
              Configure <code className="rounded bg-white/70 px-1 font-mono text-[13px]">WEBHOOK_URL</code> +{' '}
              <code className="rounded bg-white/70 px-1 font-mono text-[13px]">WEBHOOK_SECRET</code> para o
              repasse automático. O bot nunca finge que repassou.
            </p>
          </div>
        )}
        {statusInfo && statusInfo.outbox_failed > 0 && (
          <div className="td-alert td-alert-danger" role="alert">
            <span className="td-alert-mark td-alert-mark-danger" aria-hidden="true">!</span>
            <p>
              <strong>{statusInfo.outbox_failed} mensagem(ns) na fila de envio falharam</strong> após
              todas as tentativas. Verifique o provedor de WhatsApp.
            </p>
          </div>
        )}
        {notice && (
          <div className="td-alert td-alert-info" role="status" aria-live="polite">
            <span className="td-alert-mark td-alert-mark-info" aria-hidden="true">✓</span>
            <p className="flex-1">{notice}</p>
            <button onClick={() => setNotice('')} className="font-semibold underline underline-offset-2" aria-label="Fechar aviso">
              fechar
            </button>
          </div>
        )}

        <section className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Tickets por status">
          {(['aberto', 'aguardando_empresa', 'respondido', 'encerrado'] as TicketStatus[]).map(
            (s) => (
              <button
                key={s}
                onClick={() => setFilter(filter === s ? '' : s)}
                aria-pressed={filter === s}
                className={`td-card-flat px-4 py-3 text-left transition-colors hover:border-civic ${
                  filter === s ? 'border-2 border-civic bg-civic-mist' : ''
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[s]}`} aria-hidden="true" />
                  <span className="text-2xl font-extrabold tracking-tight text-civic">
                    {statusInfo?.tickets_por_status[s] ?? 0}
                  </span>
                </div>
                <div className="mt-0.5 text-xs font-semibold text-ink-soft">{STATUS_LABEL[s]}</div>
              </button>
            ),
          )}
        </section>

        <main className="mt-6 grid items-start gap-6 lg:grid-cols-5">
          <section className="lg:col-span-3" aria-label="Lista de tickets">
            <h2 className="td-section-title">
              Tickets {filter ? `— ${STATUS_LABEL[filter as TicketStatus]}` : ''}
              {loading && <span className="ml-2 text-sm font-normal text-ink-faint" role="status">carregando…</span>}
            </h2>
            {tickets.length === 0 ? (
              <div className="td-card-flat mt-3 p-5" data-estado="vazio">
                <p className="text-sm leading-relaxed text-ink-soft">
                  Nenhum ticket por aqui ainda. Quando um titular mandar “quero meus dados”
                  no WhatsApp, o pedido aparece nesta lista com o cronômetro do SLA.
                </p>
                <p className="td-rights mt-3 border-l-2 border-civic-soft pl-3">
                  “Os seus direitos: confirmar, acessar, corrigir, anonimizar, bloquear,
                  eliminar e se opor ao tratamento dos seus dados.”
                </p>
              </div>
            ) : (
              <ul className="mt-3 space-y-2">
                {tickets.map((t) => (
                  <li key={t.id}>
                    <button
                      onClick={() => openTicket(t.id)}
                      aria-current={selected?.id === t.id}
                      className={`td-card-flat w-full p-4 text-left transition-colors hover:border-civic ${
                        selected?.id === t.id ? 'border-2 border-civic bg-civic-mist' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-sm font-bold text-civic">{t.id}</span>
                        <SlaBadge t={t} />
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-ink">
                        <span className={`h-2 w-2 rounded-full ${STATUS_DOT[t.status]}`} aria-hidden="true" />
                        <span className="font-semibold">{TIPO_LABEL[t.tipo] ?? t.tipo}</span>
                        <span className="text-ink-soft">· {STATUS_LABEL[t.status]}</span>
                      </div>
                      <div className="mt-1 font-mono text-xs text-ink-faint">
                        Criado em {fmtDate(t.created_at)} · prazo até {fmtDate(t.sla_deadline)} ·
                        repasse: {WEBHOOK_LABEL[t.webhook_status] ?? t.webhook_status}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="lg:col-span-2" aria-label="Detalhe do ticket">
            {selected ? (
              <div className="td-card p-5">
                <p className="td-eyebrow">Protocolo</p>
                <h2 className="mt-0.5 font-mono text-lg font-bold text-civic">{selected.id}</h2>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink">
                  <span className={`h-2 w-2 rounded-full ${STATUS_DOT[selected.status]}`} aria-hidden="true" />
                  <span className="font-semibold">{TIPO_LABEL[selected.tipo] ?? selected.tipo}</span>
                  <span className="text-ink-soft">· {STATUS_LABEL[selected.status]}</span>
                </p>
                <dl className="mt-3 space-y-1 border-t border-line pt-3 text-xs text-ink-soft">
                  <div className="flex justify-between gap-3">
                    <dt className="font-semibold text-ink">Contato</dt>
                    <dd>{selected.contato_mascarado}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="font-semibold text-ink">Criado em</dt>
                    <dd>{fmtDateTime(selected.created_at)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="font-semibold text-ink">Prazo do SLA</dt>
                    <dd className="font-mono">{fmtDate(selected.sla_deadline)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="font-semibold text-ink">Repasse</dt>
                    <dd>{WEBHOOK_LABEL[selected.webhook_status] ?? selected.webhook_status}</dd>
                  </div>
                </dl>

                <h3 className="mt-5 text-sm font-bold text-ink">Mensagens</h3>
                <ul className="mt-2 space-y-2">
                  {selected.mensagens.map((m) => (
                    <li
                      key={m.id}
                      className={`rounded-xl border px-3 py-2.5 text-sm leading-relaxed ${
                        m.direcao === 'out'
                          ? 'ml-6 border-civic/25 bg-civic-soft text-ink'
                          : 'mr-6 border-line bg-paper text-ink'
                      }`}
                    >
                      <div className="text-xs font-semibold text-ink-faint">
                        {m.direcao === 'out' ? 'Enviado ao titular' : 'Recebido do titular'} ·{' '}
                        {fmtDateTime(m.created_at)}
                      </div>
                      <div className="mt-0.5 whitespace-pre-wrap">
                        {m.texto ?? '(texto apagado — dado de confirmação ou retenção de 30 dias)'}
                      </div>
                    </li>
                  ))}
                  {selected.mensagens.length === 0 && (
                    <li className="text-sm text-ink-faint">Sem mensagens registradas.</li>
                  )}
                </ul>

                <h3 className="mt-5 text-sm font-bold text-ink">Auditoria (só metadados)</h3>
                <ul className="mt-2 space-y-1.5 border-t border-line pt-2 text-xs text-ink-soft">
                  {selected.auditoria.map((a) => (
                    <li key={a.id} className="leading-relaxed">
                      <span className="font-mono">{fmtDateTime(a.created_at)}</span> —{' '}
                      <span className="font-semibold text-ink">{a.evento}</span>{' '}
                      <span className="font-mono">{a.meta}</span>
                    </li>
                  ))}
                </ul>

                {selected.status !== 'encerrado' && (
                  <div className="mt-5 border-t border-line pt-4">
                    <label htmlFor="reply" className="td-label">
                      Responder ao titular no WhatsApp
                    </label>
                    <textarea
                      id="reply"
                      rows={4}
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Escreva a resposta — ela chega no WhatsApp do titular com o protocolo."
                      className="td-textarea"
                    />
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        onClick={respond}
                        disabled={!replyText.trim()}
                        className="td-btn-primary"
                      >
                        Enviar resposta
                      </button>
                      <button onClick={closeTicket} className="td-btn-secondary">
                        Encerrar ticket
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="td-card p-5">
                <p className="td-eyebrow">Os seus direitos</p>
                <p className="td-rights mt-2">
                  “Todo titular pode confirmar se há tratamento, acessar os seus dados,
                  pedir correção, anonimização, bloqueio ou eliminação — e se opor ao
                  tratamento. O prazo de resposta aqui é de 15 dias.”
                </p>
                <p className="mt-4 border-t border-line pt-4 text-sm leading-relaxed text-ink-soft">
                  Selecione um ticket na lista para ver as mensagens, a auditoria e
                  responder ao titular.
                </p>
              </div>
            )}
          </section>
        </main>

        <footer className="mt-10 border-t border-line pt-5">
          <p className="td-rights">
            “Os seus direitos valem para todos — e o prazo também: 15 dias, contados
            da confirmação do pedido.”
          </p>
          <p className="mt-3 text-xs leading-relaxed text-ink-faint">
            titular-direto · O bot não guarda base de titulares. Os dados de confirmação
            (CPF e data de nascimento) vivem só na memória da conversa e são apagados após
            o repasse. Textos de mensagem são apagados após 30 dias; a auditoria guarda
            só metadados.
          </p>
        </footer>
      </div>
    </div>
  );
}
