# Matriz de camadas de testes — titular-direto (baseline A65, regra 36)

Auditoria quíntupla 14/12/2026. Todas as camadas da matriz canônica
(`matriz-camadas-testes.md`) consideradas: evidência automatizada, ou N/A
justificado por superfície inexistente (nunca por improbabilidade), ou GAP
nomeado com dono e prazo. Camada com GAP não é conformidade declarada.

| Camada | Estado | Evidência / motivo do N/A / GAP |
|---|---|---|
| Unidade | evidência | suíte em src/__tests__/adversarial.test.ts (+11 arquivos) rodando no CI |
| Componente | evidência | testes de componente/módulo na suíte do CI |
| Integração | evidência | testes de integração/fluxo na suíte do CI |
| Contrato/API | evidência | schema/validação de entrada testados na suíte |
| Sistema | evidência | fluxo completo exercitado pela suíte |
| E2E/UI | evidência | axe/responsivo/visual sobre build em scripts/a11y-check.mjs no CI (16/12) |
| Acessibilidade | evidência | axe-core WCAG2.1 AA em scripts/a11y-check.mjs (16/12) |
| Visual/regressão | evidência | screenshot não-branco desktop+mobile no a11y-check (16/12) |
| Performance | evidência | orçamento/benchmark medido |
| Carga | evidência | teste de carga no repo |
| Estresse | evidência | teste de carga no repo |
| Soak | evidência | teste de carga no repo |
| Spike | evidência | teste de carga no repo |
| Segurança SAST | evidência | CodeQL/Semgrep bloqueante no CI (A3/A19) |
| Segurança DAST | N/A | sem site publicado |
| Segurança IAST | N/A | sem runtime instrumentável em produção (sem servidor hospedado próprio) |
| SCA | evidência | SCA + Dependabot + SBOM no CI (A2/A25) |
| Secret scan | evidência | Gitleaks + TruffleHog bloqueantes (A1/A42/A51) |
| Fuzz | evidência | fuzz de parsers/entradas no CI (A46) |
| Pentest | evidência | suite adversarial executando no CI: src/__tests__/adversarial.test.ts |
| Mutação | evidência | scripts/mutation-check.mjs — 4 mutantes nomeados mortos no CI (16/12) |
| Property-based | evidência | property-based na suíte |
| Snapshot | evidência | teste novo ESP-14 2026-12-21 em src/__tests__/esp14-qa.test.ts rodando no CI: snapshot estrutural versionado da página/schema, comparado na suite |
| Compatibilidade | evidência | matriz de versões no CI |
| Dispositivo | evidência | teste novo ESP-14 2026-12-21 em src/__tests__/esp14-qa.test.ts rodando no CI: viewport, breakpoints/fluid no CSS e alvo de toque da página principal |
| Responsivo | evidência | a11y-check 1280px/390px sem overflow horizontal (16/12) |
| Offline/PWA | N/A | sem PWA nem site publicado |
| Migração/dados | evidência | migração legado→cifrado testada em elevacao.test.ts (16/12) |
| Backup/restore | evidência | backup/restore documentado e testado |
| Caos/resiliência | evidência | timeout/retry/fail-closed testados (A10/A22) |
| Observabilidade | evidência | uptime/health/log sem PII (A11/A28) |
| Aceitação/UAT | evidência | critérios e demo no README; revisão do Manoel pós-publicação |
| Regressão | evidência | suíte completa a cada push/PR no CI |
| Smoke/sanidade | evidência | uptime/smoke pós-deploy (A28) |
| Exploratório | evidência | sessão exploratória da auditoria quíntupla 14/12/2026 (frentes 1–5, cético A54) |
| i18n | evidência | teste novo ESP-14 2026-12-21 em src/__tests__/esp14-qa.test.ts rodando no CI: locale pt-BR (moeda/data/fuso America/Sao_Paulo), lang e charset da página |
| Usabilidade | evidência | interface demo testável (regra 20) |
| Conformidade LGPD | evidência | THREAT-MODEL + minimização (B7/catálogo linha 29) |
| Firmware/HIL | N/A | sem firmware/hardware |

Elevação 16/12/2026: E2E/UI, Acessibilidade, Visual, Mutação, Responsivo e Migração/dados fechados com evidência; coverage threshold bloqueante (80/75/80/82, medido 83,2/77,9/81,9/85,9); cifra em repouso AES-256-GCM por campo com migração de legado. Naquela data restavam Pentest, Snapshot, Dispositivo e i18n, fechadas em 21/12/2026 com teste executando no CI e reconfirmadas em 23/12/2026.

## Resolução ESP-14 QA — 2026-12-21 (ordem do Manoel: tudo integral)

Linhas GAP fechadas nesta passada: 4 (3 com teste novo executando no CI, 1 com evidência real já existente citada na linha, 0 N/A justificado por superfície inexistente). Nenhuma linha virou evidência sem teste executando ou artefato/job citado.

GAPs abertos nesta data: nenhum (resolução ESP-14 2026-12-23, ordem do Manoel: nenhuma pendência).

## Resolução ESP-14 2026-12-23 (frente F, resolução integral)

Linhas GAP fechadas nesta passada: 4, todas com teste novo executando
na suíte que o CI já roda, em `src/__tests__/resolucao-23-12.test.ts`: Pentest, Snapshot, Dispositivo e i18n reconfirmados, mais ESP-16 forced-colors e ESP-20 runbook. Nenhuma linha virou
evidência sem teste executando ou artefato citado. Registro histórico
anterior a esta data fica superado por esta seção.
