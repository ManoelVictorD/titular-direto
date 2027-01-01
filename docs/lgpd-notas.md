# Notas de LGPD — o que o sistema faz (e não faz) com os dados

## O prazo de 15 dias — o artigo exato

**Lei 13.709/2018 (LGPD), art. 18, § 3º:**

> "A confirmação de existência ou o acesso a dados pessoais serão
> providenciados, mediante requisição do titular: I — em formato
> simplificado, imediatamente; ou II — por meio de declaração clara e
> completa, que indique a origem dos dados, a inexistência de registro, os
> critérios utilizados e a finalidade do tratamento, observados os segredos
> comercial e industrial, fornecida no prazo de **até 15 (quinze) dias**,
> contado da data do requerimento do titular."

Nuance importante, verificada durante o build: o prazo expresso de 15 dias
vale para **confirmação de existência e acesso** (incisos I e II do art.
18). Para os demais direitos (correção, eliminação, oposição,
portabilidade), a lei fala em atendimento em prazo razoável, conforme a
complexidade. O sistema aplica **15 dias a todos os tipos de pedido** como
SLA operacional conservador — é mais rigoroso que o mínimo legal para os
demais tipos, e nunca menos. O alerta do painel dispara quando faltam 3
dias.

Os direitos cobertos pelo bot correspondem ao art. 18: confirmação e
acesso (I e II), correção (III), anonimização/bloqueio/eliminação (IV e VI)
e oposição/revogação (IX, c/c art. 18, § 2º).

Fontes: texto da Lei 13.709/2018, art. 18; orientações da ANPD sobre
direitos do titular.

## O que o sistema FAZ com os dados

| Dado | Onde vive | Por quanto tempo | Por quê |
|---|---|---|---|
| Número de WhatsApp do titular | Tabela `tickets` (JID, necessário para responder) | Enquanto o ticket existir | Sem ele não há como responder no WhatsApp |
| Texto das mensagens (pedido, resposta) | Tabela `mensagens` | **30 dias**, depois apagado pelo job diário (só metadados ficam) | O admin precisa responder; depois, minimização |
| CPF e data de nascimento (confirmação) | **Só na memória da sessão**, durante a conversa | Até o ticket ser criado — depois a sessão é destruída | É o dado mais sensível do fluxo; nunca é persistido |
| Hash do contato (SHA-256 do número) | Tabela `tickets` + auditoria | Enquanto o ticket existir | Identificar o ticket sem expor o número no log |
| Detalhe da correção (ex.: novo endereço) | Tabela `mensagens` (como mensagem do pedido) | 30 dias | É o conteúdo do pedido; o admin precisa dele para corrigir |
| Metadados do ticket (tipo, timestamps, status) | Tabelas `tickets` + `auditoria` | Indefinido (append-only) | Trilha de auditoria: provar que o pedido foi atendido no prazo |

## O que o sistema NÃO faz

- **Não guarda base de titulares** (decisão travada do Manoel, 2026-12-06):
  o bot não tem cadastro de clientes, não valida a identidade sozinho e
  não entrega dado nenhum ao titular. Ele só repassa o pedido à empresa,
  que valida nos próprios sistemas.
- **Não exporta nem apaga dados nos sistemas da empresa**: a execução real
  do pedido (gerar a cópia dos dados, excluir o cadastro) acontece fora
  daqui, por webhook ou pelo painel manual.
- **Não registra dado pessoal em log**: logs de aplicação e auditoria
  contêm só metadados. Isso é verificado por teste automatizado com dados
  marcados (`src/__tests__/audit.test.ts` e `integration.test.ts`).
- **Não cobra nada do titular**: o exercício dos direitos é gratuito
  (LGPD, art. 18, § 1º — o requerimento é gratuito).

## Papéis (LGPD)

- **A empresa que instala o sistema é a controladora**: ela decide a
  finalidade, valida a identidade do titular e executa o pedido. O
  titular-direto é ferramenta dela (operador, no sentido da lei, na
  medida em que trata dados por conta dela).
- **Responsabilidade da empresa**: validar a identidade no webhook antes
  de entregar/apagar qualquer dado; responder dentro do SLA; manter o
  webhook por HTTPS; guardar o segredo do HMAC com segurança.
- **Se a empresa não tiver webhook**, o painel manual resolve — mas a
  validação continua sendo dela, antes de responder.

## Direitos do titular — como exercer fora do bot

O bot é um canal, não o único: o titular pode exercer os mesmos direitos
por qualquer canal da empresa (e-mail, telefone, presencial) e pode
reclamar à ANPD (art. 18, § 1º, c/c art. 20 e seguintes). O bot nunca
impede nem substitui esses canais.

## Retenção e exclusão

- Textos de mensagem: apagados automaticamente após 30 dias (job diário;
  pode ser disparado manualmente no painel).
- Tickets e auditoria: mantidos como registro de que o pedido foi
  atendido no prazo. Não contêm dado pessoal além do JID do ticket
  (necessário para responder) e do hash do contato.
- Para apagar um ticket por completo (ex.: a pedido do titular), apague a
  linha em `tickets` e as linhas correspondentes em `mensagens` e
  `auditoria` — documentar a operação no registro da empresa.

## Dever de reparar dano (LGPD art. 42, 2027-01-01)

Mapa de responsabilidade por operacao: a empresa que instala e
controladora dos pedidos dos titulares dela e responde pelo dano
patrimonial, moral, individual ou coletivo causado em violacao a
legislacao; quem hospeda e opera esta ferramenta por conta dela e
operador e responde solidariamente se descumprir a legislacao ou
instrucao licita da controladora, equiparando-se a controladora
nessa hipotese. Controladoras diretamente envolvidas no mesmo
tratamento respondem solidariamente, e quem reparar tem direito de
regresso contra os demais na medida da participacao. A trilha de
auditoria e os tickets sao a prova do tratamento, preservados
sabendo que o onus pode ser invertido a favor do titular. Canal de
atendimento a dano: o mesmo canal do pedido, com registro datado
da reclamacao, da apuracao e da reparacao dentro do SLA declarado,
sem apagar a trilha. Acao coletiva entra no dimensionamento
porque uma falha do canal atinge todos os titulares da empresa de
uma vez.
