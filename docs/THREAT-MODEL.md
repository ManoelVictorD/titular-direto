# Modelo de ameaça — titular-direto

## Ativos (o que precisa ser protegido)

| Ativo | Por que é valioso |
|---|---|
| Dados de confirmação do titular (CPF + data de nascimento) | Identificadores fortes — com eles, um atacante pode se passar pelo titular |
| Número de WhatsApp do titular | Dado pessoal; permite contato e correlação de identidade |
| Conteúdo dos pedidos (ex.: detalhe de correção) | Dado pessoal do titular |
| Sessão do painel de administração | Dá acesso a todos os tickets e à resposta em nome da empresa |
| Segredo do webhook (HMAC) | Permite forjar pedidos em nome do bot e forjar respostas da empresa |
| Sessão do Baileys (`./data/auth`) | Dá controle do número de WhatsApp do canal |

## Atacantes e cenários

| Atacante | Cenário | Controles |
|---|---|---|
| Titular malicioso | Finge ser outra pessoa e pede os dados dela | 2 dados de confirmação exigidos; validação final nos sistemas da empresa (webhook); o bot nunca entrega dado nenhum — só repassa o pedido |
| Atacante na rede | Intercepta o webhook e lê/rouba os dados do pedido | HTTPS obrigatório no webhook (URL por env; o README orienta); HMAC-SHA256 prova a origem; payload nunca vai para log |
| Atacante no webhook | Forja uma "resposta da empresa" para encerrar o pedido | HMAC verificado em `/v1/webhook-in` com comparação em tempo constante; sem assinatura válida, 401 |
| Atacante no painel | Adivinha a senha do admin ou rouba a sessão | Argon2id; rate limit progressivo no login (5 tentativas / 15 min por IP -> bloqueio de 15 min; reincidência na última hora -> 60 min) + 429 com `Retry-After`; sessão HttpOnly + SameSite=Lax com expiração de 8 h; CSRF em todo POST que muda estado |
| Atacante com acesso ao disco | Lê o banco e extrai dados de titulares | Minimização por desenho: CPF e data de nascimento nunca são persistidos; textos de mensagem apagados após 30 dias; auditoria só com metadados; o JID fica no banco (necessário para responder) — o disco do servidor é o perímetro, e o README orienta cifrar o volume |
| Vazamento de log | Log de aplicação ou de auditoria contém dado pessoal | Logs só com metadados; auditoria com allowlist de chaves (rejeita qualquer outra chave); teste automatizado com dados marcados verifica que nada vaza |
| Abuso do canal | Usa o número do bot para spam / disparo em massa | O bot só responde a quem escreveu primeiro; sem disparo em massa; volume baixo; número dedicado (ver `docs/whatsapp-evolucao.md`) |
| Negação de serviço | Enche o bot de mensagens e derruba o processo | Falha isolada por mensagem (o handler nunca derruba o socket); fila outbox com retry limitado (5 tentativas); validação Zod em toda entrada da API |
| Dependência comprometida | Pacote npm malicioso | Lockfile versionado; Baileys pinado em 6.7.24 (nunca `latest`); Dependabot; Trivy na imagem no CI; Gitleaks no histórico |

## O que NÃO é ameaça neste projeto (fora de escopo, documentado)

- **A exportação/exclusão real dos dados** acontece nos sistemas da empresa
  (fora de escopo da v1). Se a empresa não validar a identidade no webhook,
  o pedido pode ser atendido errado — o painel manual existe para empresas
  sem sistema, e o README deixa claro que a validação é responsabilidade
  da empresa.
- **O WhatsApp não oficial pode banir o número** — fora do controle do
  código; mitigado com número dedicado e volume baixo, e com o caminho de
  evolução para a Cloud API oficial.
- **O bot não verifica se a empresa respondeu certo** — ele vigia o prazo
  (SLA) e registra a auditoria; o conteúdo da resposta é responsabilidade
  da empresa.

## Controles por camada (resumo)

- **Conversa:** 2 dados de confirmação; 3 tentativas e encerra; "cancelar"
  apaga a sessão; dados nunca persistidos.
- **Transporte:** webhook por HTTPS + HMAC-SHA256 + timeout 5 s + retry 3x.
- **Aplicação:** Zod em toda entrada; prepared statements (sem concatenação
  de SQL); CSRF; rate limit; sessão com expiração.
