/**
 * Máquina de estados da conversa com o titular.
 *
 * Estados: idle → awaiting_type → awaiting_cpf → awaiting_dob
 *            → awaiting_correction (só para correção) → done.
 *
 * REGRA DE PRIVACIDADE: os 2 dados de confirmação (CPF e data de
 * nascimento) vivem SÓ no objeto da sessão, em memória. A sessão é
 * destruída assim que o ticket é criado — nada disso é persistido.
 * O texto bruto das mensagens de CPF/data de nascimento nunca chega a
 * ser gravado (ver bot.ts).
 */
import { detectIntent, isValidCpf, parseDob } from './intents.js';
import type { TicketType } from './db.js';

export type FlowState =
  | 'idle'
  | 'awaiting_type'
  | 'awaiting_cpf'
  | 'awaiting_dob'
  | 'awaiting_correction'
  | 'done';

export interface FlowSession {
  contactJid: string;
  state: FlowState;
  intent: TicketType | null;
  /** Dado 1 de confirmação — SÓ em memória, apagado ao criar o ticket. */
  dado1Cpf: string | null;
  /** Dado 2 de confirmação — SÓ em memória, apagado ao criar o ticket. */
  dado2DobIso: string | null;
  correctionDetail: string | null;
  invalidAttempts: number;
  startedAt: string;
}

export interface FlowResult {
  replies: string[];
  /** Preenchido quando o fluxo termina e o ticket deve ser criado. */
  completed: {
    intent: TicketType;
    dado1Cpf: string;
    dado2DobIso: string;
    correctionDetail: string | null;
  } | null;
  cancelled: boolean;
}

export const MAX_INVALID_ATTEMPTS = 3;

const TYPE_LABEL: Record<TicketType, string> = {
  acesso: 'acesso aos seus dados',
  correcao: 'correção dos seus dados',
  eliminacao: 'eliminação (apagar) dos seus dados',
  oposicao: 'oposição ao tratamento dos seus dados',
};

export function newSession(contactJid: string): FlowSession {
  return {
    contactJid,
    state: 'idle',
    intent: null,
    dado1Cpf: null,
    dado2DobIso: null,
    correctionDetail: null,
    invalidAttempts: 0,
    startedAt: new Date().toISOString(),
  };
}

const ASK_CPF =
  'Para confirmar que é você, me informe o seu CPF (só os números, ou com pontos e traço).';
const ASK_DOB =
  'Agora me informe a sua data de nascimento (DD/MM/AAAA).';
const ASK_TYPE =
  'Você quer acessar, corrigir ou apagar seus dados, ou se opor ao tratamento (por exemplo, parar de receber mensagens)? Responda com a opção — por exemplo, "quero meus dados".';
const GREETING =
  'Olá! 👋 Aqui é o canal de pedidos do titular (LGPD). Por aqui você pode pedir acesso, correção, eliminação ou oposição ao tratamento dos seus dados pessoais. É gratuito e a resposta vem em até 15 dias.\n\n' +
  ASK_TYPE;
const FALLBACK =
  'Não consegui entender o seu pedido. ' + ASK_TYPE;

function askCorrection(): string {
  return 'O que precisa ser corrigido? Descreva em uma mensagem — por exemplo, "meu endereço mudou para Rua X, 123".';
}

function complete(session: FlowSession): FlowResult {
  session.state = 'done';
  return {
    replies: [],
    completed: {
      intent: session.intent as TicketType,
      dado1Cpf: session.dado1Cpf as string,
      dado2DobIso: session.dado2DobIso as string,
      correctionDetail: session.correctionDetail,
    },
    cancelled: false,
  };
}

function cancel(session: FlowSession): FlowResult {
  session.state = 'done';
  session.dado1Cpf = null;
  session.dado2DobIso = null;
  return {
    replies: [
      'Tudo bem, pedido cancelado. Nenhum dado seu foi guardado. Quando quiser, é só mandar "quero meus dados" que eu ajudo. 👍',
    ],
    completed: null,
    cancelled: true,
  };
}

