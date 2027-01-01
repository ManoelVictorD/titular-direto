# SLO do titular-direto

Serviço medido: o canal de pedido do titular da LGPD auto-hospedado
(Docker, `GET /health` e `GET /metrics`), que recebe a conversa no
WhatsApp, emite protocolo, abre o ticket com prazo de 15 dias e
repassa por webhook com trilha de auditoria.

## Alvos (SLO)

- **Disponibilidade de entrada: 99,5%** das sondas de `GET /health` a
  cada minuto em janela móvel de 30 dias, na hospedagem do operador.
  Canal fora do ar é pedido do titular sem registro, por isso o alvo
  é o de serviço, não o de demonstração.
- **Protocolo emitido: 99,9%** das conversas que completam a
  identificação terminam com protocolo e prazo informados ao titular.
  Conversa abandonada no meio não conta; conversa completa sem
  protocolo conta contra o alvo.
- **Envio sem perda silenciosa:** a fila de saída tenta até 5 vezes
  com backoff de 5 s, 30 s, 120 s e 300 s; **99,0%** das mensagens
  entregam dentro dessas tentativas e o restante fica visível como
  falha para ação manual, nunca some.
- **Prazo legal:** ticket respondido dentro dos 15 dias da LGPD é
  obrigação, não meta com folga: alerta interno no dia 10 e meta de
  **100,0%** dentro do prazo. Atraso não se compensa com mês bom.

## Error budget

Error budget de disponibilidade: 0,5% da janela, cerca de 3,6 h em
30 dias; de protocolo, 0,1% das conversas completas. Metade queimada
em 7 dias congela funcionalidade nova; orçamento estourado ou protocolo
perdido por defeito da versão aciona o procedimento de ROLLBACK de
`docs/ROLLBACK.md`: reverter para a imagem da release anterior boa,
subir, conferir `/health` e `/metrics` e rodar uma conversa de teste
até o protocolo, sem apagar tickets nem a trilha de auditoria.

## Medição e revisão

Sonda do operador, contadores de `/metrics` e trilha de auditoria.
Período sem medição é SLO não comprovado. Revisão a cada release maior
e sempre que a ANPD mudar prazo ou formato do canal.

## Ensaio de recuperacao de desastre (DiRT, 2027-01-01)

Servico em producao: o canal de pedido do titular com ticket, SLA
de 15 dias e repasse por webhook. Ensaio periodico planejado, a
cada rotacao de especialistas: simular a queda do provedor de
mensagens e do webhook da empresa em ambiente de teste com dados
descartaveis, medindo a fila de saida, a retomada sem duplicar
ticket e o relogio do SLA durante a falha. Regras de engajamento
escritas antes: emergencia real prevalece, nenhum titular real no
ensaio, parada imediata se mensagem de verdade for atingida.
Comando e comunicacao exercitados junto, registro com hora e
HEAD. Esperado contra observado: nenhum pedido se perde, nenhum
prazo anda escondido e a trilha conta a falha. Achado vira
correcao com dono e prazo, provada em novo ensaio.
