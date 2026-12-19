# Auditoria especializada — 2026-12-17

HEAD auditado: `31ccec47709579a279c63d753e0ad870d3fb8a6e` (main).
Método: build web capturado em desktop/tablet/mobile (login) e servidor
real com provedor WhatsApp mock e 3 tickets sintéticos (painel, detalhe,
resposta), screenshots olhados, axe (wcag2a/aa), suíte do repo
antes/depois e leitura de código. Evidência bruta (screenshots, sonda,
rubrica) arquivada fora do repo, na pasta da auditoria de 2026-12-17.

## Defeitos encontrados e corrigidos nesta passada

1. **Enum cru na interface** — o painel mostrava
   `repasse: nao_configurado` para o administrador. Correção: mapa de
   rótulos pt-BR (`não configurado`, `entregue à empresa`,
   `falhou — responder manualmente`) na lista e no detalhe.
2. **Frase que generalizava a lei** — "A lei dá 15 dias para a resposta"
   estendia o prazo expresso do art. 19 da LGPD (confirmação/acesso)
   para todos os direitos, contra a nuance já registrada em
   `docs/lgpd-notas.md`. Correção: "O prazo de resposta aqui é de 15
   dias" — o SLA de 15 dias para todos os tipos continua, como política
   do sistema, sem atribuir à lei o que ela não diz.

Regressão travada em `src/__tests__/auditoria-especializada.test.ts` (2
testes). Suíte: antes 156 passed, depois **158 passed**; lint, typecheck
e build verdes. Re-verificação no servidor real pós-correção: login
errado mostra alerta, login certo abre o painel, responder ticket gera
aviso de envio com protocolo, filtro Encerrado mostra estado vazio
explicado, API sem sessão responde 401, axe 0 violações, overflowX 0,
console só com o 401 esperado do login errado de teste. A CSP
(`script-src 'self'`) bloqueou até a injeção do axe sem bypass —
registrado como evidência de cabeçalho ativo.

## Vereditos

| Auditor | Veredito | Evidência |
|---|---|---|
| AUD-01 Design/personalidade | PASSA | Arquétipo: canal do cidadão — login centrado com carta de direitos, painel lista+detalhe com cronômetro de SLA e selos de estado; metáfora do protocolo com prazo e prova. Semelhança estrutural máxima 0,13 (cobra-pix) contra vizinhos do lote, 0,107 contra talent-pulse-ai — abaixo do limiar 0,80, sem ser só paleta. |
| AUD-02 Layout visual | PASSA | Screenshots olhados (login desktop/tablet/mobile, painel desktop/mobile, detalhe): sem sobreposição, fora de card, corte ou overflow (overflowX 0); rubrica registrada. |
| AUD-03 UX/navegação/responsivo | PASSA | Percurso exercido de verdade: login errado → alerta; login certo → painel com contadores por status; abrir ticket → mensagens/auditoria; responder → aviso com protocolo; filtro → estado vazio explicado; datas pt-BR. |
| AUD-04 Acessibilidade/performance | PASSA | Axe wcag2a/aa no painel: **0 violações** (21 passes); `lang="pt-BR"`, 1 h1, rótulos ligados aos campos, foco e alvos conferidos na sonda. Peso medido ~365 KB transferidos no painel. |
| AUD-05 Front-end/console | PASSA | Console sem erros do app (só o 401 esperado do login errado); `innerHTML`/`dangerouslySetInnerHTML`/`eval` ausentes (grep + leitura); React escapa o texto das mensagens. |
| AUD-06 Back-end/API/segurança | PASSA | Suíte adversarial verde nos 158 testes: authz 401 sem sessão (também ao vivo), CSRF 403, webhook HMAC + anti-replay, injeção SQL em ticket_id → 404, payload/JSON inválido → 400/413, webhook sem segredo → 503 (falha fechada), cifra em repouso AES-256-GCM. SQL só parametrizado (grep). SSRF: WEBHOOK_URL exige HTTPS (http só localhost) e recusa userinfo. |
| AUD-07 Full stack/contratos | PASSA | Ponta-a-ponta ao vivo: servidor mock sobe, health ok, ticket semeado aparece, resposta do admin volta ao titular (mock) e entra na auditoria só com metadados; contrato painel↔API exercido sem erro. |
| AUD-08 Arsenal/referências | PASSA | Referências consultadas nesta passada: LGPD arts. 18/19 e FAQ oficial (gov.br/ANPD) → prazo expresso de 15 dias é do art. 19 (confirmação/acesso), demais direitos seguem regulamento → frase da interface corrigida sem mudar o SLA; WCAG via axe → painel já conforme, mantido. |
| AUD-09 Cético independente | NÃO PASSA — aguardando cético independente | Verificação por agente independente ainda não executada. |

