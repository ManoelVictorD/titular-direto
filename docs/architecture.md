# Arquitetura — titular-direto

Método em 4 passos (system-design-primer): contexto → containers →
componentes → decisões.

## 1. Contexto

Com a ANPD aplicando sanções, toda empresa brasileira precisa de um canal
de pedido do titular — e a maioria não tem nenhum, ou tem um formulário que
ninguém checa. O titular-direto dá a qualquer empresa um canal funcionando
no WhatsApp em 10 minutos: o titular manda "quero meus dados" e o sistema
roda o fluxo completo — ticket, SLA de 15 dias, repasse por webhook e
trilha de auditoria.

**Atores:**

- **Titular** — manda o pedido no WhatsApp e recebe a resposta por lá.
- **Empresa (controladora)** — recebe o pedido por webhook (valida a
  identidade nos próprios sistemas) ou responde manualmente no painel.
- **Administrador** — acompanha tickets, SLA e auditoria no painel web.

**Decisão de desenho central (travada pelo Manoel): o bot NÃO guarda base
de titulares.** Ele só repassa o pedido; a validação da identidade acontece
nos sistemas da empresa. Ver `docs/lgpd-notas.md`.

## 2. Containers

```
Titular (WhatsApp)
  │
  ▼
Baileys 6.7.24 (não oficial, número dedicado)
  │  (ou MockWhatsAppProvider nos testes / CloudApiProvider na v2)
  ▼
Bot (Node 20 + TypeScript + Fastify v5) ── SQLite (better-sqlite3)
  │  ├─ Intents + fluxo da conversa
  │  ├─ Tickets + SLA + auditoria append-only
  │  ├─ Outbox (fila de envio persistida)
  │  └─ Painel admin (React + Tailwind v4, servido pelo próprio Fastify)
  │
  ▼  POST assinado (HMAC-SHA256), timeout 5 s, retry 3x
Empresa (webhook) ──► valida a identidade ──► responde via /v1/webhook-in
```

Um único processo, um único arquivo de banco. Não há fila externa, cache
externo nem serviço pago: a v1 é deliberadamente pequena e auto-hospedada.

## 3. Componentes

| Componente | Arquivo | Responsabilidade |
|---|---|---|
| Intents | `src/intents.ts` | Normalização pt-BR + palavras-chave + validação de CPF e data de nascimento (puros, testáveis) |
| Fluxo | `src/flow.ts` | Máquina de estados da conversa (saudação → tipo → 2 dados → ticket). Os dados vivem só na sessão em memória |
| Bot | `src/bot.ts` | Orquestra mensagem → fluxo → ticket → webhook → resposta; destrói a sessão após o repasse |
| Tickets | `src/tickets.ts` | Criação, SLA de 15 dias, transições de status, vista pública sem o JID |
| Auditoria | `src/audit.ts` | Log append-only com allowlist de metadados — nunca dado pessoal |
| Webhook | `src/webhook.ts` | HMAC-SHA256, timeout 5 s, retry 3x com backoff |
| Outbox | `src/outbox.ts` | Fila de envio persistida — a resposta nunca se perde se o processo cair |
| Retenção | `src/retention.ts` | Apaga textos de mensagem com mais de 30 dias (só metadados ficam) |
| Auth | `src/auth.ts` | Argon2id, sessão HttpOnly com expiração, CSRF, rate limit de login |
| Provedores | `src/whatsapp/` | Interface `WhatsAppProvider` + Baileys (v1) + Cloud API (esqueleto) + Mock (testes) |
| Servidor | `src/server.ts` | Fastify: API do painel, webhook de retorno, painel web estático |
| Painel | `web/` | React + Tailwind v4: tickets, SLA, responder/encerrar, CSV da auditoria |

### Modelo de dados (SQLite)

- `tickets` — id (`TD-XXXXXXXX`), tipo, status, canal, `contato_hash`
  (SHA-256), `contato_jid` (necessário para responder; nunca sai do
  servidor — o painel exibe máscara), `created_at`, `sla_deadline`,
  `responded_at`, `closed_at`, `webhook_status`, `webhook_attempts`.