function tooManyInvalid(session: FlowSession): FlowResult {
  session.state = 'done';
  session.dado1Cpf = null;
  session.dado2DobIso = null;
  return {
    replies: [
      'Não consegui validar os dados informados após algumas tentativas. Por segurança, vou encerrar aqui — nenhum dado seu foi guardado. Tente novamente mais tarde, ou fale com a empresa por outro canal.',
    ],
    completed: null,
    cancelled: true,
  };
}

/** Um passo da conversa. Puro: não toca em banco, rede ou disco. */
export function stepFlow(session: FlowSession, rawText: string): FlowResult {
  const text = rawText.trim();
  const intent = detectIntent(text);

  if (intent === 'cancelar' && session.state !== 'idle') {
    return cancel(session);
  }

  switch (session.state) {
    case 'idle': {
      if (intent === 'cancelar') {
        return {
          replies: ['Não há nenhum pedido em andamento para cancelar. Se quiser fazer um pedido, é só mandar "quero meus dados".'],
          completed: null,
          cancelled: false,
        };
      }
      if (intent === 'acesso' || intent === 'correcao' || intent === 'eliminacao' || intent === 'oposicao') {
        session.intent = intent;
        session.state = 'awaiting_cpf';
        return {
          replies: [
            `Certo — pedido de ${TYPE_LABEL[intent]}. ✅ Se não for isso, responda "cancelar" e me diga o pedido certo.\n\n${ASK_CPF}`,
          ],
          completed: null,
          cancelled: false,
        };
      }
      if (intent === 'saudacao' || intent === 'ajuda') {
        session.state = 'awaiting_type';
        return { replies: [GREETING], completed: null, cancelled: false };
      }
      session.state = 'awaiting_type';
      return { replies: [FALLBACK], completed: null, cancelled: false };
    }

    case 'awaiting_type': {
      if (intent === 'acesso' || intent === 'correcao' || intent === 'eliminacao' || intent === 'oposicao') {
        session.intent = intent;
        session.state = 'awaiting_cpf';
        return {
          replies: [
            `Certo — pedido de ${TYPE_LABEL[intent]}. ✅ Se não for isso, responda "cancelar" e me diga o pedido certo.\n\n${ASK_CPF}`,
          ],
          completed: null,
          cancelled: false,
        };
      }
      return { replies: [FALLBACK], completed: null, cancelled: false };
    }

    case 'awaiting_cpf': {
      if (!isValidCpf(text)) {
        session.invalidAttempts += 1;
        if (session.invalidAttempts >= MAX_INVALID_ATTEMPTS) return tooManyInvalid(session);
        return {
          replies: [
            'Esse CPF não parece válido. Confira os 11 dígitos e tente novamente (ou responda "cancelar" para desistir).',
          ],
          completed: null,
          cancelled: false,
        };
      }
      session.invalidAttempts = 0;
      session.dado1Cpf = text.replace(/\D/g, '');
      session.state = 'awaiting_dob';
      return { replies: [ASK_DOB], completed: null, cancelled: false };
    }

    case 'awaiting_dob': {
      const dob = parseDob(text);
      if (!dob) {
        session.invalidAttempts += 1;
        if (session.invalidAttempts >= MAX_INVALID_ATTEMPTS) return tooManyInvalid(session);
        return {
          replies: [
            'Não consegui entender essa data. Use o formato DD/MM/AAAA — por exemplo, 15/03/1990 (ou responda "cancelar" para desistir).',
          ],
          completed: null,
          cancelled: false,
        };
      }
      session.invalidAttempts = 0;
      session.dado2DobIso = dob.iso;
      if (session.intent === 'correcao') {
        session.state = 'awaiting_correction';
        return { replies: [askCorrection()], completed: null, cancelled: false };
      }
      return complete(session);
    }

    case 'awaiting_correction': {
      if (text.length < 3) {
        return {
          replies: ['Descreva um pouco mais o que precisa ser corrigido, por favor.'],
          completed: null,
          cancelled: false,
        };
      }
      session.correctionDetail = text;
      return complete(session);
    }

    case 'done':
    default:
      return { replies: [], completed: null, cancelled: false };
  }
}
