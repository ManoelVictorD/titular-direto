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
      <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-slate-300">
        SLA cumprido
      </span>
    );
  }
  if (t.sla_status === 'vencido') {
    return (
      <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-xs font-semibold text-red-300">
        SLA vencido ({Math.abs(t.sla_dias_restantes)}d)
      </span>
    );
  }
  if (t.sla_status === 'atencao') {
    return (
      <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-xs font-semibold text-amber-300">
        ⚠ faltam {t.sla_dias_restantes}d
      </span>
    );
  }
  return (
    <span className="rounded-full bg-teal-400/15 px-2 py-0.5 text-xs text-teal-300">
      {t.sla_dias_restantes}d restantes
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
    await fetch('/v1/auth/logout', { method: 'POST' });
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
      <div className="flex min-h-screen items-center justify-center px-4">
        <form
          onSubmit={doLogin}
          className="w-full max-w-sm rounded-2xl border border-teal-400/30 bg-white/5 p-8 shadow-xl"
        >
          <h1 className="text-2xl font-extrabold tracking-tight text-white">
            titular<span className="text-teal-400">-direto</span>
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Painel do administrador — pedidos do titular (LGPD)
          </p>
          <label className="mt-6 block text-sm text-slate-300" htmlFor="username">
            Usuário
          </label>
          <input
            id="username"
            className="mt-1 w-full rounded-lg border border-white/15 bg-navy-soft px-3 py-2 text-white outline-none focus:border-teal-400"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
          <label className="mt-4 block text-sm text-slate-300" htmlFor="password">
            Senha
          </label>
          <input
            id="password"
            type="password"
            className="mt-1 w-full rounded-lg border border-white/15 bg-navy-soft px-3 py-2 text-white outline-none focus:border-teal-400"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          {loginError && <p className="mt-3 text-sm text-red-300">{loginError}</p>}
          <button
            type="submit"
            className="mt-6 w-full rounded-lg bg-teal-400 py-2 font-bold text-navy hover:bg-teal-300"
          >
            Entrar
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="mx-auto min-h-screen max-w-6xl px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-white">
            titular<span className="text-teal-400">-direto</span>
            <span className="ml-2 text-sm font-normal text-slate-400">painel do administrador</span>
          </h1>
          <p className="text-sm text-slate-400">
            Pedidos do titular (LGPD) · SLA de {statusInfo?.sla_days ?? 15} dias · provedor:{' '}
            {statusInfo?.provider ?? '—'}
          </p>
        </div>
        <div className="flex gap-2">
          <a
            href="/v1/admin/auditoria.csv"
            className="rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-200 hover:border-teal-400"
          >
            Exportar auditoria (CSV)
          </a>
          <button
            onClick={runRetention}
            className="rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-200 hover:border-teal-400"
          >
            Rodar retenção (30 dias)
          </button>
          <button
            onClick={doLogout}
            className="rounded-lg bg-white/10 px-3 py-2 text-sm text-slate-200 hover:bg-white/20"
          >
            Sair
          </button>
        </div>
      </header>

      {statusInfo && !statusInfo.webhook_configurado && (
        <div className="mt-4 rounded-xl border border-amber-400/50 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          ⚠ Webhook da empresa <strong>não configurado</strong>: os pedidos ficam
          como “Aguardando empresa” e precisam ser respondidos manualmente por aqui.
          Configure <code>WEBHOOK_URL</code> + <code>WEBHOOK_SECRET</code> para o
          repasse automático. O bot nunca finge que repassou.
        </div>
      )}
      {statusInfo && statusInfo.outbox_failed > 0 && (
        <div className="mt-4 rounded-xl border border-red-400/50 bg-red-400/10 px-4 py-3 text-sm text-red-200">
          ⚠ {statusInfo.outbox_failed} mensagem(ns) na fila de envio falharam após todas
          as tentativas. Verifique o provedor de WhatsApp.
        </div>
      )}
      {notice && (
        <div className="mt-4 rounded-xl border border-teal-400/40 bg-teal-400/10 px-4 py-3 text-sm text-teal-200">
          {notice}
          <button onClick={() => setNotice('')} className="ml-3 underline">
            fechar
          </button>
        </div>
      )}

      <section className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(['aberto', 'aguardando_empresa', 'respondido', 'encerrado'] as TicketStatus[]).map(
          (s) => (
            <button
              key={s}
              onClick={() => setFilter(filter === s ? '' : s)}
              className={`rounded-xl border px-4 py-3 text-left ${
                filter === s
                  ? 'border-teal-400 bg-teal-400/10'
                  : 'border-white/10 bg-white/5'
              }`}
            >
              <div className="text-2xl font-extrabold text-white">
                {statusInfo?.tickets_por_status[s] ?? 0}
              </div>
              <div className="text-xs text-slate-400">{STATUS_LABEL[s]}</div>
            </button>
          ),
        )}
      </section>

      <main className="mt-6 grid gap-6 lg:grid-cols-5">
        <section className="lg:col-span-3">
          <h2 className="text-lg font-bold text-white">
            Tickets {filter ? `— ${STATUS_LABEL[filter as TicketStatus]}` : ''}
            {loading && <span className="ml-2 text-sm font-normal text-slate-400">carregando…</span>}
          </h2>
          {tickets.length === 0 ? (
            <p className="mt-3 rounded-xl border border-white/10 bg-white/5 p-4 text-sm text-slate-400">
              Nenhum ticket por aqui ainda. Quando um titular mandar “quero meus dados”
              no WhatsApp, o pedido aparece nesta lista com o cronômetro do SLA.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {tickets.map((t) => (
                <li key={t.id}>
                  <button
                    onClick={() => openTicket(t.id)}
                    className={`w-full rounded-xl border p-4 text-left ${
                      selected?.id === t.id
                        ? 'border-teal-400 bg-teal-400/5'
                        : 'border-white/10 bg-white/5 hover:border-white/25'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-sm font-bold text-teal-300">{t.id}</span>
                      <SlaBadge t={t} />
                    </div>
                    <div className="mt-1 text-sm text-slate-200">
                      {TIPO_LABEL[t.tipo] ?? t.tipo} · {STATUS_LABEL[t.status]}
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      Criado em {fmtDate(t.created_at)} · prazo até {fmtDate(t.sla_deadline)} ·
                      repasse: {t.webhook_status}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="lg:col-span-2">
          {selected ? (
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <h2 className="font-mono text-lg font-bold text-teal-300">{selected.id}</h2>
              <p className="mt-1 text-sm text-slate-300">
                {TIPO_LABEL[selected.tipo] ?? selected.tipo} · {STATUS_LABEL[selected.status]}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Contato: {selected.contato_mascarado} · criado em {fmtDateTime(selected.created_at)}
                <br />
                Prazo do SLA: {fmtDate(selected.sla_deadline)} · repasse: {selected.webhook_status}
              </p>

              <h3 className="mt-4 text-sm font-bold text-white">Mensagens</h3>
              <ul className="mt-2 space-y-2">
                {selected.mensagens.map((m) => (
                  <li
                    key={m.id}
                    className={`rounded-lg px-3 py-2 text-sm ${
                      m.direcao === 'out'
                        ? 'ml-6 bg-teal-400/15 text-teal-100'
                        : 'mr-6 bg-white/10 text-slate-200'
                    }`}
                  >
                    <div className="text-xs text-slate-400">
                      {m.direcao === 'out' ? 'Enviado ao titular' : 'Recebido do titular'} ·{' '}
                      {fmtDateTime(m.created_at)}
                    </div>
                    <div className="whitespace-pre-wrap">
                      {m.texto ?? '(texto apagado — dado de confirmação ou retenção de 30 dias)'}
                    </div>
                  </li>
                ))}
                {selected.mensagens.length === 0 && (
                  <li className="text-sm text-slate-400">Sem mensagens registradas.</li>
                )}
              </ul>

              <h3 className="mt-4 text-sm font-bold text-white">Auditoria (só metadados)</h3>
              <ul className="mt-2 space-y-1 text-xs text-slate-400">
                {selected.auditoria.map((a) => (
                  <li key={a.id}>
                    {fmtDateTime(a.created_at)} — <span className="text-slate-200">{a.evento}</span>{' '}
                    <span className="font-mono">{a.meta}</span>
                  </li>
                ))}
              </ul>

              {selected.status !== 'encerrado' && (
                <div className="mt-4">
                  <label htmlFor="reply" className="text-sm font-bold text-white">
                    Responder ao titular no WhatsApp
                  </label>
                  <textarea
                    id="reply"
                    rows={4}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Escreva a resposta — ela chega no WhatsApp do titular com o protocolo."
                    className="mt-1 w-full rounded-lg border border-white/15 bg-navy-soft px-3 py-2 text-sm text-white outline-none focus:border-teal-400"
                  />
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={respond}
                      disabled={!replyText.trim()}
                      className="rounded-lg bg-teal-400 px-4 py-2 text-sm font-bold text-navy disabled:opacity-40"
                    >
                      Enviar resposta
                    </button>
                    <button
                      onClick={closeTicket}
                      className="rounded-lg border border-white/15 px-4 py-2 text-sm text-slate-200"
                    >
                      Encerrar ticket
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-white/5 p-4 text-sm text-slate-400">
              Selecione um ticket para ver as mensagens, a auditoria e responder ao titular.
            </div>
          )}
        </section>
      </main>

      <footer className="mt-8 border-t border-white/10 pt-4 text-xs text-slate-500">
        titular-direto · O bot não guarda base de titulares. Os dados de confirmação (CPF e
        data de nascimento) vivem só na memória da conversa e são apagados após o repasse.
        Textos de mensagem são apagados após 30 dias; a auditoria guarda só metadados.
      </footer>
    </div>
  );
}