- `mensagens` — id, ticket, direção, `texto` (NULL quando a mensagem era
  dado de confirmação ou após a retenção de 30 dias), `created_at`.
- `auditoria` — append-only: ticket, evento, `meta` (JSON, só metadados),
  `created_at`. Sem UPDATE/DELETE.
- `outbox` — fila de envio: destino, texto, status, tentativas, próxima
  tentativa.
- `admins` / `sessions` — admin (hash Argon2) e sessões (token como
  SHA-256, expiração, CSRF).
- `config` — chave/valor (reservado para configurações futuras).

### Fluxo de dados

1. Mensagem chega → intent (palavra-chave) → máquina de estados.
2. Coleta dos 2 dados de confirmação (CPF + data de nascimento) — só na
   sessão em memória; o texto bruto dessas mensagens nunca é gravado.
3. Ticket criado (SLA correndo) + auditoria `criado`.
4. Repasse por webhook HMAC (se configurado) → auditoria `repassado`; sem
   webhook, ou se o repasse falhar, o ticket fica `aguardando_empresa` e o
   painel avisa — falha fechada, nunca finge que repassou.
5. Empresa responde no painel ou via webhook de retorno → titular
   notificado no WhatsApp (via outbox) → ticket `respondido` → `encerrado`.
6. Job diário apaga textos com mais de 30 dias.

## 4. Decisões (ADRs)

| # | Decisão | Alternativa descartada | Por quê |
|---|---|---|---|
| 1 | Sem base de titulares (repassa; a empresa valida) | Bot com base própria e validação local | Privacidade por desenho (LGPD, minimização); menos dado sob responsabilidade do bot; decisão travada do Manoel |
| 2 | Intents por palavra-chave pt-BR, sem LLM | LLM para entender o pedido | Determinístico, custo zero, auditável; fallback educado cobre o que não casa |
| 3 | Baileys 6.7.24 pinado (não oficial) na v1 | Só Cloud API oficial desde o início | Funciona hoje sem conta Meta; abstração do provedor permite migrar por env (ver `docs/whatsapp-evolucao.md`) |
| 4 | SQLite via better-sqlite3 | Postgres | 1 empresa por instalação, volume baixo; arquivo único, zero config |
| 5 | SLA de 15 dias para todos os tipos | Prazos diferentes por tipo | Conservador e simples: o art. 18, § 3º fixa 15 dias para confirmação/acesso em declaração completa; aplicar a todos evita perder prazo (ver `docs/lgpd-notas.md`) |
| 6 | Outbox persistida em vez de envio direto | Enviar e rezar | A resposta nunca se perde se o processo cair; retry com backoff |
| 7 | Auditoria com allowlist de chaves de meta | Log livre | Garante por construção que nenhum dado pessoal entra na auditoria (testado com dados marcados) |
| 8 | Painel servido pelo próprio Fastify | Front separado | Deploy de 1 comando (`docker compose up`); sem CORS nem segundo serviço |

## Próximos passos / Roadmap (V2)

A V1 é a versão recomendada; a V2 fica registrada como intenção de
expansão, não como promessa de prazo (condição do Manoel, 2026-12-06).

- **Base local criptografada opcional, por empresa** — para empresas sem
  nenhum sistema: o bot passa a validar a identidade localmente, com os
  dados do titular criptografados em repouso (chave por instalação,
  rotação documentada) e retenção curta. A V1 (sem base) continua sendo o
  padrão.
- **Modo oficial Cloud API** — implementar `CloudApiProvider` (enviar +
  receber via webhook da Meta) e trocar por `WHATSAPP_PROVIDER=cloud`.
  Ver `docs/whatsapp-evolucao.md`.
- **Reconhecimento de documento/foto** — checagem de identidade mais forte
  para pedidos sensíveis (com consentimento explícito e retenção mínima).
- **Multi-empresa** — mais de um controlador por instalação (tenants),
  com isolamento de tickets e de webhook por empresa.
- **Notificação de SLA por e-mail/WhatsApp ao admin** — alerta automático
  quando faltam 3 dias e quando o prazo vence.
- **Relatório mensal de pedidos** — contagem por tipo, tempo médio de
  resposta e taxa de SLA cumprido (só metadados).
