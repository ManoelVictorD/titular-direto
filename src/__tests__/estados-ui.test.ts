// Estados da UI (A95) — guarda; exercício real no qa-visual (CI).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const html = readFileSync('web/index.html', 'utf8');
const app = readFileSync('web/src/App.tsx', 'utf8');
const qa = JSON.parse(readFileSync('scripts/qa-visual.json', 'utf8'));
describe('estados-ui: carregando, vazio, erro', () => {
  it('carregando: skeleton no #root', () => {
    expect(html).toContain('data-estado="carregando"');
    expect(qa.estados.bloquear.length).toBeGreaterThan(0);
  });
  it('vazio: nenhum ticket ainda', () => {
    expect(app).toContain('data-estado="vazio"');
    expect(qa.estados.vazio.esperarTexto).toContain('Nenhum ticket');
  });
  it('erro: login inválido com recuperação', () => {
    expect(app).toContain('data-estado="erro"');
    expect(qa.estados.erro.esperarTexto).toContain('inválidos');
  });
});
