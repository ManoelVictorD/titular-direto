/**
 * Auditoria especializada 17/12/2026 — regressões do painel web.
 * Achados com evidência (servidor real + screenshots): o enum cru
 * `nao_configurado` aparecia para o administrador e a frase "A lei dá
 * 15 dias" generalizava o prazo do art. 19 (confirmação/acesso) para
 * todos os direitos, contra a nuance já registrada em docs/lgpd-notas.md.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const app = readFileSync(
  path.join(process.cwd(), 'web/src/App.tsx'),
  'utf-8',
);

describe('painel web (auditoria especializada 17/12)', () => {
  it('repasse usa rótulo pt-BR, nunca o enum cru', () => {
    expect(app).toContain('WEBHOOK_LABEL');
    expect(app).toContain("nao_configurado: 'não configurado'");
    expect(app).not.toContain('repasse: {t.webhook_status}');
    expect(app).not.toContain('<dd>{selected.webhook_status}</dd>');
  });

  it('prazo de 15 dias sem generalizar a lei', () => {
    expect(app).not.toContain('A lei dá 15 dias');
    expect(app).toContain('O prazo de resposta aqui é de 15 dias');
  });
});
