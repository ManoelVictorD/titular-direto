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
| Atacante no painel | Adivinha a senha do admin ou rouba a sessão | Argon2id; rate limit (5 tentativas / 15 min por IP); sessão HttpOnly + SameSite=Lax com expiração de 8 h; CSRF em todo POST que muda estado |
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
