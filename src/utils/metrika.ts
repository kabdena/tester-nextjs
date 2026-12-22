const METRIKA_COUNTER_ID = 101586893;

// Параметры цели. Как и параметры визита — только обезличенные значения.
type GoalParams = Record<string, Record<string, string | boolean>>;

declare global {
  interface Window {
    ym?: (
      counterId: number,
      action: string,
      payload: unknown,
      params?: GoalParams,
    ) => void;
  }
}

// params попадают в отчёт «Параметры визитов» под именем цели.
export const reachGoal = (
  goal: string,
  params?: Record<string, string | boolean>,
) => {
  if (typeof window === 'undefined') return;
  if (params) {
    window.ym?.(METRIKA_COUNTER_ID, 'reachGoal', goal, { [goal]: params });
  } else {
    window.ym?.(METRIKA_COUNTER_ID, 'reachGoal', goal);
  }
};

// Параметры визита. Только обезличенные значения: никаких идентификаторов
// пользователя и содержимого тестов.
export const sendVisitParams = (
  params: Record<string, string | boolean>,
  attempt = 0,
) => {
  if (typeof window === 'undefined') return;
  if (window.ym) {
    window.ym(METRIKA_COUNTER_ID, 'params', params);
  } else if (attempt < 20) {
    // Скрипт Метрики подключается после гидратации — подождём его.
    setTimeout(() => sendVisitParams(params, attempt + 1), 500);
  }
};
