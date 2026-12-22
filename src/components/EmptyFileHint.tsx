import FormatHelp from '@/components/FormatHelp';

export const EMPTY_FILE_ERROR = 'Не нашли в файле вопросов.';

// Что исправить в файле, если вопросов не нашлось, — на главной и в конвертере.
const EmptyFileHint = ({ showFormatHelp }: { showFormatHelp?: boolean }) => (
  <div className="mt-2 text-text-secondary">
    <p>Оформите тест так и загрузите ещё раз:</p>
    <pre className="glass-card-raised w-fit mx-auto my-3 py-2.5 px-4 text-start text-xs leading-relaxed whitespace-pre-wrap">
      {`1. Столица Казахстана?
A) Алматы
B) Астана+
C) Шымкент`}
    </pre>
    <p>
      После номера — пробел, каждый вариант — с новой строки. Верный ответ —
      жирным или со знаком «+». Вопросы в таблице не читаются.
    </p>
    {showFormatHelp && <FormatHelp />}
  </div>
);

export default EmptyFileHint;
