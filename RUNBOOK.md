# Runbook de operação: titular-direto

Procedimento derivado do README, dos workflows em `.github/workflows/`,
de `docs/SLO.md` e de `docs/ROLLBACK.md` deste repositório (ESP-20,
resolução 23/12/2026). Nada aqui foi inventado: sem endpoint, contato
ou etapa que o repositório não tenha.

## Escopo

O pedido vira um ticket com cronômetro de SLA de 15 dias (LGPD, art. 18, § 3º) e é repassado por webhook assinado (HMAC-SHA256) aos sistemas da empresa, que validam a identidade e executam o pedido. Tudo fica registrado numa auditoria append-only : só com metadados, nunca com dado pessoal. O painel de administração mostra os tickets abertos, o SLA correndo (com alerta quando faltam 3 dias), e permite responder e encerrar cada pedido.

## Subida local

```bash
npm run dev
npm run start
npm test
npm run build
docker compose up --build
```

Os comandos são os scripts reais do repositório; o detalhe de cada um
está no `README.md`. Segredo nunca vai para o repositório nem para
issue pública.

## Publicação

Push na branch principal dispara os workflows: `canary-trava.yml`, `ci.yml`, `fuzz.yml`, `pre-commit.yml`, `release.yml`, `scorecard.yml`, `secret-scan.yml`, `socket.yml`. Não ha workflow de Pages neste repositório: quem opera sobe o serviço ou o aplicativo no próprio ambiente. Não publique com CI vermelho; correção entra pelo fluxo normal.

## Saúde e verificação

Serviço medido: o canal de pedido do titular da LGPD auto-hospedado (Docker, `GET /health` e `GET /metrics`), que recebe a conversa no WhatsApp, emite protocolo, abre o ticket com prazo de 15 dias e repassa por webhook com trilha de auditoria. Disponibilidade de entrada: 99,5% das sondas de `GET /health` a cada minuto em janela móvel de 30 dias, na hospedagem do operador. Canal fora do ar é pedido do titular sem registro, por isso o alvo é o de serviço, não o de demonstração. Protocolo emitido: 99,9% das conversas que completam a identificação terminam com protocolo e prazo informados ao titular. Conversa abandonada no meio não conta; conversa completa sem protocolo conta contra o alvo. Confira também a demonstração ou o serviço abrindo, o console
limpo e a suíte verde no commit publicado. Falha de uptime só fecha
com recuperação verificada, nunca por silêncio.

## Incidente

- Registre o observado, o commit em produção e o horário antes de
  corrigir. Correção entra pelo fluxo normal, com CI verde, nunca por
  edição direta no artefato publicado.
- Dado ou resultado errado: reproduza com a entrada informada e
  corrija a regra ou a base com fonte e data, registrando no
  `CHANGELOG.md`.
- Vulnerabilidade ou segredo exposto nunca vai para issue pública:
  siga o canal privado de `SECURITY.md`.
- Roteiro geral em `docs/INCIDENT-RESPONSE.md`.

## Rollback

- Identifique a última release/tag boa (GitHub Releases).
- Restaure o artefato dela (Pages: redeploy do commit da tag; serviço: imagem/binário da release) sem tocar dado do usuário.
- Verifique: demonstração abrindo, console limpo, suíte verde no commit restaurado.
- Registre causa e correção no CHANGELOG antes de nova release. Drill: exercitar este roteiro a cada release maior.
- Registre causa e correção no `CHANGELOG.md` antes de nova release.
- Exercite este roteiro a cada release maior, como pede
  `docs/ROLLBACK.md`.

## Contatos e papéis

- Mantenedor: conta `ManoelVictorD` no GitHub, dona do repositório.
- Dúvida de uso e bug: templates de issue do repositório, sem dado
  pessoal nem segredo, conforme `SUPPORT.md`.
- Segurança: somente o relato privado descrito em `SECURITY.md`.
- Não ha plantão, telefone nem e-mail de suporte publicados neste
  repositório; não prometa prazo fora de `SUPPORT.md` e `docs/SLO.md`.
