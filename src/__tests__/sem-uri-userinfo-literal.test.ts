/**
 * Regressão (21/12/2026, auditoria quíntupla frente E4): o scan agendado
 * do TruffleHog (histórico completo, run 50790945306) reprovou com 1
 * achado unverified de URI placeholder com userinfo na fixture
 * histórica audit-fixes-13-12 (verified=0, host empresa.exemplo). O
 * literal já estava fora do HEAD; esta trava barra a reincidência:
 * nenhuma URI com usuário e senha literais em um único literal em
 * src/, docker-compose.yml, .env.example e README.md. Fixture monta a
 * URI em pedaços; senha real vem do ambiente, nunca embutida.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Padrão montado em pedaços para o próprio teste não conter o literal.
const ESQUEMAS = ['https?', 'postgres(?:ql)?', 'mysql', 'mongodb(?:\\+srv)?', 'redis', 'amqp'];
const URI_USERINFO_LITERAL = new RegExp(
  '(?:' + ESQUEMAS.join('|') + '):' + '//' + '[^\\s"\'{}:<>]+:[^\\s"\'{}@<>]+@',
);

function arquivos(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) {
      return nome === 'node_modules' || nome === '__snapshots__' ? [] : arquivos(caminho);
    }
    return /\.(ts|js|mjs|json|yml|yaml|md)$/.test(nome) ? [caminho] : [];
  });
}

describe('sem URI com userinfo literal (regressão TruffleHog 21/12)', () => {
  it('o padrão pega o literal antigo e ignora URI montada em pedaços', () => {
    const antigo = ['https:', '//user:senha@', 'empresa.exemplo/'].join('');
    const emPedacos = '"https://" + "user:senha" + "@empresa.exemplo/"';
    expect(URI_USERINFO_LITERAL.test(antigo)).toBe(true);
    expect(URI_USERINFO_LITERAL.test(emPedacos)).toBe(false);
  });

  it('src, compose, .env.example e README sem o literal no HEAD', () => {
    const alvos = [
      ...arquivos(join(RAIZ, 'src')),
      ...['docker-compose.yml', '.env.example', 'README.md']
        .map((rel) => join(RAIZ, rel))
        .filter((caminho) => existsSync(caminho)),
    ];
    const ofensores = alvos
      .filter((caminho) => URI_USERINFO_LITERAL.test(readFileSync(caminho, 'utf8')))
      .map((caminho) => relative(RAIZ, caminho));
    expect(ofensores).toEqual([]);
  });
});
