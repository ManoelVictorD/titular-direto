# Resposta a incidente — titular-direto (baseline A26)

Plano curto para quando uma vulnerabilidade ou incidente for encontrado
neste repositório. O projeto atende pedidos do titular (LGPD art. 18)
via WhatsApp: há dados de confirmação (CPF e data de nascimento, só em
memória, nunca persistidos) e tickets com dados de contato — o dano de
um incidente aqui é exposição de dado pessoal e falsificação de pedido.
O plano é proporcional a esse escopo.

## 1. Quem age

- **Mantenedor:** Manoel Victor Duarte (victorduarterabelo@gmail.com).
- Reportes chegam por GitHub Security Advisory ou pelo e-mail acima
  (ver `SECURITY.md` — resposta em até 7 dias, correção em até 30 dias).

## 2. Como conter

| Situação | Contenção imediata |
|---|---|
| Segredo commitado por engano (`WEBHOOK_SECRET`, `ADMIN_PASSWORD`, token WhatsApp) | Girar o segredo (nova variável de ambiente) e remover do histórico com `git filter-repo` + force-push via API (nunca só `git revert`); Gitleaks + push protection bloqueiam a reentrada |
| Sessão de admin comprometida | Revogar a sessão (`DELETE FROM sessions`) e trocar a senha do admin; revisar a auditoria (`/v1/admin/auditoria.csv`) |
| Exposição de dados do titular (ticket, contato, CPF/DOB) | Corrigir a rota com teste de regressão que reproduz o vazamento; avisar os titulares afetados e a ANPD se houver dado pessoal exposto (LGPD, art. 48 — 3 dias úteis à ANPD). O CPF e a DOB vivem só em memória e nunca são persistidos — verificar se algum log os capturou |
| Webhook forjado (HMAC) | Girar o `WEBHOOK_SECRET` nos dois lados (servidor e empresa); revisar os tickets marcados como `respondido` via webhook (`actor: webhook_empresa` na auditoria) |
| Dependência vulnerável (HIGH/CRITICAL) | Travar a versão no lockfile ou subir para a corrigida; se não houver fix, registrar exceção no THREAT-MODEL (§ "Exceções registradas") e monitorar o advisory |
| Imagem Docker adulterada / base com CVE | Rebuild com a base fixada por digest atualizada (o digest está fixado no `Dockerfile`; subir o digest após verificar no Docker Hub) e re-rodar o Trivy |
| Erro de fluxo (ticket criado com dado errado, SLA errado) | Corrigir o serviço com teste de regressão que reproduz o caso; conferir o banco antes de qualquer correção de dado (`sqlite3` — o banco é local) e avisar na release |

## 3. Prazos

- **P0 (vazamento de segredo, exposição de dado pessoal, RCE):** conter em até **24 h**.
- **P1 (HIGH/CRITICAL em dependência):** corrigir na próxima janela de trabalho.
- **P2 (demais):** próximo ciclo, com registro no THREAT-MODEL.

## 4. Como comunicar

- Titulares afetados: contato direto (WhatsApp) + nota na release.
- Quem reportou: resposta no canal do reporte (Advisory/e-mail), com
  crédito se desejar, após a correção (divulgação coordenada — ver
  `SECURITY.md`).
- Se houver dado pessoal exposto: comunicação à ANPD e aos titulares
  conforme a LGPD (art. 48).

## 5. Como registrar

- Post-mortem curto no fim de `docs/THREAT-MODEL.md`: o que aconteceu,
  o que foi feito, o que mudou para não repetir. O CI tem que estar
  verde após a correção (A12) antes de qualquer declaração de resolvido.
