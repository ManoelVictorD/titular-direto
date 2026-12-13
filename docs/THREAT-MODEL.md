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
| Atacante na rede | Intercepta o webhook e lê/rouba os dados do pedido | HTTPS obrigatório e **imposto pela config** (`WEBHOOK_URL` com `http://` só é aceito para localhost em dev); HMAC-SHA256 prova a origem; payload nunca vai para log |
| Atacante no webhook | Forja uma "resposta da empresa" para encerrar o pedido | HMAC verificado em `/v1/webhook-in` com comparação em tempo constante; sem assinatura válida, 401 |
| Atacante no painel | Adivinha a senha do admin ou rouba a sessão | Argon2id; rate limit progressivo no login (5 tentativas / 15 min por IP -> bloqueio de 15 min; reincidência na última hora -> 60 min) + 429 com `Retry-After`; sessão HttpOnly + SameSite=Lax com expiração de 8 h; CSRF em todo POST que muda estado |
| Atacante com acesso ao disco | Lê o banco e extrai dados de titulares | Minimização por desenho: CPF e data de nascimento nunca são persistidos; textos de mensagem apagados após 30 dias; auditoria só com metadados; o JID fica no banco (necessário para responder) — o disco do servidor é o perímetro, e o README orienta cifrar o volume |
| Vazamento de log | Log de aplicação ou de auditoria contém dado pessoal | Logs só com metadados; auditoria com allowlist de chaves (rejeita qualquer outra chave); teste automatizado com dados marcados verifica que nada vaza |
| Abuso do canal | Usa o número do bot para spam / disparo em massa | O bot só responde a quem escreveu primeiro; sem disparo em massa; volume baixo; número dedicado (ver `docs/whatsapp-evolucao.md`) |
| Negação de serviço | Enche o bot de mensagens e derruba o processo | Falha isolada por mensagem (o handler nunca derruba o socket); fila outbox com retry limitado (5 tentativas); validação Zod em toda entrada da API |
| Dependência comprometida | Pacote npm malicioso | Lockfile versionado; Baileys pinado em 7.2.0 (nunca `latest`; 6.7.24 → 7.2.0 em 09/12/2026, extensão A36 v2.6: o 6.7.24 trazia `libsignal` por URL git, proibida pela baseline — removido pelo bump); Dependabot; Trivy na imagem no CI; Gitleaks no histórico |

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
- **Branch protection**: `main` exige status checks do CI (sem exigir PR) (verificado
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

## Cadeia de suprimentos (A17–A19, A25)

- **Actions fixadas por SHA** (A17): todo `uses:` do CI usa SHA de commit, não
  tag móvel — uma tag pode ser reescrita, o SHA não. O Dependabot
  (github-actions) propõe a atualização quando sai versão nova.
- **Scorecard** (A18): workflow `.github/workflows/scorecard.yml` (OSSF,
  semanal às segundas 06:00 UTC + sob demanda), publica o resultado no code
  scanning. Não bloqueia nada — é medição.
- **SARIF + CodeQL estendido** (A19): Semgrep (bloqueante) envia SARIF com
  `upload-sarif@v4`; CodeQL com `queries: security-extended`.
- **SBOM** (A25): o CI gera um SBOM CycloneDX (`sbom.cdx.json`) a cada run e
  o publica como artefato do workflow.
- **Permissões mínimas do CI** (A23): topo `contents: read`; só o job do
  Semgrep tem `security-events: write` (e o job que publica o SBOM tem
  `actions: write`).

## Plano de resposta a incidente (A26)

Se algo der errado (segredo vazado, acesso indevido, dado exposto, serviço
fora do ar por causa de ataque):

1. **Quem**: o mantenedor (Manoel Victor Duarte — victorduarterabelo@gmail.com)
   é o responsável pela resposta; não há equipe de plantão.
2. **Conter**: parar o servidor, rotacionar `ADMIN_PASSWORD` (apagar a linha do admin na tabela `admins`) e `WEBHOOK_SECRET`, e invalidar as sessões (`DELETE FROM sessions`). Se a sessão Baileys vazar, apague a pasta de sessão e pareie de novo.
3. **Prazo**: contenção em até 24h após a detecção; correção definitiva na
   próxima release (ou imediatamente, se o risco for crítico).
4. **Comunicar**: avisar a empresa (canal do webhook) e o titular afetado via WhatsApp; se CPF/data de nascimento tiverem sido expostos, orientar o titular sobre o risco e registrar o incidente.
5. **Registrar**: anotar data, escopo, causa raiz e ação tomada neste
   THREAT-MODEL — nunca apenas "trocar e esquecer".

## Monitoramento (A28)

Sem monitoramento externo: o serviço é auto-hospedado em localhost, sem URL
pública para monitorar. O que existe: endpoint `/health`, logs do servidor e o alerta de saúde do CI.. Alerta externo (UptimeRobot
ou similar) só faz sentido se o serviço ganhar URL pública — decisão futura
do mantenedor.

## Backup e restauração (B12)

O banco é um arquivo SQLite local (`./data/titular-direto.db`). Backup
diário no host (cópia consistente com o banco em uso):

```bash
sqlite3 ./data/titular-direto.db ".backup 'backup-titular-$(date +%F).db'"
```

Teste de restore mensal: abrir a cópia com `sqlite3`, rodar
`PRAGMA integrity_check` e contar os tickets. Sem o backup, a perda do
arquivo é perda total do histórico — o backup é responsabilidade do
operador (cron no host).

## Resiliência (A22)

Sem dedup por message-id: o provedor só entrega `(jid, text)` — não há ID
de mensagem para deduplicar. O risco é baixo: a sessão é destruída após a
conclusão, então um redelivery não duplica ticket (reinicia o fluxo).

## Exceções registradas (§5)

- **MFA de admin ausente (B1)** — exceção registrada em 2026-12-06, prazo de
  revisita 2027-03-06. Motivo: implementar TOTP exige enrollment, códigos de
  recuperação e mudança no fluxo de login; uma implementação apressada pode
  travar o próprio admin fora do painel (lockout). O controle atual é
  Argon2 + senha mínima de 12 + bloqueio progressivo de login + sessão
  HttpOnly com expiração. Decisão sobre TOTP cabe ao mantenedor.

## Correção — baseline v2.3 (2026-12-07)

- **A32 (Node 20 → 22):** CI (`node-version: '22'`) e `engines`
  (`>=22.12` em `package.json` + lockfile); `Dockerfile` com
  `node:22-bookworm-slim` fixado por digest nos dois estágios
  (`sha256:d20a7b8b…`, verificado no Docker Hub em 07/12/2026). Mantido
  o `bookworm-slim` (não o `alpine`): o build stage usa `apt-get` e
  compila os módulos nativos (better-sqlite3/argon2).
- **A34 (`actions.lock`):** lockfile gerado + job `lockfile` no CI
  (`gh actions-lock --verify`); `zizmor` 1.33.1 no CI (job `zizmor`,
  action `zizmorcore/zizmor-action` v0.9.2 fixada por SHA) e local — 0
  achados após as correções (`persist-credentials: false` em todos os
  checkouts; cooldown de 7 dias no Dependabot).
- **A21 (teste adversário):** suíte em
  `src/__tests__/adversarial.test.ts` (32 vetores) +
  `docs/TESTE-ADVERSARIO.md`, executada localmente. Achado corrigido
  na mesma passada: JSON malformado devolvia 500 (agora 400). Residual
  replay do webhook corrigido em 13/12/2026 (idempotência persistida +
  envelope timestamp/nonce) — ver o documento.
- **A26 (plano de incidente):** `docs/INCIDENT-RESPONSE.md` criado.
- **A25 (SBOM):** já presente — o job `docker` do CI gera SBOM CycloneDX
  com Trivy e publica o artefato `sbom-titular-direto`; verificado, sem
  job duplicado.
- **PinnedDeps:** imagens Docker fixadas por digest (acima); todas as
  Actions fixadas por SHA (A17); `pipx install semgrep==1.188.0` sem
  hash — o Scorecard conta como não fixado (mesma situação do
  preco-certo: melhoria futura, ver o relatório).
- **Dependabot:** ignorado o major do `eslint` (≥ 10) em
  `.github/dependabot.yml` — o `@typescript-eslint` 8.x não suporta o
  ESLint 10 (o PR #12 do Dependabot quebrava o Lint); revisitar quando
  sair o `@typescript-eslint` compatível.
- **Testes:** 78 → 110 (32 vetores adversários novos).

## Correção — baseline v2.7 (2026-12-10, auditoria dupla)

- **A32 (Node 25 EOL → 24.24.0):** `Dockerfile` com `node:24.24.0-bookworm-slim` fixado por
  digest nos dois estágios (`sha256:115c0283…`, verificado na API do Docker Hub em 10/12/2026);
  CI (`node-version: 24.24.0`) e `engines` (`>=24.24.0` em `package.json` + lockfile). O Node 25
  está EOL e não recebe correção (release de segurança de 09/dez/2026, 17 CVEs).

## Canary token — tripwire de detecção (A49, plantada 11/12/2026)

- **URL:** https://canarytokens.com/terms/1is1mhh0awyfryw1taw2uh4dz/index.html (tipo URL, nunca credencial)
- **Alerta:** victorduarterabelo@gmail.com — se a URL for acessada, um alerta vai para o e-mail de monitoramento.
