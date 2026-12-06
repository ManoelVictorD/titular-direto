# Política de segurança

## Reportar uma vulnerabilidade

**Não abra uma issue pública** para vulnerabilidades de segurança.

Envie um e-mail para **victorduarterabelo@gmail.com** com o assunto
`[titular-direto] Vulnerabilidade de segurança`, descrevendo:

- o que acontece e onde (arquivo, rota, versão/commit);
- como reproduzir (passos mínimos);
- o impacto que você estima (o que um atacante consegue fazer).

Você receberá uma confirmação em até **5 dias úteis**. A correção será
priorizada conforme a severidade e publicada com crédito ao reporte, se você
quiser.

## O que este projeto protege

O titular-direto lida com **dados pessoais de titulares** (número de
WhatsApp, CPF e data de nascimento informados na conversa) e com o
**canal de exercício de direitos da LGPD** de uma empresa. Um problema aqui
pode vazar dado pessoal, permitir pedido falso em nome de outra pessoa ou
fazer a empresa perder o prazo legal de resposta. Ver
`docs/THREAT-MODEL.md` para o modelo de ameaça completo.

## Rotação de segredos

Se um segredo vazar, rotacione-o imediatamente (procedimento por segredo em
`docs/THREAT-MODEL.md`, seção "Rotação de segredos") e revogue o antigo no
provedor. Nenhum segredo está hardcoded — todos vivem em variáveis de ambiente.

## Práticas do projeto

- Nenhum segredo em código, log ou histórico (Gitleaks com varredura de
  histórico completo no CI).
- Senha de admin em Argon2; sessões com expiração; CSRF em todo POST que
  muda estado; rate limit no login.
- Os 2 dados de confirmação do titular (CPF e data de nascimento) vivem
  **só na memória da sessão** e nunca são persistidos — ver
  `docs/lgpd-notas.md`.
- O log de auditoria contém **só metadados** (nunca dado pessoal) — verificado
  por teste automatizado.
- Dependabot ativo; Trivy na imagem Docker no CI.

## Versões suportadas

A branch `main` é a única versão mantida. Use sempre o commit mais recente.
