// fuzz-intents.ts — A46 (fast-check): os parsers de mensagem do
// WhatsApp (src/intents.ts) recebem texto digitado por terceiros —
// entrada não confiável. Propriedades (do contrato em intents.ts):
// - normalize, detectIntent, isValidCpf e parseDob NUNCA lançam
//   exceção, qualquer que seja o texto;
// - detectIntent devolve sempre uma intenção conhecida;
// - normalize devolve minúsculas, sem acento, sem pontuação, com
//   espaços colapsados e sem bordas;
// - parseDob devolve null ou { iso, display } com iso YYYY-MM-DD válido
//   e display DD/MM/AAAA coerente com o iso;
// - isValidCpf devolve sempre booleano.
// Roda SÓ no job `fuzz` (fuzz/vitest.fuzz.config.ts): o `npm test`
// padrão não pega este arquivo (sem sufixo .test).
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  detectIntent,
  isValidCpf,
  normalize,
  parseDob,
  type Intent,
} from '../src/intents.js';

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 1000);

const INTENTS: Intent[] = [
  'acesso',
  'correcao',
  'eliminacao',
  'oposicao',
  'saudacao',
  'cancelar',
  'ajuda',
  'desconhecido',
];

const PALAVRAS_PT = [
  'quero', 'meus', 'dados', 'apaga', 'tudo', 'corrigir', 'nome',
  'endereco', 'cancelar', 'ajuda', 'oi', 'ola', 'bom', 'dia', 'lgpd',
  'portabilidade', 'esquecido', 'revogar', 'consentimento', 'copia',
  'baixar', 'excluir', 'conta', 'nao', 'receber', 'menu', 'socorro',
];

const mensagemArb = fc
  .array(fc.constantFrom(...PALAVRAS_PT), { minLength: 0, maxLength: 10 })
  .map((palavras) => palavras.join(' '));

function checkResult(texto: string): void {
  // Invariante central: os parsers nunca lançam — texto estranho vira
  // 'desconhecido' / null / false, nunca exceção.
  const normalizado = normalize(texto);
  expect(typeof normalizado).toBe('string');
  expect(normalizado).toBe(normalizado.toLowerCase());
  expect(normalizado).toBe(normalizado.trim());
  expect(normalizado).not.toMatch(/[À-ÿ]/);
  expect(normalizado).not.toMatch(/[^a-z0-9 ]/);
  expect(normalizado).not.toMatch(/  /);

  const intent = detectIntent(texto);
  expect(INTENTS).toContain(intent);

  const cpf = isValidCpf(texto);
  expect(typeof cpf).toBe('boolean');

  const dob = parseDob(texto);
  if (dob !== null) {
    expect(dob.iso).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const [ano, mes, dia] = dob.iso.split('-').map(Number);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    expect(data.getUTCFullYear()).toBe(ano);
    expect(data.getUTCMonth()).toBe(mes - 1);
    expect(data.getUTCDate()).toBe(dia);
    expect(dob.display).toBe(
      `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${ano}`,
    );
  }
}

describe('fuzz: intents', () => {
  it('nunca lança e respeita o contrato, para texto arbitrário', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 2000 }), (texto) => {
        checkResult(texto);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('nunca lança e respeita o contrato, para mensagem quase-válida', () => {
    fc.assert(
      fc.property(mensagemArb, (texto) => {
        checkResult(texto);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('detecta acesso e valida CPF e data (sanidade)', () => {
    expect(detectIntent('quero meus dados')).toBe('acesso');
    expect(detectIntent('')).toBe('desconhecido');
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(parseDob('15/03/1990')?.iso).toBe('1990-03-15');
    expect(parseDob('31/02/2020')).toBeNull();
    expect(parseDob('texto')).toBeNull();
  });
});
