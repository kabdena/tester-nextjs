'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import mammoth from 'mammoth';
import Link from 'next/link';
import { getEndOfTheWord } from '@/utils/utils';
import { reachGoal } from '@/utils/metrika';
import { loadUploadedFiles, saveUploadedFiles } from '@/utils/questionsStore';
import { parseSourceHtml } from '@/utils/convertTest';
import { getFileId, getLegacyFileId, withQuestionIds } from '@/utils/ids';
import {
  getFileStudyStats,
  loadAttempts,
  loadQuestionStats,
  prepareTest,
  type Attempt,
  type QuestionStats,
  type StudyQuestion,
  type UploadedFile,
} from '@/utils/studyStore';
import Button from '@/components/Button';
import { useRouter } from 'next/navigation';

type Question = StudyQuestion & { images: string[] };

// Файл в списке «Загруженные файлы» вместе со своими вопросами — так удаление
// файла убирает именно его вопросы, а список переживает перезагрузку.
type TestFile = UploadedFile;

// Файлы, сохранённые до появления ID, получают fileId и id вопросов.
const migrateFiles = (files: TestFile[]): Promise<TestFile[]> =>
  Promise.all(
    files.map(async (file) => {
      if (file.fileId && file.questions.every((q) => q.id)) return file;
      const questions = await withQuestionIds(file.questions);
      const fileId =
        file.fileId ??
        (await getLegacyFileId(
          file.name,
          questions.map((q) => q.id!),
        ));
      return {
        ...file,
        fileId,
        questions: questions.map((q) => ({ ...q, fileId })),
      };
    }),
  );

// Просим браузер не стирать данные сайта при нехватке места.
// На iOS это ничего не гарантирует, но вреда нет.
const requestPersistentStorage = () => {
  navigator.storage?.persist?.().catch(() => undefined);
};

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

type UploadTestProps = {
  // Вызывается после восстановления файлов из IndexedDB и при каждом
  // изменении «есть ли файлы» — главная по нему сжимает шапку.
  onHasFilesChange?: (hasFiles: boolean) => void;
};

// Цель «файлы восстановлены» — раз за сессию вкладки, а не на каждый
// заход на главную. Без sessionStorage (приватный режим) — как раньше.
const RESTORED_GOAL_KEY = 'metrika:uploaded_files_restored';

const reportFilesRestoredOnce = () => {
  try {
    if (sessionStorage.getItem(RESTORED_GOAL_KEY)) return;
    sessionStorage.setItem(RESTORED_GOAL_KEY, '1');
  } catch {
    // sessionStorage недоступен — отправляем цель без защиты от повторов
  }
  reachGoal('uploaded_files_restored');
};

