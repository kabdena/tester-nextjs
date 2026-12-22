// Почему в загруженном файле не нашлось вопросов — для цели upload_empty.
// Наружу уходят только значения из перечислений и диапазоны: никакого текста,
// имени, размера или хеша файла.

export type EmptyUploadReason =
  | 'no_text' // пустой документ
  | 'images_only' // только картинки (скан)
  | 'tag_like' // похоже на теги, но написаны не так
  | 'table' // бо́льшая часть текста — в таблице
  | 'nested_list' // многоуровневый список: варианты внутри пункта-вопроса
  | 'inline_variants' // вопрос и варианты в одном абзаце
  | 'digit_variants' // варианты набраны цифрами: 1) 2) 3)
  | 'plain_variants' // вопросы с номерами есть, вариантов под ними не видно
  | 'other_labels' // вопросы с номерами есть, метки вариантов непривычные: «A – »
  | 'no_question_start' // варианты видны, а вопросы без номера и «?»
  | 'other'
  | 'unknown'; // не смогли определить

type CountRange = '0' | '1-9' | '10-49' | '50+';

export type EmptyUploadParams = {
  reason: EmptyUploadReason;
  paragraphs?: CountRange;
  numbered?: CountRange;
  list_items?: CountRange;
  has_table?: boolean;
  mark?: 'bold' | 'plus' | 'both' | 'none';
};

const toRange = (count: number): CountRange => {
  if (count === 0) return '0';
  if (count < 10) return '1-9';
  return count < 50 ? '10-49' : '50+';
};

const TAG_LIKE_RE =
  /[<[({«‹]\s*\/?\s*(?:questions?|variants?|вопрос|вариант|сұрақ|нұсқа)\s*\d*\s*[>\])}»›]/i;
const NUMBER_RE = /^(\d+)\s*[.)](?!\d)/;
// Номер, который понимает парсер: после точки или скобки есть пробел.
const PARSED_NUMBER_RE = /^\d+\s*[.)]\s/;
const LETTER_RE =
  /^[+*]?\s*[A-Za-zА-ЯЁа-яёӘәҒғҚқҢңӨөҰұҮүҺһІі](?:\s*\)|\s*\.\s|\s+[–—-]\s)/;
// «… A) … B) …» в одной строке: метка первого варианта, за ней — второго.
const INLINE_VARIANTS_RE = /(?:^|\s)[AaАа]\s*[.)].+\s[BbБбВвӘә]\s*[.)]/;

const detect = (html: string): EmptyUploadParams => {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  // Перенос строки внутри абзаца (Shift+Enter) — тоже разделитель.
  body.querySelectorAll('br').forEach((br) => br.replaceWith(' '));

  const textOf = (el: Element) => (el.textContent || '').trim();
  const blocks = Array.from(body.querySelectorAll('p, li, h1, h2, h3, h4'))
    .map(textOf)
    .filter(Boolean);
  const text = textOf(body);
  const numbers = blocks.flatMap((block) => {
    const match = NUMBER_RE.exec(block);
    return match ? [Number(match[1])] : [];
  });
  const listItems = body.querySelectorAll('li').length;
  // Одна «буква» — случайность («А. Иванов»), две и больше — варианты.
  const hasLetters = blocks.filter((block) => LETTER_RE.test(block)).length > 1;
  const tables = Array.from(body.children).filter(
    (el) => el.tagName.toLowerCase() === 'table',
  );
  const tableText = tables.reduce((sum, el) => sum + textOf(el).length, 0);
  const hasBold = !!body.querySelector('strong, b');
  const hasPlus = blocks.some((block) => /^\+|\+$/.test(block));

  const getReason = (): EmptyUploadReason => {
    if (!text) return body.querySelector('img') ? 'images_only' : 'no_text';
    if (TAG_LIKE_RE.test(text)) return 'tag_like';
    if (tableText * 2 > text.length) return 'table';
    if (body.querySelector('li ol, li ul')) return 'nested_list';
    if (blocks.some((block) => INLINE_VARIANTS_RE.test(block)))
      return 'inline_variants';
    // Счёт раз за разом начинается с единицы — это варианты, а не вопросы.
    if (numbers.filter((n) => n === 1).length >= 3) return 'digit_variants';
    if (numbers.length > 0 && listItems === 0 && !hasLetters)
      return 'plain_variants';
    if (hasLetters && blocks.some((block) => PARSED_NUMBER_RE.test(block)))
      return 'other_labels';
    if (listItems > 0 || hasLetters) return 'no_question_start';
    return 'other';
  };

  return {
    reason: getReason(),
    paragraphs: toRange(blocks.length),
    numbered: toRange(numbers.length),
    list_items: toRange(listItems),
    has_table: tables.length > 0,
    mark: hasBold ? (hasPlus ? 'both' : 'bold') : hasPlus ? 'plus' : 'none',
  };
};

// Диагностика не должна мешать загрузке: любая ошибка — просто 'unknown'.
export const getEmptyUploadParams = (html: string): EmptyUploadParams => {
  try {
    return detect(html);
  } catch {
    return { reason: 'unknown' };
  }
};
