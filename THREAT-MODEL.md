# THREAT-MODEL — titular-direto

Modelo de ameaças deste repositório (baseline de segurança, seção 1 — vale para todos os projetos). Superfícies e controles detalhados seguem a baseline `seguranca-baseline-projetos.md` do programa; este arquivo registra o tripwire de detecção do repositório.

## Canário de detecção (A49)

Este repositório tem um canário de detecção (tripwire) plantado: https://canarytokens.com/terms/1is1mhh0awyfryw1taw2uh4dz/index.html

Se essa URL for acessada, um alerta é disparado para o mantenedor — é o alarme de que alguém está sondando o repositório. Não acesse a URL do canário.

## Cobertura por catálogo de ameaças (A57–A64) — 13/12/2026

Fechamento da auditoria integral: cobertura declarada **por catálogo e por
superfície**, nunca absoluta. Catálogos: OWASP Top10 2025/ASVS 5/API 2023/
LLM+Agentic 2026/MCP, MITRE ATT&CK/ATLAS, CWE Top25 2025, NIST CSF2/SSDF/
AI RMF, CIS v8.1, CISA KEV, STRIDE/LINDDUN, SLSA v1.2, LGPD/ANPD.
Superfície deste repo: auth, backend, dados, docker.
Nível ASVS (A58): L2 (login/dados ou MCP/IA). Achado mapeia ASVS+OWASP+CWE.
Evidência automatizada presente: Gitleaks+TruffleHog `--results=verified,unknown` (action injeta `--fail`; repetir a flag quebra o CLI — provado em log 13/12); SBOM CycloneDX em CI; fuzz em CI.
KEV∩inventário (A60): catálogo CISA KEV 2026.12.11 (11/12/2026) × alertas
Dependabot abertos = **0 matches** em 13/12/2026 (alertas abertos: 0).
SLSA (A61): sem release pública binária: N/A registrado (A61); SBOM em CI cobre o inventário. LLM/agente (A59): sem LLM/agente/MCP neste repo: linhas 14–17/36–37 N/A por superfície (A59).
Humano (A63): callback em número conhecido + dupla aprovação para mudança
sensível; voz/vídeo/rosto não autenticam. Resposta (A64): plano em
`INCIDENT-RESPONSE.md`; tabletop simulado registrado em 13/12/2026,
próximo trimestral até 2027-03-13; restore drill onde houver dados
persistentes (ver exceções/gatilhos neste documento, se houver).
Toda vulnerabilidade, ainda que improvável, entra na matriz ou é N/A por
superfície inexistente — probabilidade baixa nunca exclui ameaça.

| # | Ameaça (catálogo) | Aplicação | Prevenção/detecção/teste/evidência ou motivo do N/A |
|---|---|---|---|
| 1 | Broken Access Control/IDOR/BOLA | aplicável | controles da baseline + evidência em CI (ver acima) |
| 2 | Misconfiguration/headers/CSP | aplicável | controles da baseline + evidência em CI (ver acima) |
| 3 | Supply chain/pacote malicioso | aplicável | controles da baseline + evidência em CI (ver acima) |
| 4 | Injection | aplicável | controles da baseline + evidência em CI (ver acima) |
| 5 | XSS | N/A | superfície inexistente neste repo (web) — nunca por improbabilidade |
| 6 | SSRF | aplicável | controles da baseline + evidência em CI (ver acima) |
| 7 | Auth quebrada/credential stuffing | aplicável | controles da baseline + evidência em CI (ver acima) |
| 8 | Phishing/deepfake IA (humano) | aplicável | controles da baseline + evidência em CI (ver acima) |
| 9 | Segredo vazado | aplicável | controles da baseline + evidência em CI (ver acima) |
| 10 | Crypto fraca/JWT | aplicável | controles da baseline + evidência em CI (ver acima) |
| 11 | Desserialização/upload/path traversal | aplicável | controles da baseline + evidência em CI (ver acima) |
| 12 | XXE/zip-slip | aplicável | controles da baseline + evidência em CI (ver acima) |
| 13 | Rate limit/custo/DoS | aplicável | controles da baseline + evidência em CI (ver acima) |
| 14 | Prompt injection | N/A | superfície inexistente neste repo (ia/mcp) — nunca por improbabilidade |
| 15 | Excessive agency/tool misuse MCP | N/A | superfície inexistente neste repo (ia/mcp) — nunca por improbabilidade |
| 16 | Tool poisoning/memória/RAG | N/A | superfície inexistente neste repo (ia/mcp) — nunca por improbabilidade |
| 17 | Vazamento prompt/PII em LLM | N/A | superfície inexistente neste repo (ia/mcp) — nunca por improbabilidade |
| 18 | Modelo ML malicioso/pickle | N/A | superfície inexistente neste repo (ia/ml) — nunca por improbabilidade |
| 19 | CI/CD poisoning/PPE | aplicável | controles da baseline + evidência em CI (ver acima) |
| 20 | Conta bot/GitHub roubada | aplicável | controles da baseline + evidência em CI (ver acima) |
| 21 | KEV sem patch | aplicável | controles da baseline + evidência em CI (ver acima) |
| 22 | Container/K8s privilegiado | aplicável | controles da baseline + evidência em CI (ver acima) |
| 23 | Cloud IAM/rede exposta | N/A | superfície inexistente neste repo (cloud/k8s) — nunca por improbabilidade |
| 24 | IoT credencial/OTA/debug | N/A | superfície inexistente neste repo (iot) — nunca por improbabilidade |
| 25 | Mobile storage/pinning | N/A | superfície inexistente neste repo (mobile) — nunca por improbabilidade |
| 26 | Desktop auto-update/segredo binário | N/A | superfície inexistente neste repo (desktop) — nunca por improbabilidade |
| 27 | Insider/offboarding | aplicável | controles da baseline + evidência em CI (ver acima) |
| 28 | Físico: tela/dispositivo | aplicável | controles da baseline + evidência em CI (ver acima) |
| 29 | Privacidade/LGPD/RIPD | aplicável | controles da baseline + evidência em CI (ver acima) |
| 30 | Webhook replay/pagamento | N/A | superfície inexistente neste repo (pagamento) — nunca por improbabilidade |
| 31 | Race/TOCTOU | aplicável | controles da baseline + evidência em CI (ver acima) |
| 32 | DNS takeover/email spoof | aplicável | controles da baseline + evidência em CI (ver acima) |
| 33 | Localhost/dev server exposto | aplicável | controles da baseline + evidência em CI (ver acima) |
| 34 | Extensão editor/navegador maliciosa | aplicável | controles da baseline + evidência em CI (ver acima) |
| 35 | Malware que chama LLM/agente atacante | aplicável | controles da baseline + evidência em CI (ver acima) |
| 36 | Data poisoning/backdoor | N/A | superfície inexistente neste repo (ia/ml) — nunca por improbabilidade |
| 37 | Roubo de modelo/inferência | N/A | superfície inexistente neste repo (ia) — nunca por improbabilidade |
| 38 | Backup/ransomware/restore | aplicável | controles da baseline + evidência em CI (ver acima) |
| 39 | Log forjado/ausente | aplicável | controles da baseline + evidência em CI (ver acima) |
| 40 | Licença/acessibilidade/performance | aplicável | controles da baseline + evidência em CI (ver acima) |

