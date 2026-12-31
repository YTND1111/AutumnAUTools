import { useEffect, useState } from "react";
import type { ExamScheduleData } from "../services/examSchedule";
import { loadExamSchedule } from "../services/examSchedule";

/**
 * useExamSchedule —— 往年考试安排参考数据加载 Hook。
 * 仅在考试安排面板挂载（生成方案之后）时调用，按需加载；失败不影响排课主流程。
 */
export interface ExamScheduleState {
  data: ExamScheduleData | null;
  loading: boolean;
  error: string | null;
}

export function useExamSchedule(): ExamScheduleState {
  const [state, setState] = useState<ExamScheduleState>({
    data: null,
    loading: true,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    loadExamSchedule()
      .then((data) => {
        if (!cancelled) setState({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          console.error("[考试安排参考] 加载失败", err);
          setState({
            data: null,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