- **Dados:** retenção de 30 dias; auditoria só com metadados; hash do
  contato em vez do número no log.
- **Infra:** Docker multi-stage, usuário não-root; segredos só por env;
  `.env` nunca commitado; Gitleaks com histórico completo no CI.

## Camadas adicionais (2026-12-06 — além da baseline)

Implementadas nesta data; cada item tem teste automatizado ou evidência em
`src/__tests__/security.test.ts` / `src/__tests__/rateLimit.test.ts`:

- **Rate limiting geral**: `src/rateLimit.ts` — 200 req/min por IP em `/v1/*`,
  60 req/min por IP no `/v1/webhook-in` (endpoint público assinado); 429 com
  header `Retry-After`. `/health` isento (healthcheck do Docker). Limitador
  em memória (1 instância por instalação); em deploy multi-instância, trocar
  por limitador distribuído.
- **Login com bloqueio progressivo**: `src/auth.ts` — 5 falhas → 15 min;
  reincidência na última hora → 60 min; sucesso limpa o contador. Correção
  junto: a versão anterior contava até o login certo como tentativa.
  CAPTCHA não adotado: sem provedor externo nem segredo de terceiros neste
  projeto auto-hospedado; o bloqueio progressivo + Argon2id é o controle
  vigente.
- **Security headers**: `src/securityHeaders.ts` (equivalente manual ao
  Helmet, sem nova dependência) — CSP restritiva (`default-src 'self'`,
  `frame-ancestors 'none'`, `object-src 'none'`), HSTS,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Permissions-Policy` restritiva. Aplicados
  a todas as respostas via hook `onSend`. Verificado com `curl -I` no
  servidor local (headers presentes).
- **CORS**: nenhum plugin de CORS registrado — o painel é servido pelo
  próprio servidor (same-origin); nenhuma origem cruzada é aceita. Restritivo
  por ausência, por decisão.
- **Validação de entrada**: `:id` do ticket validado como `TD-XXXXXXXX`
  (8 hex maiúsculos) nas rotas de detalhe/resposta/encerramento (400 se fora
  do formato). O restante já usava Zod (login, resposta, webhook-in) e
  allowlist de status — sem mudança. Webhook de retorno verificado por HMAC
  (teste existente + teste de 401 sem assinatura mantido).
- **Timeout e limite de payload**: `bodyLimit` 256 KiB, `connectionTimeout`
  e `requestTimeout` de 30 s no Fastify.
- **Logs sem dado sensível**: revisado — `bot.ts`/`flow.ts` não logam
  conteúdo; o log de erro do Baileys registra só metadados; a auditoria
  contém só metadados (teste existente). Nada a mascarar além do já feito.
- **Dependabot**: cobre npm, GitHub Actions e Docker.
- **CodeQL security-extended**: job `CodeQL (security-extended)` no CI, além
  do Semgrep. **Dependency review**: job no CI (só em PR, falha em HIGH+).
- **Branch protection**: `main` exige PR + status checks do CI (verificado
  via API; pushes via API do mantenedor continuam funcionando).

## Rotação de segredos

Nenhum segredo está hardcoded; todos vivem em variáveis de ambiente
(ver `.env.example`). Para rotacionar:

| Segredo | Como rotacionar |
|---|---|
| `ADMIN_PASSWORD` | Troque no `.env`, apague a linha do admin na tabela `admins` (`DELETE FROM admins WHERE username='admin'`) e reinicie — o hash novo é gerado na subida. Apague também as linhas da tabela `sessions` para invalidar sessões ativas. |
| `WEBHOOK_SECRET` | Gere outro segredo, troque no `.env` **e** no sistema da empresa (os dois lados precisam do mesmo valor) e reinicie. |
| `DATABASE_PATH` / banco | O banco é um arquivo SQLite local — proteja o arquivo e o volume; sem senha de banco a rotacionar. |
| Sessão Baileys (`data/`) | Apague a pasta de sessão e pareie de novo (QR no log). |

Se um segredo vazar: rotacione imediatamente, revogue o antigo no provedor
e registre o incidente (data, escopo, ação) — nunca apenas "troque e esqueça".