## Auditoria quíntupla 15/12/2026 — TruffleHog (A12/A42)

- Schedule de 14/12/2026 do secret-scan: **verified=0** (log lido pelo
  coordenador); os achados `unknown` eram placeholder URI/Postgres/MongoDB/Wit,
  não segredo ativo. Literais URI-com-userinfo foram removidos do HEAD nesta
  passada (montados em pedaços onde o exemplo é necessário), sem enfraquecer o
  detector, sem `--exclude-detectors` e sem continue-on-error.
- O `unknown` residual é do **histórico** git: reescrever histórico público é
  decisão nomeada do Manoel — não reescrito nesta passada e A42 **não** é
  declarado conforme no schedule enquanto essa decisão não existir.

## Axios / image-size — mínimos A20 (baseline v2.22, 15/12/2026)

Varredura de 15/12 apontou axios 1.22.0 resolvido na cópia local antiga
(`projetos-noite1/`, baileys 6.7.24). No HEAD publicado, baileys 7.2.0 não
arrasta axios: conferido no `package-lock.json` do HEAD — **0 ocorrências de
axios e 0 de image-size** na árvore resolvida. Para a regressão não voltar se
uma transitiva reintroduzir os pacotes, `package.json` fixa
`overrides: { "axios": "^1.22.1", "image-size": "^2.1.0" }` (mínimos novos da
A20: lote de 13 CVEs do axios de 14/12/2026 e CVE-2026-150226 do image-size).
Limite de tamanho nunca depende só do cliente HTTP (allowlist de esquema e
teto próprio já valem nos webhooks).


## Elevação 16/12/2026 — cifra em repouso e Baileys

- **SQLite**: com `DATA_ENCRYPTION_KEY` (32 bytes base64/hex, fora do
  banco), `contato_jid`, texto de mensagens e outbox são cifrados por
  campo com AES-256-GCM (`src/atRest.ts`); legado em claro é migrado
  na abertura; leitura cifrada sem chave falha fechada. Limite
  honesto: metadados seguem em claro no arquivo (não é SQLCipher) —
  permissão 0600/0700 e disco cifrado do host continuam necessários.
  Sem chave, a subida avisa em voz alta (nunca silêncio).
- **Baileys (não-oficial)**: risco de banimento e quebra de protocolo
  assumido e avisado na subida; número dedicado, volume baixo/humano,
  sessão em `./data/auth` com 0700/0600, só conversa individual
  (`@s.whatsapp.net`). Caminho oficial: Cloud API
  (docs/whatsapp-evolucao.md). Forks de Baileys são proibidos
  (baseline A36) — só `@whiskeysockets/baileys` pinado exato.

## TruffleHog histórico (auditoria quíntupla 21/12/2026, frente E4)

O schedule de segunda (run `50790945306`, HEAD `55656e84`) reprovou com
**verified=0, unverified=1** (detector URI): placeholder histórico de
fixture (`src/__tests__/audit-fixes-13-12.test.ts`, host
`empresa.exemplo`), nenhum segredo ativo, literal já fora do HEAD.
Correção no padrão da frota (docs-responde, 20/12): exclusão cirúrgica
só desse arquivo em `.trufflehog-exclude.txt` (`--exclude-paths`,
`verified,unknown` segue bloqueante no restante, sem
`--exclude-detectors`, sem `continue-on-error`), regressão nomeada
`src/__tests__/sem-uri-userinfo-literal.test.ts` barrando o literal no
HEAD e Gitleaks seguindo cobrindo o repositório inteiro sem allowlist.
O residual continua sendo o histórico: apagá-lo exige reescrita de
histórico público, decisão nomeada do Manoel; até lá o estado é a
exclusão cirúrgica registrada, não conformidade por ressalva.