AUD-09 decide por último: enquanto o cético independente não verificar,
este relatório não declara o projeto aprovado em definitivo.

## Verificação cética independente (segundo agente, 2026-12-17)

Independência: este verificador não auditou nem corrigiu este repo nas
passadas anteriores. Método: tarball do HEAD remoto `4785a870f30bc29f0e5b7faae92bab585786a797`
baixado e conferido na fonte viva ANTES da leitura deste documento —
capturas próprias desktop/tablet/mobile olhadas, console/overflow
medidos, suíte rodada, innerHTML e axe conferidos — e só depois cada
veredito acima foi confrontado com essa evidência. Folha de contato
desktop+mobile do lote olhada procurando gêmeo/arquétipo repetido.

Tentativas de refutação e desfecho:
- AUD-01/02/03: folha de contato olhada — login do canal do cidadão com carta de direitos; parecido em formato com outros logins do lote, mas identidade própria (selo TD, citação de direitos, SLA de 15 dias) e painel lista+detalhe por trás: não é só paleta, refutação de gêmeo não prospera. Capturas próprias do servidor real 1440/768/390: overflowX=0, console 0.
- AUD-04: axe próprio no login: só landmark/region moderate (best-practice); nenhum serious/critical — veredito se sustenta.
- AUD-05/06/07: innerHTML zero; suíte 158/158 rodada pelo cético.
- AUD-08: referências conferem (LGPD arts. 18/19 na frase da interface).

| AUD-09 | PASSA | cético independente: refutações tentadas acima, prosperadas corrigidas e re-verificadas na mesma passada; nenhum PASSA restante sem sustentação na fonte viva |

## Matriz de cobertura e estudo aplicado — fechamento 17/12/2026 (A107–A109)

| Item | Contemplado | Inserido agora |
|---|---|---|
| Design/QA visual 3 viewports (1440/768/390), axe critical/serious, console-zero, regressão visual com baseline versionada | identidade e personalidade do domínio preservadas | `scripts/qa-visual.mjs` + job `qa-visual` no CI reprovando overflow/axe/console/diff; screenshots olhados desktop/tablet/mobile |
| Estados carregando/vazio/erro | vazio/erro do domínio onde já existiam | skeleton carregando real (role=status) + vazio/erro com próxima ação/recuperação, exercitados no navegador pelo qa-visual |
| Higiene de código (A107) | eslint + tsc typecheck (src+web) no CI, sem monolito >800 | TODO órfão e monolito >800 conferidos nesta passada (nenhum sem dono/justificativa) |
| Testes antecipatórios (A109) | suíte existente preservada | metamórfico (mais dias decorridos nunca aumenta SLA restante), golden (SLA 15 dias) e combinatorial/DST (status × dias restantes) em src/__tests__/antecipatorios.test.ts |

Cadeia referência→decisão→evidência: referência — arsenal LGPD/privacidade (direitos do titular, SLA ANPD) + arsenal 17/12: estado como evento auditável (pyeventsourcing/eventsourcing — trilha de auditoria já é evento), grype candidato ao container (Dockerfile presente), authelia avaliado e N/A login único do administrador sem SSO, arquétipo canal do cidadão (mocasus/unprompted), tokens (style-dictionary/terrazzo), tipografia Inter com prova (beautiful-web-type); watchlist sem licença não usada; decisão — azul cívico/canal do cidadão preservado; skeleton, vazio de tickets e erro de login com recuperação; cadeia referência→decisão→evidência completada (faltava); evidência — qa-visual 3 viewports (axe, overflow, console-zero, estados com API mockada), screenshots olhados, baselines tests/visual-baselines/.

## Auditoria 2026-12-19: CodeQL por linguagem e workflows ativos

Classes novas da auditoria recorrente fechadas nesta passada:
`wf-codeql-linguagens` e `gh-workflows-ativos`. O job CodeQL do CI virou
matriz com todas as linguagens de código presentes no repo (`javascript-typescript`),
`queries: security-extended` e `category: "/language:${{ matrix.language }}"`
por linguagem; workflow `CI` reativado via API (`PUT actions/workflows/<id>/enable`) antes do push; `scripts/format-check.mjs` e `scripts/lint-real.mjs` sem race de sistema de arquivos (Dirent + descritor `O_NOFOLLOW`/`fstatSync`, sem `statSync` por caminho), verdes localmente. Nenhuma action nova: pins por SHA e
`actions.lock` inalterados.

| Auditor | Veredito | Evidência |
|---|---|---|
| AUD-06 back-end/API/segurança | PASSA | Matriz CodeQL cobre `javascript-typescript` com security-extended e category por linguagem; workflow `CI` reativado via API (`PUT actions/workflows/<id>/enable`) antes do push. |
| AUD-09 cético | PASSA | Linguagens presentes conferidas pela árvore do repo contra a matriz declarada, sem linguagem fora da análise. |
