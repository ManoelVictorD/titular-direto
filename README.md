# titular-direto

> **Canal de pedido do titular (LGPD) no WhatsApp — ticket, SLA de 15 dias, repasse por webhook e trilha de auditoria. Sem base de titulares.**

[![CI](https://github.com/ManoelVictorD/titular-direto/actions/workflows/ci.yml/badge.svg)](https://github.com/ManoelVictorD/titular-direto/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)

Com a ANPD aplicando sanções, toda empresa brasileira precisa de um canal
de pedido do titular — e a maioria não tem nenhum, ou tem um formulário que
ninguém checa. O titular-direto resolve isso em 10 minutos: o titular manda
"quero meus dados" no WhatsApp e o bot roda o fluxo completo.

## Como funciona

```
Titular: "quero meus dados"
Bot:     "Certo — pedido de acesso aos seus dados. Para confirmar que é
          você, me informe o seu CPF."
Titular: 529.982.247-25
Bot:     "Agora me informe a sua data de nascimento (DD/MM/AAAA)."
Titular: 15/03/1990
Bot:     "✅ Pedido registrado! Seu protocolo é TD-A1B2C3D4. Prazo de
          resposta: até 21/12/2026 (15 dias, conforme a LGPD)."
```

O pedido vira um **ticket** com cronômetro de **SLA de 15 dias** (LGPD,
art. 18, § 3º) e é **repassado por webhook assinado (HMAC-SHA256)** aos
sistemas da empresa, que validam a identidade e executam o pedido. Tudo
fica registrado numa **auditoria append-only** — só com metadados, nunca
com dado pessoal. O **painel de administração** mostra os tickets abertos,
o SLA correndo (com alerta quando faltam 3 dias), e permite responder e
encerrar cada pedido.

**Privacidade por desenho (a decisão central do projeto): o bot NÃO guarda
base de titulares.** Os 2 dados de confirmação (CPF e data de nascimento)
vivem só na memória da conversa e são apagados assim que o ticket é
criado. A empresa valida a identidade nos próprios sistemas. Ver
[`docs/lgpd-notas.md`](docs/lgpd-notas.md).

## Setup em 10 minutos

### Pré-requisitos

- Node 20+ e npm
- Docker (opcional, recomendado) — ou rode direto com Node
- Um número de WhatsApp **dedicado** ao canal (nunca o pessoal)

### 1. Configurar

```bash
cp .env.example .env
# Edite o .env: defina ADMIN_PASSWORD (senha forte do painel).
# Opcional, mas recomendado: WEBHOOK_URL + WEBHOOK_SECRET da empresa.
```

### 2. Subir

```bash
docker compose up -d
# ou, sem Docker:
npm ci && npm run build && npm start
```

### 3. Conectar o WhatsApp

Na primeira subida, o terminal mostra um **QR Code** — escaneie com o
WhatsApp do número dedicado (Aparelhos conectados). A sessão fica salva
em `./data/auth` (nunca commitada).

### 4. Abrir o painel

Acesse **http://localhost:3000** e entre com `admin` + a senha do `.env`.
O painel mostra os tickets, o SLA e a auditoria — e permite responder ao
titular no WhatsApp e exportar o registro em CSV.

### Testar sem WhatsApp (modo demo)

```bash
WHATSAPP_PROVIDER=mock npm run dev
```

No modo `mock` nada é enviado de verdade — útil para testar o fluxo e o
painel. Os testes automatizados usam esse provedor.

## O que entra na v1

- [x] Intents em pt-BR por palavra-chave, com normalização e fallback educado
- [x] Fluxo completo: tipo do pedido → 2 dados de confirmação → ticket
- [x] SLA de 15 dias com alerta quando faltam 3 dias (visível no painel)
- [x] Repasse por webhook HMAC-SHA256 (timeout 5 s, retry 3x com backoff)
- [x] Sem webhook: o ticket fica `aguardando_empresa` e o painel avisa
      (falha fechada — nunca finge que repassou)
- [x] Painel manual para empresas sem sistema (responder/encerrar no painel)
- [x] Webhook de retorno: a empresa responde via API e o titular é avisado
- [x] Auditoria append-only só com metadados (verificada por teste automatizado)
- [x] Retenção de 30 dias: textos de mensagem e outbox apagados, contato de ticket encerrado anonimizado
- [x] Webhook de retorno anti-replay (idempotência persistida + envelope timestamp/nonce) e ticket encerrado nunca ressuscita
- [x] Defaults seguros: painel só no loopback, cookie Secure, rotação de senha trocando `ADMIN_PASSWORD` e reiniciando (revoga sessões)
- [x] Fila de envio persistida (outbox) — a resposta nunca se perde
- [x] Painel com senha Argon2, sessão com expiração, CSRF e rate limit
- [x] Provedor de WhatsApp com abstração (Baileys v1 + esqueleto da Cloud API)

## O que fica FORA da v1 (deliberado)

- A exportação/exclusão real dentro dos sistemas da empresa (o repasse por
  webhook cobre isso — a execução é da empresa).
- Modo oficial Cloud API (caminho de evolução documentado em
  [`docs/whatsapp-evolucao.md`](docs/whatsapp-evolucao.md)).
- Reconhecimento de documento/foto.
- Multi-empresa (1 empresa por instalação).

## Tipos de pedido

| Pedido | O que o titular diz | Base legal |
|---|---|---|
| Acesso | "quero meus dados" | LGPD art. 18, I e II |
| Correção | "corrigir meu endereço" | LGPD art. 18, III |
| Eliminação | "apaga tudo" | LGPD art. 18, IV e VI |
| Oposição | "revogar meu consentimento" | LGPD art. 18, IX |

## Stack

| Peça | Escolha |
|---|---|
| Bot + API | Node 20 + TypeScript + Fastify v5 |
| WhatsApp | `@whiskeysockets/baileys` **7.2.0 pinado** |
| Painel | React + Tailwind v4 (servido pelo próprio Fastify) |
| Banco | SQLite via `better-sqlite3` |
| Validação | Zod v4 |
| Testes | Vitest (Baileys mockado — sem conexão real nos testes) |
| Container | Docker Compose |
| CI | GitHub Actions (lint + testes + build + Trivy + Gitleaks) |

## Aviso sobre o WhatsApp

A v1 usa a API **não oficial** (Baileys). Isso funciona hoje, mas o
WhatsApp pode banir o número — por isso as mitigações são obrigatórias:
**número dedicado**, volume baixo, só respostas a pedidos (sem disparo em
massa). O caminho de evolução para a API oficial da Meta está documentado
em [`docs/whatsapp-evolucao.md`](docs/whatsapp-evolucao.md) — a troca é por
variável de ambiente, sem mudar o resto do código.

## Documentação

- [`docs/architecture.md`](docs/architecture.md) — arquitetura (método em
  4 passos) + roadmap V2
- [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md) — modelo de ameaça
- [`docs/lgpd-notas.md`](docs/lgpd-notas.md) — o que o sistema faz (e não
  faz) com os dados; o artigo exato do prazo de 15 dias
- [`docs/whatsapp-evolucao.md`](docs/whatsapp-evolucao.md) — Baileys vs
  Cloud API e como migrar
- [`SECURITY.md`](SECURITY.md) — como reportar vulnerabilidades

## Próximos passos / Roadmap (V2)

A V1 é a versão recomendada; a V2 fica registrada como intenção de
expansão, não como promessa de prazo.

- **Base local criptografada opcional, por empresa** — para empresas sem
  nenhum sistema, com os dados do titular criptografados em repouso.
- **Modo oficial Cloud API** — implementar o provedor e trocar por env.
- **Reconhecimento de documento/foto** para checagem de identidade.
- **Multi-empresa** (tenants).
- **Alertas de SLA** ao admin (e-mail/WhatsApp) quando faltam 3 dias.
- **Relatório mensal** de pedidos (só metadados).

## Desenvolvimento

```bash
npm install   # instala as dependências
npm test      # suíte de testes (Vitest)
npm run lint  # ESLint
npm run build # tsc + build do painel web
npm run dev   # servidor em modo desenvolvimento (tsx watch)
```

- **Canary token (A49):** tripwire de detecção — https://canarytokens.com/terms/1is1mhh0awyfryw1taw2uh4dz/index.html — se alguém acessar essa URL, um alerta vai para o e-mail de monitoramento do mantenedor.

## Licença

MIT — ver [LICENSE](LICENSE).


Matriz de camadas de testes (baseline A65): [docs/MATRIZ-TESTES.md](docs/MATRIZ-TESTES.md).

## Como usar

```bash
npm ci --ignore-scripts
npm start
npm run dev
```

Testes: rode a suíte do repositório antes de qualquer mudança (comando no `package.json`/CI). Contribuição: veja `CONTRIBUTING.md`.