const UploadTest: React.FC<UploadTestProps> = ({ onHasFilesChange }) => {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [suggestConverter, setSuggestConverter] = useState(false);
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [testFiles, setTestFiles] = useState<TestFile[]>([]);
  const [isRestored, setIsRestored] = useState(false);
  // null — пользователь не менял поле: показываем min(100, всего вопросов),
  // а не «100», когда в файле их шесть.
  const [questionsCountInput, setQuestionsCountInput] = useState<
    string | null
  >(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [questionStats, setQuestionStats] = useState<QuestionStats>({});

  // Подтягиваем файлы, загруженные в прошлый раз, и локальную статистику.
  useEffect(() => {
    loadUploadedFiles<TestFile>()
      .then(migrateFiles)
      .then((files) => {
        if (files.length > 0) {
          setTestFiles(files);
          reportFilesRestoredOnce();
        }
      })
      .catch((err) => console.error(err))
      .finally(() => setIsRestored(true));

    Promise.all([loadAttempts(), loadQuestionStats()])
      .then(([loadedAttempts, loadedStats]) => {
        setAttempts(loadedAttempts);
        setQuestionStats(loadedStats);
      })
      .catch((err) => console.error(err));
  }, []);

  useEffect(() => {
    if (!isRestored) return;
    saveUploadedFiles(testFiles).catch((err) => console.error(err));
  }, [isRestored, testFiles]);

  const handleFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    setIsLoading(true);
    setError(null);
    setNotice(null);
    setSuggestConverter(false);

    if (file && file.type === DOCX_MIME) {
      try {
        const arrayBuffer = await file.arrayBuffer();
        const fileId = await getFileId(arrayBuffer);

        if (
          testFiles.some(
            (testFile) =>
              testFile.name === file.name || testFile.fileId === fileId,
          )
        ) {
          setError('Этот тест вы уже загружали');
          reachGoal('upload_duplicate');
          return;
        }

        const content = await readDocxFile(arrayBuffer);
        let parsedQuestions = parseQuestions(content);
        let autoConverted = false;

        // Нет тегов <question>/<variant> — пробуем «нумерованный» формат
        // (вопросы 1., 2., …, правильный ответ жирным или с «+»), как в конвертере.
        if (parsedQuestions.length === 0) {
          const { questions: converted, warnings } = parseSourceHtml(content);
          if (converted.length > 0) {
            parsedQuestions = converted.map((q) => ({
              ...q,
              type: 'question',
            }));
            autoConverted = true;
            reachGoal('upload_auto_converted');
            setNotice(
              `Файл не в формате тестера — распознали ${converted.length} ${getEndOfTheWord(
                converted.length,
                ['вопрос', 'вопроса', 'вопросов'],
              )} автоматически.` +
                (warnings.questionsWithoutCorrect > 0
                  ? ` Без отметки правильного ответа: ${warnings.questionsWithoutCorrect}.`
                  : ''),
            );
          }
        }

        if (parsedQuestions.length === 0) {
          setError(
            'В файле не найдено ни одного вопроса в формате тестера (теги <question> и <variant> в начале строки).',
          );
          setSuggestConverter(true);
          reachGoal('upload_empty');
          return;
        }

        const questionsWithIds = await withQuestionIds(parsedQuestions, {
          fileId,
        });

        setTestFiles((prevState) => [
          ...prevState,
          {
            name: file.name,
            fileId,
            questions: questionsWithIds,
            autoConverted,
            addedAt: Date.now(),
          },
        ]);
        requestPersistentStorage();
      } catch (err) {
        console.error(err);
        setError(
          'Не удалось разобрать .docx файл. Пожалуйста, проверьте формат файла.',
        );
        reachGoal('upload_parse_error');
      } finally {
        setIsLoading(false);
        if (inputRef.current) {
          inputRef.current.value = '';
        }
      }
    } else {
      setIsLoading(false);
      setError('Пожалуйста, загрузите действительный файл .docx.');
      reachGoal('upload_invalid_format');
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  };

  const startTest = async () => {
    if (testFiles.length === 0) {
      setError('Сначала загрузите тест');
      reachGoal('start_without_test');
      return;
    }

    if (!Number.isInteger(+questionsCountPerTest)) {
      setError('Введите число в поле "Количество вопросов в тесте"');
      return;
    }

    if (+questionsCountPerTest <= 1) {
      setError('"Количество вопросов в тесте" должно быть больше 1');
      return;
    }

    const allQuestions = testFiles.flatMap((testFile) => testFile.questions);

    try {
      await prepareTest(allQuestions, { count: +questionsCountPerTest });
    } catch (err) {
      console.error(err);
      setError(
        'Не удалось сохранить тест. Попробуйте уменьшить количество картинок.',
      );
      return;
    }
    reachGoal('test_start');
    router.push('/quiz');
  };

  // «Работа над ошибками»: вопросы загруженных файлов, на которые
  // в последний раз ответили неверно.
  const mistakeQuestions = useMemo(
    () =>
      testFiles
        .flatMap((testFile) => testFile.questions)
        .filter((q) => q.id && questionStats[q.id]?.lastCorrect === false),
    [testFiles, questionStats],
  );

  const startMistakesTest = async () => {
    if (mistakeQuestions.length === 0) return;
    try {
      await prepareTest(mistakeQuestions, { mode: 'mistakes' });
    } catch (err) {
      console.error(err);
      setError('Не удалось сохранить тест.');
      return;
    }
    reachGoal('mistakes_mode_start');
    router.push('/quiz');
  };

  const readDocxFile = async (arrayBuffer: ArrayBuffer): Promise<string> => {
    const result = await mammoth.convertToHtml({ arrayBuffer });
    return result.value;
  };

  const parseQuestions = (html: string): Question[] => {
    const questions: Question[] = [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const elements = doc.body.children;
    let currentQuestion: Question | null = null;

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      const text = el.textContent?.trim() || '';
      const images = Array.from(el.querySelectorAll('img'))
        .map((img) => img.getAttribute('src') || '')
        .filter(Boolean);

      if (text.startsWith('<question3>')) {
        if (currentQuestion) questions.push(currentQuestion);
        currentQuestion = {
          question: text.replace('<question3>', ''),
          type: 'question3',
          variants: [],
          images,
        };
      } else if (text.startsWith('<question2>')) {
        if (currentQuestion) questions.push(currentQuestion);
        currentQuestion = {
          question: text.replace('<question2>', ''),
          type: 'question2',
          variants: [],
          images,
        };
      } else if (text.startsWith('<question>')) {
        if (currentQuestion) questions.push(currentQuestion);
        currentQuestion = {
          question: text.replace('<question>', ''),
          type: 'question',
          variants: [],
          images,
        };
      } else if (text.startsWith('<variant>') && currentQuestion) {
        currentQuestion.variants.push({
          text: text.replace('<variant>', '').replace(/\+$/, '').trim(),
          correct: currentQuestion.variants.length === 0,
        });
      } else if (currentQuestion && images.length > 0) {
        currentQuestion.images.push(...images);
      }
    }

    if (currentQuestion) questions.push(currentQuestion);

    return questions;
  };

  const allTestFilesQuestionCount = useMemo(() => {
    return testFiles.reduce((acc, curr) => {
      return acc + curr.questions.length;
    }, 0);
  }, [testFiles]);

  const hasFiles = testFiles.length > 0;
  const questionsCountPerTest =
    questionsCountInput ?? String(Math.min(100, allTestFilesQuestionCount));

  useEffect(() => {
    if (isRestored) onHasFilesChange?.(hasFiles);
  }, [isRestored, hasFiles, onHasFilesChange]);

  const handleDeleteTestFile = (index: number) => {
    setNotice(null);
    setTestFiles((prevState) => [
      ...prevState.filter((_, fileIndex) => fileIndex !== index),
    ]);
  };

  return (
    <>
      {error && (
        <div className="glass-card border-error-border! bg-error-bg! text-error text-sm text-center mb-6 py-3 px-4 animate-scale-in">
          {error}
          {suggestConverter && (
            <div className="mt-2 text-text-secondary">
              Похоже, тест в другом формате (вопросы 1., 2., … и варианты
              списком).{' '}
              <Link
                href="/convert"
                onClick={() => reachGoal('convert_hint_click')}
                className="text-accent hover:text-accent-hover underline underline-offset-2 transition-colors"
              >
                Попробуйте конвертер
              </Link>
              .
            </div>
          )}
        </div>
      )}

      {notice && (
        <div className="glass-card border-success-border! bg-success-bg! text-success text-sm text-center mb-6 py-3 px-4 animate-scale-in">
          {notice}
        </div>
      )}

      <input
        ref={inputRef}
        id="file-upload"
        type="file"
        accept=".docx"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Пока файла нет, главная кнопка — загрузка; «Начать тест» не показываем
          вовсе: раньше почти каждый четвёртый визит жал «Начать» без файла. */}
      {!hasFiles && (
        <div className="flex justify-center">
          <Button
            className="w-full sm:w-auto"
            disabled={isLoading || !isRestored}
            onClick={() => inputRef.current?.click()}
          >
            {isLoading ? 'Загружаем…' : 'Загрузить тест'}
          </Button>
        </div>
      )}

      {/* С файлами — два блока: (а) что загружено, (б) настройка и старт. */}
      {hasFiles && (
        <div className="flex flex-col gap-3 animate-fade-up">
          <div className="flex items-baseline justify-between gap-3 text-start">
            <h2 className="text-sm text-text-secondary font-medium">
              Загруженные файлы
            </h2>
            {testFiles.length > 1 && (
              <span className="text-xs text-text-muted">
                {testFiles.length}{' '}
                {getEndOfTheWord(testFiles.length, ['файл', 'файла', 'файлов'])}
                , {allTestFilesQuestionCount}{' '}
                {getEndOfTheWord(allTestFilesQuestionCount, [
                  'вопрос',
                  'вопроса',
                  'вопросов',
                ])}
              </span>
            )}
          </div>

          <div className="flex flex-col gap-3 w-full">
            {testFiles.map((testFile, index) => {
              const study = getFileStudyStats(
                testFile,
                attempts,
                questionStats,
              );
              const total = testFile.questions.length || 1;
              return (
                <div
                  key={index}
                  className="glass-card-raised group p-4 flex gap-4 items-center w-full hover:border-border-accent transition-colors duration-300"
                >
                  {/* File icon */}
                  <div className="shrink-0 size-9 rounded-lg bg-accent-subtle flex items-center justify-center">
                    <svg
                      className="size-4 text-accent"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                      <line x1="16" y1="13" x2="8" y2="13" />
                      <line x1="16" y1="17" x2="8" y2="17" />
                    </svg>
                  </div>

                  <div className="flex-grow min-w-0 text-start">
                    <div
                      className="text-sm text-text-primary truncate"
                      title={testFile.name}
                    >
                      {testFile.name}
                    </div>
                    <div className="text-text-muted text-xs truncate">
                      {testFile.questions.length}{' '}
                      {getEndOfTheWord(testFile.questions.length, [
                        'вопрос',
                        'вопроса',
                        'вопросов',
                      ])}
                      {testFile.autoConverted && ' · распознан автоматически'}
                    </div>
                    {study.unseen < testFile.questions.length && (
                      <div className="mt-2">
                        {/* Готовность по банку: знаю / ошибался / остальное */}
                        <div
                          className="flex h-1 w-full rounded-full overflow-hidden bg-surface-overlay"
                          title={`Знаю: ${study.known}, ошибки: ${study.mistakes}, не видел: ${study.unseen}`}
                        >
                          <div
                            className="bg-success"
                            style={{ width: `${(study.known / total) * 100}%` }}
                          />
                          <div
                            className="bg-error"
                            style={{
                              width: `${(study.mistakes / total) * 100}%`,
                            }}
                          />
                        </div>
                        {/* Короткая строка вместо «знаю · ошибки · не видел»:
                            цвета полосы поясняет легенда. */}
                        <div className="text-xs text-text-muted mt-1.5 leading-snug flex flex-wrap gap-x-3 gap-y-0.5">
                          {study.attempts > 0 && (
                            <span>
                              {study.attempts}{' '}
                              {getEndOfTheWord(study.attempts, [
                                'попытка',
                                'попытки',
                                'попыток',
                              ])}{' '}
                              · лучший {study.bestPercent}%
                            </span>
                          )}
                          {study.known > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <span className="size-1.5 rounded-full bg-success" />
                              выучено {study.known}
                            </span>
                          )}
                          {study.mistakes > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <span className="size-1.5 rounded-full bg-error" />
                              {study.mistakes}{' '}
                              {getEndOfTheWord(study.mistakes, [
                                'ошибка',
                                'ошибки',
                                'ошибок',
                              ])}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Прячем до наведения только там, где есть hover:
                      на телефоне и тач-планшете иконка видна всегда */}
                  <button
                    type="button"
                    onClick={() => handleDeleteTestFile(index)}
                    title={'Удалить тест'}
                    aria-label={`Удалить ${testFile.name}`}
                    className="shrink-0 p-3.5 -m-3.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 transition-opacity duration-200 cursor-pointer"
                  >
                    <svg
                      className="size-4 text-error hover:text-error/80 transition-colors"
                      focusable="false"
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                    >
                      <path
                        d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6zM8 9h8v10H8zm7.5-5-1-1h-5l-1 1H5v2h14V4z"
                        fill="currentColor"
                      ></path>
                    </svg>
                  </button>
                </div>
              );
            })}
          </div>

          <Button
            className="w-full sm:w-auto sm:self-center"
            variant="outlined"
            disabled={isLoading}
            onClick={() => inputRef.current?.click()}
          >
            {isLoading ? 'Загружаем…' : 'Загрузить ещё'}
          </Button>
        </div>
      )}

      {hasFiles && (
        <div className="flex flex-col items-center gap-3 mt-8 animate-fade-up">
          <div className="flex flex-col items-center gap-1.5">
            <div className="flex gap-2 items-center justify-center">
              <label
                htmlFor="questions-count"
                className="text-sm text-text-secondary"
              >
                Сколько вопросов задать
              </label>
              <input
                id="questions-count"
                className="bg-surface-raised border border-border-default rounded-lg w-16 h-11 text-base text-center text-text-primary focus:border-accent transition-colors duration-200"
                inputMode="numeric"
                min={10}
                max={999}
                value={questionsCountPerTest}
                onChange={(e) => {
                  setError('');
                  setQuestionsCountInput(e.target.value);
                }}
              />
            </div>
            <span className="text-xs text-text-muted">
              Выберем случайно из {allTestFilesQuestionCount} загруженных
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-center w-full">
            <Button
              className="w-full sm:w-auto"
              variant="primary"
              disabled={isLoading}
              onClick={startTest}
            >
              Начать тест
            </Button>
            {mistakeQuestions.length > 0 && (
              <Button
                className="w-full sm:w-auto"
                variant="outlined"
                onClick={startMistakesTest}
              >
                Работа над ошибками ({mistakeQuestions.length})
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default UploadTest;
