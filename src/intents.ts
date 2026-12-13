/**
 * Intents do bot por palavra-chave em pt-BR.
 *
 * Sem LLM na v1, de propósito: o fluxo é determinístico, barato e auditável.
 * A detecção normaliza o texto (minúsculas, sem acento, sem pontuação) e
 * casa contra uma lista generosa de sinônimos. Quando nada casa, o bot NÃO
 * chuta um tipo — devolve o fallback educado e pergunta qual é o pedido.
 */
import type { TicketType } from './db.js';

export type Intent =
  | TicketType
  | 'saudacao'
  | 'cancelar'
  | 'ajuda'
  | 'desconhecido';

/** Minúsculas, sem acento, sem pontuação, espaços colapsados. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const KEYWORDS: Array<{ intent: Intent; phrases: string[] }> = [
  {
    intent: 'oposicao',
    phrases: [
      'nao quero receber',
      'parar de receber',
      'parem de me mandar',
      'revogar',
      'revogacao',
      'revogar meu consentimento',
      'retirar meu consentimento',
      'retirar consentimento',
      'oposicao',
      'me oponho',
      'nao autorizo',
      'nao consinto',
      'cancelar consentimento',
      'cancelar o consentimento',
      'cancelar meu consentimento',
      'pare de me mandar',
      'parem de me enviar',
      'nao me mande mais',
      'nao quero mais receber',
      'descadastrar',
      'sair da lista',
      'remover da lista',
      'retirar da lista',
    ],
  },
  {
    intent: 'eliminacao',
    phrases: [
      'apague meus dados',
      'apagar meus dados',
      'apaga tudo',
      'apaga meus dados',
      'apagar tudo',
      'excluir meus dados',
      'exclui meus dados',
      'exclusao',
      'eliminar meus dados',
      'elimina meus dados',
      'eliminacao',
      'esquecimento',
      'direito ao esquecimento',
      'remover meus dados',
      'remova meus dados',
      'deletar meus dados',
      'delete meus dados',
      'quero ser esquecido',
      'quero ser esquecida',
      'nao quero mais meus dados',
      'apagar minha conta',
      'excluir minha conta',
      'apagar meu cadastro',
      'esqueca meus dados',
      'cancelar minha conta',
      'cancelar meu cadastro',
      'encerrar minha conta',
    ],
  },
  {
    intent: 'correcao',
    phrases: [
      'corrigir meus dados',
      'corrija meus dados',
      'corrigir meu cadastro',
      'corrigir meu nome',
      'corrigir meu endereco',
      'corrigir meu telefone',
      'corrigir meu email',
      'corrigir minha data',
      'corrigir',
      'correcao',
      'retificacao',
      'retificar',
      'meu dado esta errado',
      'meus dados estao errados',
      'dado errado',
      'atualizar meus dados',
      'atualizar meu cadastro',
      'mudar meu nome',
      'mudar meu endereco',
      'meu nome esta errado',
    ],
  },
  {
    intent: 'acesso',
    phrases: [
      'quero meus dados',
      'ver meus dados',
      'quais dados voces tem',
      'quais dados voce tem',
      'quais dados voces tem sobre mim',
      'quais dados voces guardam',
      'meus dados',
      'acesso aos meus dados',
      'acessar meus dados',
      'copia dos meus dados',
      'quero uma copia',
      'baixar meus dados',
      'exportar meus dados',
      'portabilidade',
      'confirmacao',
      'existe tratamento',
      'voces tem meus dados',
      'saber meus dados',
      'consultar meus dados',
      'solicitar meus dados',
      'pedido de acesso',
      'lgpd',
      'lei geral de protecao de dados',
      'direito de acesso',
    ],
  },
  {
    intent: 'ajuda',
    phrases: [
      'ajuda',
      'socorro',
      'como funciona',
      'o que voce faz',
      'o que vc faz',
      'menu',
      'opcoes',
      'nao entendi',
      'nao entende',
    ],
  },
  {
    intent: 'saudacao',
    phrases: [
      'oi',
      'ola',
      'bom dia',
      'boa tarde',
      'boa noite',
      'hey',
      'hello',
      'tudo bem',
    ],
  },
  {
    intent: 'cancelar',
    phrases: [
      'cancelar',
      'cancela',
      'desistir',
      'desisto',
      'parar',
      'para tudo',
      'nao quero mais',
      'esquecer',
    ],
  },
];

/**
 * Negação de um pedido ("não quero apagar meus dados", "nunca exclua",
 * "não quero cancelar"): NUNCA inverte para o pedido negado. A oposição
 * ("não quero receber", "não autorizo") é detectada ANTES desta regra,
 * porque nela a negação É o pedido.
 */
