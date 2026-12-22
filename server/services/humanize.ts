/**
 * Humaniza a resposta da IA dividindo-a em mensagens curtas no WhatsApp.
 *
 * Regras:
 *  - ponto final (e ?/!) encerra uma frase quando vem seguido de espaço + início
 *    de frase (letra maiúscula/aspas); NÃO quebra em decimal (`286.20`, `1.000`),
 *    listas numeradas (`1.`, `2.`), abreviações (`Av.`, `Sra.`, `etc.`) nem URLs;
 *  - um emoji também encerra o balão: o texto que vem depois dele vai em outra
 *    mensagem (o emoji fica no fim do balão anterior);
 *  - no máximo 6 balões por resposta para não floodar; o restante fica no último.
 */

const MAX_HUMAN_PARTS = 6;

const ABBREVIATIONS = new Set([
  'av',
  'sr',
  'sra',
  'srta',
  'dr',
  'dra',
  'prof',
  'profa',
  'cap',
  'ten',
  'cel',
  'ex',
  'obs',
  'etc',
  'tel',
  'pág',
  'pag',
  'art',
  'vs',
  'fig',
  'ref',
  'inc',
  'al',
  'cf',
  'op',
  'cit',
  'ed',
  'vol',
  'aprox',
]);

const EMOJI_PATTERN = String.raw`(?:\p{Regional_Indicator}{2}|(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}])(?:[\uFE0F\uFE0E]|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D[\p{Extended_Pictographic}](?:[\uFE0F\uFE0E]|[\u{1F3FB}-\u{1F3FF}])?)*|[0-9]\uFE0F?\u20E3)`;
const EMOJI_SEQUENCE = new RegExp(EMOJI_PATTERN, 'gu');
const EMOJI_AT = new RegExp(`^(?:${EMOJI_PATTERN})`, 'u');

const SENTENCE_START = /^[\p{Lu}"“'‘]/u;
const PUNCTUATION_AFTER_EMOJI = /^[.,;:!?)\]}»”’]/;
const WORD_BEFORE_DOT = /([A-Za-zÀ-ÿ]+)$/;
const NUMERIC_LIST_MARKER = /(?:^|[\s:;])\d{1,3}$/;
const DIGIT = /\d/;

function nextNonWhitespace(text: string, start: number): number {
  for (let i = start; i < text.length; i += 1) {
    if (!/\s/.test(text[i])) return i;
  }
  return -1;
}

function isEmojiAt(text: string, index: number): boolean {
  return EMOJI_AT.test(text.slice(index));
}

function isSentenceBoundary(text: string, index: number): boolean {
  const char = text[index];
  if (char !== '.' && char !== '!' && char !== '?') return false;

  if (char === '.') {
    // reticências (o ponto final só vale no último ponto)
    if (text[index + 1] === '.') return false;

    // decimal / milhar / IP / CNPJ: 286.20, 1.000, 192.168.0.1
    if (DIGIT.test(text[index - 1] ?? '') && DIGIT.test(text[index + 1] ?? '')) {
      return false;
    }

    const before = text.slice(0, index);
    const word = (WORD_BEFORE_DOT.exec(before)?.[1] ?? '').toLowerCase();
    if (word && ABBREVIATIONS.has(word)) return false;

    // inicial de nome: "J. Silva"
    if (/^[a-zà-ÿ]$/.test(word) && /[A-ZÀ-Ý]/.test(word)) return false;

    // lista numerada: "1. ...", "2. ..."
    if (NUMERIC_LIST_MARKER.test(before)) return false;
  }

  const next = nextNonWhitespace(text, index + 1);
  if (next < 0) return false;
  if (isEmojiAt(text, next)) return false;
  return SENTENCE_START.test(text[next]);
}

function collectEmojiBoundaries(text: string, boundaries: Set<number>): void {
  for (const match of text.matchAll(EMOJI_SEQUENCE)) {
    const end = (match.index ?? 0) + match[0].length;
    const next = nextNonWhitespace(text, end);
    if (next < 0) continue;

    const nextChar = text[next];
    if (PUNCTUATION_AFTER_EMOJI.test(nextChar)) continue;
    if (isEmojiAt(text, next)) continue;

    boundaries.add(end);
  }
}

export function splitHumanMessages(text: string, maxParts = MAX_HUMAN_PARTS): string[] {
  const clean = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const boundaries = new Set<number>();

  for (let i = 0; i < clean.length; i += 1) {
    if (isSentenceBoundary(clean, i)) boundaries.add(i + 1);
  }
  collectEmojiBoundaries(clean, boundaries);

  const sorted = [...boundaries].filter((index) => index > 0 && index < clean.length).sort((a, b) => a - b);
  if (sorted.length === 0) return [clean];

  const parts: string[] = [];
  let start = 0;
  for (const boundary of sorted) {
    const part = clean.slice(start, boundary).trim();
    if (part) parts.push(part);
    start = boundary;
  }
  const tail = clean.slice(start).trim();
  if (tail) parts.push(tail);

  if (parts.length === 0) return [clean];
  if (parts.length > maxParts) {
    const head = parts.slice(0, maxParts - 1);
    const rest = parts.slice(maxParts - 1).join(' ');
    return [...head, rest];
  }
  return parts;
}
