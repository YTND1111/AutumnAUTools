import { useMemo } from "react";
import { useExamSchedule } from "../hooks/useExamSchedule";
import type { ExamSlot } from "../services/examSchedule";
import { findCourseExamMatches, sortCourseExamMatches } from "../services/examSchedule";
import type { PlanCourse } from "../services/planGenerator";
import { COLUMN_TO_DAY } from "../services/scheduleParse";

/**
 * ExamSchedulePanel —— 课表网格下方的「考试安排参考」面板。
 *
 * 只在生成方案后由页面挂载；根据当前网格显示课程（激活方案 + 班级课表固定占用）
 * 匹配往年考试记录，按最早考试时间排序展示可能的考试时间。数据仅为往年参考，
 * 不参与排课冲突计算，也明确提示以学校本学期正式通知为准。
 */

/** 小节列表 → 「5-6」「5,7-8」这样的紧凑文案 */
function formatPeriods(periods: number[]): string {
  if (!periods.length) return "-";
  const sorted = [...periods].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i += 1) {
    const current = sorted[i];
    if (i < sorted.length && current === prev + 1) {
      prev = current;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = current;
    prev = current;
  }
  return parts.join(",");
}

function slotWhen(slot: ExamSlot): string {
  const weekday = COLUMN_TO_DAY[slot.examWeekday] ?? `周${slot.examWeekday}`;
  return `第${slot.examWeek}周 ${weekday} 第${formatPeriods(slot.examPeriods)}节`;
}

export default function ExamSchedulePanel({ courses }: { courses: PlanCourse[] }) {
  const { data, loading, error } = useExamSchedule();

  const { matched, unmatched } = useMemo(() => {
    if (!data) return { matched: [], unmatched: [] };
    const all = sortCourseExamMatches(findCourseExamMatches(courses, data.offerings));
    return {
      matched: all.filter((item) => item.slots.length > 0),
      unmatched: all.filter((item) => item.slots.length === 0),
    };
  }, [courses, data]);

  return (
    <section className="surface-card beta-card exam-panel" aria-label="考试安排参考">
      <h2 className="beta-card-title">
        考试安排参考
        <span className="beta-card-sub">
          {data && data.meta.referenceTerm
            ? `依据 ${data.meta.referenceTerm} 往年安排 · 仅供参考`
            : "往年考试安排 · 仅供参考"}
        </span>
      </h2>

      {loading && <p className="muted exam-status">正在加载往年考试安排…</p>}
      {error && (
        <p className="exam-status is-error" role="status">
          考试安排参考加载失败：{error}
        </p>
      )}

      {data && (
        <>
          <p className="exam-disclaimer">
            {data.meta.note ||
              "往年考试安排仅供参考，不代表本学期的最终考试时间；请以学校和开课学院的正式通知为准。"}
          </p>

          <div className="exam-summary">
            <span>
              当前课表 <strong>{courses.length}</strong> 门课程
            </span>
            <span className="exam-summary-sep">·</span>
            <span>
              <strong>{matched.length}</strong> 门有往年记录
            </span>
            {unmatched.length > 0 && (
              <>
                <span className="exam-summary-sep">·</span>
                <span>
                  <strong>{unmatched.length}</strong> 门暂无记录
                </span>
              </>
            )}
          </div>

          {matched.length === 0 ? (
            <p className="muted exam-empty">
              当前课表中暂未匹配到往年考试记录。可参考右侧或下方列出的课程范围，考试信息以学校正式通知为准。
            </p>
          ) : (
            <ul className="exam-list">
              {matched.map((item) => (
                <li className="exam-item" key={item.poolKey}>
                  <div className="exam-course-line">
                    <span className="exam-course-title">{item.title}</span>
                    <span className="exam-course-meta">
                      {item.courseCode}
                      {item.sequence ? ` · 课序号 ${item.sequence}` : ""}
                    </span>
                  </div>
                  <div className="exam-slot-list">
                    {item.slots.map((slot) => (
                      <div className="exam-slot" key={slot.key} title={slot.examText}>
                        <span className="exam-slot-date">{slot.examDate}</span>
                        <span className="exam-slot-when">{slotWhen(slot)}</span>
                        <span className="exam-slot-clock">{slot.examTimeRange}</span>
                        <span
                          className={`exam-match-tag${slot.exact ? " is-exact" : ""}`}
                        >
                          {slot.exact ? "同课序号" : "同课程其他课序号"}
                        </span>
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {unmatched.length > 0 && (
            <div className="exam-unmatched">
              <span className="exam-unmatched-label">暂无往年考试记录：</span>
              {unmatched.map((item) => `${item.title}（${item.courseCode}）`).join("、")}
            </div>
          )}
        </>
      )}
    </section>
  );
}
