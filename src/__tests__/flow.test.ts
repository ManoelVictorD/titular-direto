import { describe, expect, it } from 'vitest';
import { newSession, stepFlow } from '../flow.js';

const CPF = '529.982.247-25';
const DOB = '15/03/1990';

function drive(messages: string[]) {
  const session = newSession('5511999999999@s.whatsapp.net');
  const allReplies: string[] = [];
  let completed: unknown = null;
  for (const m of messages) {
    const r = stepFlow(session, m);
    allReplies.push(...r.replies);
    if (r.completed) completed = r.completed;
  }
  return { session, allReplies, completed };
}

describe('fluxo do pedido', () => {
  it('saudação → tipo → CPF → data de nascimento → ticket (acesso)', () => {
    const { session, allReplies, completed } = drive([
      'oi',
      'quero meus dados',
      CPF,
      DOB,
    ]);
    expect(session.state).toBe('done');
    expect(completed).toMatchObject({
      intent: 'acesso',
      dado1Cpf: '52998224725',
      dado2DobIso: '1990-03-15',
    });
    expect(allReplies.join('\n')).toMatch(/CPF/i);
    expect(allReplies.join('\n')).toMatch(/data de nascimento/i);
  });

  it('pedido direto sem saudação vai direto ao CPF', () => {
    const { session, completed } = drive(['apaga tudo', CPF, DOB]);
    expect(session.state).toBe('done');
    expect(completed).toMatchObject({ intent: 'eliminacao' });
  });

  it('correção pede o detalhe do que corrigir depois dos 2 dados', () => {
    const { allReplies, completed } = drive([
      'corrigir meu endereço',
      CPF,
      DOB,
      'meu endereço mudou para Rua das Flores, 123',
    ]);
    expect(completed).toMatchObject({
      intent: 'correcao',
      correctionDetail: 'meu endereço mudou para Rua das Flores, 123',
    });
    expect(allReplies.join('\n')).toMatch(/corrigido/i);
  });

  it('texto fora do escopo → fallback educado que pergunta o tipo', () => {
    const { session, allReplies, completed } = drive(['qual o preço?']);
    expect(session.state).toBe('awaiting_type');
    expect(completed).toBeNull();
    expect(allReplies[0]).toMatch(/acessar, corrigir ou apagar/i);
  });

  it('fallback aceita o tipo na mensagem seguinte', () => {
    const { session, completed } = drive(['qual o preço?', 'quero meus dados', CPF, DOB]);
    expect(session.state).toBe('done');
    expect(completed).toMatchObject({ intent: 'acesso' });
  });

  it('CPF inválido → pede de novo, sem avançar', () => {
    const session = newSession('5511999999999@s.whatsapp.net');
    stepFlow(session, 'quero meus dados');
    const r = stepFlow(session, '123');
    expect(session.state).toBe('awaiting_cpf');
    expect(r.replies[0]).toMatch(/não parece válido/i);
    expect(r.completed).toBeNull();
  });

  it('data de nascimento inválida → pede de novo, sem avançar', () => {
    const session = newSession('5511999999999@s.whatsapp.net');
    stepFlow(session, 'quero meus dados');
    stepFlow(session, CPF);
    const r = stepFlow(session, '31/02/1990');
    expect(session.state).toBe('awaiting_dob');
    expect(r.replies[0]).toMatch(/DD\/MM\/AAAA/);
  });

  it('3 dados inválidos seguidos → encerra sem guardar nada', () => {
    const { session, allReplies, completed } = drive([
      'quero meus dados',
      '111',
      '222',
      '333',
    ]);
    expect(session.state).toBe('done');
    expect(session.dado1Cpf).toBeNull();
    expect(completed).toBeNull();
    expect(allReplies.join('\n')).toMatch(/encerrar/i);
  });

  it('"cancelar" no meio do fluxo apaga os dados da sessão', () => {
    const session = newSession('5511999999999@s.whatsapp.net');
    stepFlow(session, 'quero meus dados');
    stepFlow(session, CPF);
    const r = stepFlow(session, 'cancelar');
    expect(r.cancelled).toBe(true);
    expect(session.dado1Cpf).toBeNull();
    expect(session.dado2DobIso).toBeNull();
    expect(r.replies[0]).toMatch(/cancelado/i);
  });

  it('"cancelar" sem pedido em andamento não quebra o fluxo', () => {
    const { session, allReplies } = drive(['cancelar']);
    expect(session.state).toBe('idle');
    expect(allReplies[0]).toMatch(/nenhum pedido em andamento/i);
  });

  it('o pedido completo não expõe os dados de confirmação nas respostas', () => {
    const { allReplies } = drive(['quero meus dados', CPF, DOB]);
    const joined = allReplies.join('\n');
    expect(joined).not.toContain('52998224725');
    expect(joined).not.toContain('529.982.247-25');
    expect(joined).not.toContain('15/03/1990');
  });
});
