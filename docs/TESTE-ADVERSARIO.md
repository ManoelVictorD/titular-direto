# Teste adversário — titular-direto (A21)

> Executado em 2026-12-07, antes do push da correção da baseline v2.3,
> como suíte automatizada em `src/__tests__/adversarial.test.ts` (32
> vetores). Os vetores são NOVOS — o `security.test.ts` já cobria headers,
> rate limit de login, formato do ticket, HMAC sem assinatura, poluição
> por cookie e o cookie Secure; nada aqui duplica aqueles. Nenhum vetor
> burlou uma defesa sem correção — os 32 passam. Um achado real foi
> corrigido na mesma passada (regra 23), antes do push — ver "Falhas
> encontradas". Um residual real foi documentado (replay do webhook),
> sem correção nesta passada — ver "Risco residual conhecido".

## Superfície

API Fastify de atendimento a pedidos do titular (LGPD art. 18): painel
admin com sessão por cookie HttpOnly + CSRF, tickets com SLA de 15 dias,
webhook de retorno da empresa assinado com HMAC-SHA256 e bot de WhatsApp
com máquina de estados de conversa (CPF + data de nascimento só em
memória, nunca persistidos).

## Vetores tentados e resultado

| # | Vetor | Alvo | Resultado |
|---|---|---|---|
| 1 | Sessão expirada (9 h depois de criada) | `validateSession()` | ✅ BLOQUEADO — devolve null e apaga a sessão do banco |
| 2 | Token aleatório / token vazio | `/v1/auth/me` | ✅ BLOQUEADO — 401 |
| 3 | Logout e reuso do cookie | sessão | ✅ BLOQUEADO — 401 após o logout |
| 4 | Cookie de A com CSRF de B | CSRF | ✅ BLOQUEADO — 403 (sessões isoladas) |
| 5 | Login com usuário `Admin` (maiúsculas) | login | ✅ BLOQUEADO — 401 (o usuário é case-sensitive) |
| 6–8 | respond/close/retention sem CSRF; com CSRF errado | CSRF | ✅ BLOQUEADO — 403 |
| 9 | GET autenticado sem CSRF | CSRF | ✅ CORRETO — GET não exige CSRF |
| 10 | Todas as rotas `/v1/admin` sem sessão | auth | ✅ BLOQUEADO — 401 |
| 11 | Filtro de status inválido / válido na listagem | `GET /v1/admin/tickets` | ✅ BLOQUEADO — 400 / 200 |
| 12 | Responder ticket encerrado; responder inexistente | ciclo de vida | ✅ BLOQUEADO — 409 / 404 |
| 13 | Resposta vazia / com 2001 caracteres | respond | ✅ BLOQUEADO — 400 |
| 14 | Payload acima de 256 KB | respond | ✅ BLOQUEADO — 413 |
| 15 | JSON malformado no login | parser JSON | ⚠️ ENCONTRADO E CORRIGIDO — o parser customizado devolvia 500; agora devolve 400 |
| 16 | Webhook com assinatura válida; corpo adulterado; segredo errado | `/v1/webhook-in` | ✅ BLOQUEADO — 200 / 401 / 401 |
| 17 | Assinatura sem `sha256=`, vazia ou ausente | `/v1/webhook-in` | ✅ BLOQUEADO — 401 |
| 18 | Replay do mesmo payload assinado | `/v1/webhook-in` | ✅ CORRIGIDO em 13/12/2026 — chave de idempotência persistida (replay responde `duplicate:true`, sem novo envio) + envelope opcional timestamp+nonce assinado com janela de 5 min; ticket encerrado responde 409 |
| 19 | ticket_id inexistente / com injeção SQL | `/v1/webhook-in` | ✅ BLOQUEADO — 404 (não 500) |
| 20 | Mensagem vazia / com 2001 caracteres; ticket_id vazio | `/v1/webhook-in` | ✅ BLOQUEADO — 400 |
| 21 | Sem `WEBHOOK_SECRET` configurado | `/v1/webhook-in` | ✅ CORRETO — 503 (falha fechada) |
| 22 | sign/verify com corpo/segredo errado, assinatura curta, ausente | `webhook.ts` (unidade) | ✅ BLOQUEADO — false em todos |
| 23 | "cancelar" em cada estado do fluxo | `stepFlow()` | ✅ CORRETO — cancela e apaga CPF/DOB; no idle, não cancela nada |
| 24 | 3 CPFs inválidos seguidos | `stepFlow()` | ✅ CORRETO — encerra no 3º e apaga os dados |
| 25 | CPF com pontos/traço | `stepFlow()` | ✅ CORRETO — aceito, guardado só com dígitos |
| 26 | CPF fora do estado certo (no idle / como DOB) | `stepFlow()` | ✅ CORRETO — fallback / data inválida, sem guardar nada |
| 27 | DOB impossível/futura/muito antiga; 29/02/2000 e AAAAMMDD | `parseDob()` | ✅ BLOQUEADO — null; bissexto e compacto passam |
| 28 | Mensagem com duas intenções | `detectIntent()` | ✅ CORRETO — eliminação tem prioridade sobre acesso |
| 29 | Texto vazio, só emoji, homoglifeo cirílico | `detectIntent()` | ✅ CORRETO — desconhecido / acesso genérico; o homoglifeo não contrabandeia outra intenção |
| 30 | Correção: detalhe curto pede mais; detalhe longo completa | `stepFlow()` | ✅ CORRETO — sem teto no detalhe (documentado) |
| 31 | Sessão em "done" não aceita mais nada | `stepFlow()` | ✅ CORRETO — sem completar de novo |
| 32 | CPF com dígitos repetidos, tamanho errado, dígito errado | `isValidCpf()` | ✅ BLOQUEADO — false |
| 33 | Cookie com `__proto__`/`constructor`/`prototype` | `parseCookies()` | ✅ BLOQUEADO — ignoradas, sem poluição |
| 34 | `createTicket` gera TD-XXXXXXXX com SLA de 15 dias; 50 tickets sem repetir id | `tickets.ts` | ✅ CORRETO |

## Falhas encontradas durante o teste (todas corrigidas antes do push)

1. **JSON malformado devolvia 500 (vetor 15)** — o parser customizado
   de `application/json` (que guarda o corpo bruto para o HMAC)
   repassava o erro do `JSON.parse` sem `statusCode`, e o Fastify
   devolvia 500 para um erro do cliente. Corrigido: o erro do parser
   agora carrega `statusCode: 400` (`src/server.ts`).

## Risco residual conhecido

- **Replay do webhook (vetor 18): CORRIGIDO em 13/12/2026** (auditoria
  quíntupla, frente 5). O `/v1/webhook-in` persiste a chave de
  idempotência derivada do material assinado — replay não gera nova
  mensagem nem auditoria — e aceita envelope `x-titular-timestamp` +
  `x-titular-nonce` com assinatura sobre `timestamp.nonce.corpo`
  (janela de 5 min) para respostas legítimas repetidas. Ticket
  encerrado não ressuscita (409).
- **Detalhe de correção sem teto (vetor 30):** o fluxo aceita um
  detalhe de correção de qualquer tamanho. O WhatsApp limita a mensagem
  na origem (~64 KB); o payload do webhook para a empresa cresce junto.
  Melhoria futura: teto de 2000 caracteres, igual ao das mensagens.
- **Sem MFA do admin:** exceção registrada (§5 do THREAT-MODEL, prazo
  de revisita 2027-03-06).

## Como reproduzir

```bash
npm test   # inclui src/__tests__/adversarial.test.ts (32 vetores)
```
