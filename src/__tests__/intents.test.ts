import { describe, expect, it } from 'vitest';
import { detectIntent, isValidCpf, normalize, parseDob } from '../intents.js';

describe('normalize', () => {
  it('minúsculas, sem acento, sem pontuação', () => {
    expect(normalize('Quero Meus DADOS!')).toBe('quero meus dados');
    expect(normalize('CORREÇÃO do endereço')).toBe('correcao do endereco');
    expect(normalize('  apaga   tudo  ')).toBe('apaga tudo');
  });
});

describe('detectIntent', () => {
  it.each([
    ['quero meus dados', 'acesso'],
    ['Quero Meus Dados!', 'acesso'],
    ['quais dados vocês têm sobre mim?', 'acesso'],
    ['me manda uma cópia dos meus dados', 'acesso'],
    ['quero baixar meus dados', 'acesso'],
    ['portabilidade dos meus dados', 'acesso'],
    ['apaga tudo', 'eliminacao'],
    ['apague meus dados', 'eliminacao'],
    ['excluir minha conta', 'eliminacao'],
    ['quero ser esquecido', 'eliminacao'],
    ['direito ao esquecimento', 'eliminacao'],
    ['corrigir meu endereço', 'correcao'],
    ['meu nome está errado', 'correcao'],
    ['atualizar meu cadastro', 'correcao'],
    ['retificar meus dados', 'correcao'],
    ['revogar meu consentimento', 'oposicao'],
    ['não quero receber mais nada', 'oposicao'],
    ['oi', 'saudacao'],
    ['bom dia', 'saudacao'],
    ['ajuda', 'ajuda'],
    ['como funciona?', 'ajuda'],
    ['cancelar', 'cancelar'],
  ])('"%s" → %s', (text, expected) => {
    expect(detectIntent(text)).toBe(expected);
  });

  it('texto fora do escopo → fallback (desconhecido), nunca um chute', () => {
    expect(detectIntent('qual o preço do plano?')).toBe('desconhecido');
    expect(detectIntent('vocês vendem curso?')).toBe('desconhecido');
    expect(detectIntent('')).toBe('desconhecido');
    expect(detectIntent('ok')).toBe('desconhecido');
  });
});

describe('isValidCpf', () => {
  it('aceita CPF válido com e sem formatação', () => {
    expect(isValidCpf('52998224725')).toBe(true);
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('11144477735')).toBe(true);
  });

  it('rejeita CPF com dígito verificador errado, repetido ou curto', () => {
    expect(isValidCpf('52998224726')).toBe(false);
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCpf('123456789')).toBe(false);
    expect(isValidCpf('abcdefghijk')).toBe(false);
  });
});

describe('parseDob', () => {
  it('aceita DD/MM/AAAA e devolve ISO', () => {
    expect(parseDob('15/03/1990')).toEqual({ iso: '1990-03-15', display: '15/03/1990' });
    expect(parseDob('1-2-2000')).toEqual({ iso: '2000-02-01', display: '01/02/2000' });
  });

  it('rejeita data impossível, futura e formato errado', () => {
    expect(parseDob('31/02/1990')).toBeNull();
    expect(parseDob('15/13/1990')).toBeNull();
    expect(parseDob('15/03/2990')).toBeNull();
    expect(parseDob('março de 1990')).toBeNull();
    expect(parseDob('15/03/90')).toBeNull();
  });
});
