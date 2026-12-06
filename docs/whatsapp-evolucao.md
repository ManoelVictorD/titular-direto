# WhatsApp — por que Baileys na v1 e como migrar para a Cloud API

## A situação

O WhatsApp não tem uma API pública gratuita e aberta para qualquer um
conectar um bot pelo número de celular. Há dois caminhos:

| Caminho | Como funciona | Prós | Contras |
|---|---|---|---|
| **Baileys (v1)** — API não oficial | O bot se conecta como se fosse o WhatsApp Web, pelo número de celular | Funciona hoje, sem conta Meta, sem custo, sem aprovação | Contra os termos de uso do WhatsApp; o número pode ser banido |
| **Cloud API (oficial, Meta)** | API oficial da Meta, com número verificado e token | Dentro dos termos; sem risco de banimento; suporte oficial | Exige conta Meta Business + número verificado + aprovação de templates; tem custo por conversa acima da cota gratuita |

A v1 usa o **Baileys**, com a **abstração do provedor** pronta para a
migração: a interface `WhatsAppProvider` (`src/whatsapp/provider.ts`) é a
mesma nos dois casos, e a troca é por variável de ambiente
(`WHATSAPP_PROVIDER=baileys|cloud`). Nada no resto do código muda.

## Mitigações do risco de banimento (v1)

As mesmas do cobra-pix — o risco existe e é mitigado, não eliminado:

1. **Número dedicado** — use um número só para o canal do titular. Nunca
   o número pessoal de alguém da empresa.
2. **Volume baixo e humano** — o bot só responde a quem escreveu primeiro.
   Sem disparo em massa, sem lista de transmissão, sem mensagem
   promocional. O fluxo inteiro é 1:1 e iniciado pelo titular.
3. **Intervalo entre mensagens** — as respostas saem pela fila (`outbox`),
   uma por vez, com retry espaçado.
4. **Sessão em volume Docker** (`./data/auth`) — nunca no repositório.
   Se a sessão cair, escaneie o QR novamente no terminal.
5. **Sem automação agressiva** — o bot não manda mensagem fora do fluxo do
   pedido (sem lembrete, sem marketing).

Se o número for banido, o canal para — os tickets já criados continuam no
painel, e nada se perde: a fila e a auditoria estão no banco. O caminho de
recuperação é migrar para a Cloud API.

## Versão pinada

`@whiskeysockets/baileys` **6.7.24 exato** — nunca `latest` (aponta para a
7.x, ainda em release candidate, com breaking changes) e nunca
`@adiwajshing/baileys` (pacote abandonado). O lockfile trava a versão.

## Como migrar para a Cloud API (v2)

1. Criar a conta no **Meta Business** e o app no Meta for Developers.
2. Verificar o número de telefone do canal (o número passa a ser gerenciado
   pela Meta; não é mais um chip com WhatsApp Web).
3. Gerar o **token de acesso** (permanente, guardado em env — nunca no
   código) e o **número de telefone ID**.
4. Implementar `src/whatsapp/cloud.ts`:
   - `send(to, text)`: `POST https://graph.facebook.com/v21.0/{phone-number-id}/messages`
     com `Authorization: Bearer <token>`.
   - Recebimento: expor o webhook da Meta (`POST /webhook-meta`, com
     verificação `GET` por token) e chamar o mesmo handler de mensagens
     que o Baileys usa.
   - Templates: a primeira mensagem para o titular fora da janela de 24 h
     precisa de template aprovado pela Meta — documentar os templates
     usados no README quando a migração acontecer.
5. Trocar `WHATSAPP_PROVIDER=cloud` no `.env` e reiniciar. Os testes com
   o provedor mockado continuam iguais — a interface não muda.

O esqueleto de `cloud.ts` já existe e falha com uma mensagem clara se
alguém tentar usá-lo antes da implementação — nunca finge que funciona.