const NEGATED_REQUEST =
  /\b(nao|nunca|jamais)\s+(quero|preciso|desejo|pretendo|vou|pode|podem)?\s*(apagar|apague|apaga|excluir|exclua|eliminar|elimine|remover|remova|deletar|delete|corrigir|corrija|acessar|acesse|ver|baixar|consultar|cancelar|cancela|revogar|revoque|encerrar)\b/;

/**
 * Detecta a intenção de uma mensagem. Ordem importa:
 * oposição/eliminação/correção/acesso (frases específicas) ANTES de
 * cancelar genérico — "cancelar consentimento" é oposição e "parar de
 * receber" é oposição, não cancelamento do fluxo. Pedido negado vira
 * 'desconhecido' (o bot pergunta o tipo, nunca chuta o inverso).
 */
export function detectIntent(rawText: string): Intent {
  const text = normalize(rawText);
  if (!text) return 'desconhecido';
  const padded = ` ${text} `;
  const matches = (intent: Intent): boolean => {
    const entry = KEYWORDS.find((k) => k.intent === intent);
    return (
      entry?.phrases.some((phrase) => padded.includes(` ${phrase} `) || text === phrase) ??
      false
    );
  };
  if (matches('oposicao')) return 'oposicao';
  if (NEGATED_REQUEST.test(text)) return 'desconhecido';
  for (const { intent } of KEYWORDS) {
    if (intent === 'oposicao') continue;
    if (matches(intent)) return intent;
  }
  // "meus dados" sozinho, sem verbo claro, é acesso — o pedido mais comum.
  if (padded.includes(' meus dados ')) return 'acesso';
  return 'desconhecido';
}

/** Valida CPF (11 dígitos + dígitos verificadores). Puro, sem rede. */
export function isValidCpf(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;
  const calc = (base: string, factor: number): number => {
    let sum = 0;
    for (const ch of base) sum += Number(ch) * factor--;
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return (
    calc(digits.slice(0, 9), 10) === Number(digits[9]) &&
    calc(digits.slice(0, 10), 11) === Number(digits[10])
  );
}

export interface ParsedDob {
  iso: string;
  display: string;
}

/**
 * Aceita DD/MM/AAAA, DD-MM-AAAA e AAAAMMDD. Rejeita data futura, data
 * impossível (31/02) e idade fora de 0–120 anos.
 */
export function parseDob(raw: string, now = new Date()): ParsedDob | null {
  const text = raw.trim();
  let day: number, month: number, year: number;
  const br = text.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  const compact = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (br) {
    day = Number(br[1]);
    month = Number(br[2]);
    year = Number(br[3]);
  } else if (compact) {
    year = Number(compact[1]);
    month = Number(compact[2]);
    day = Number(compact[3]);
  } else {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const ageMs = now.getTime() - date.getTime();
  if (ageMs < 0) return null; // data futura
  if (ageMs > 120 * 365.25 * 24 * 60 * 60 * 1000) return null; // idade impossível
  const iso = date.toISOString().slice(0, 10);
  const display = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
  return { iso, display };
}
