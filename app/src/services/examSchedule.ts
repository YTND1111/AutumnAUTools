/**
 * 往年考试安排参考数据层：类型定义、数据加载与课表课程匹配。
 *
 * 数据来自教务处往年的「考场考试安排表」，已按「课程编号 + 课序号 + 考试时间」聚合
 * （同一教学班的多个考场合并为一条）。匹配策略：
 * - 课程编号 + 课序号相同：同课序号匹配（置信度更高，界面标为「同课序号」）；
 * - 仅课程编号相同：同课程其他教学班参考（课序号可能已变化，界面标为「同课程参考」）；
 * - 无记录：返回空 slots，界面提示「暂无往年考试记录」。
 *
 * 考试数据仅是往年参考，不参与排课冲突计算，也不会改写任何排课状态。
 */

import { COURSE_DATA_VERSION, EXAM_SCHEDULE_PATH } from "../config";
import type { PlanCourse } from "./planGenerator";

export interface ExamOffering {
  courseCode: string;
  sequence: string;
  courseName: string;
  teacher: string;
  campus: string;
  examDate: string;
  examWeek: number;
  examWeekday: number;
  examPeriods: number[];
  examTimeRange: string;
  examText: string;
}

export interface ExamScheduleMeta {
  referenceTerm: string;
  sourceFiles: string[];
  rawRowCount: number;
  offeringCount: number;
  note: string;
}

export interface ExamScheduleData {
  meta: ExamScheduleMeta;
  offerings: ExamOffering[];
}

/** 一门往年教学班对应的一个考试时间（按考试时间聚合后的结果） */
export interface ExamSlot {
  key: string;
  examDate: string;
  examWeek: number;
  examWeekday: number;
  examPeriods: number[];
  examTimeRange: string;
  examText: string;
  /** 是否与当前所选教学班的课序号一致 */
  exact: boolean;
  /** 排序键：考试日期 + 开考时间 */
  sortKey: string;
}

/** 当前课表中一门已选课程匹配到的往年考试安排 */
export interface CourseExamMatch {
  poolKey: string;
  title: string;
  courseCode: string;
  sequence: string;
  teacher: string;
  slots: ExamSlot[];
  /** 无考试记录时为 null */
  earliestSortKey: string | null;
}

const EMPTY_META: ExamScheduleMeta = {
  referenceTerm: "",
  sourceFiles: [],
  rawRowCount: 0,
  offeringCount: 0,
  note: "往年考试安排仅供参考，不代表本学期的最终考试时间；请以学校和开课学院的正式通知为准。",
};

let cache: Promise<ExamScheduleData> | null = null;

/** 按需加载考试安排参考数据（模块级 Promise 缓存，失败后清空以便重试） */
export function loadExamSchedule(): Promise<ExamScheduleData> {
  if (!cache) {
    cache = fetch(`${EXAM_SCHEDULE_PATH}?v=${COURSE_DATA_VERSION}`)
      .then((res) => {
        if (!res.ok) throw new Error(`考试安排参考数据加载失败: ${res.status}`);
        return res.json();
      })
      .then((raw: unknown) => {
        const data = raw as Partial<ExamScheduleData> | null;
        if (!data || !Array.isArray(data.offerings)) {
          throw new Error("考试安排参考数据格式不正确");
        }
        return {
          meta: { ...EMPTY_META, ...(data.meta ?? {}) },
          offerings: data.offerings as ExamOffering[],
        };
      })
      .catch((err: unknown) => {
        cache = null;
        throw err;
      });
  }
  return cache;
}

function normalizeCode(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

function compareSlots(a: ExamSlot, b: ExamSlot): number {
  const byDate = a.examDate.localeCompare(b.examDate);
  if (byDate !== 0) return byDate;
  const startA = a.examTimeRange.split("-")[0] ?? "";
  const startB = b.examTimeRange.split("-")[0] ?? "";
  const byStart = startA.localeCompare(startB);
  if (byStart !== 0) return byStart;
  return a.examWeek - b.examWeek || a.examWeekday - b.examWeekday;
}

/**
 * 把当前课表课程与往年考试安排按课程编号匹配。
 * 同一课程编号下所有往年教学班的考试时间都会收集：与当前课序号一致的标 exact，
 * 其余作为「同课程参考」展示；这样即使课序号跨年调整，也不会漏掉可能的考试时间。
 */
export function findCourseExamMatches(
  courses: PlanCourse[],
  offerings: ExamOffering[]
): CourseExamMatch[] {
  const offeringsByCode = new Map<string, ExamOffering[]>();
  offerings.forEach((offering) => {
    const code = normalizeCode(offering.courseCode);
    if (!code) return;
    const list = offeringsByCode.get(code);
    if (list) list.push(offering);
    else offeringsByCode.set(code, [offering]);
  });

  return courses.map((course) => {
    const code = normalizeCode(course.courseCode);
    const sequence = String(course.option.课序号 ?? "").trim();
    const related = offeringsByCode.get(code) ?? [];

    const slotMap = new Map<string, ExamSlot>();
    related.forEach((offering) => {
      const periods = Array.isArray(offering.examPeriods) ? offering.examPeriods : [];
      const key = [
        offering.examDate,
        offering.examWeek,
        offering.examWeekday,
        periods.join(","),
        offering.examTimeRange,
      ].join("|");
      const isExact = sequence !== "" && String(offering.sequence ?? "").trim() === sequence;
      const existing = slotMap.get(key);
      if (existing) {
        if (isExact) existing.exact = true;
        return;
      }
      slotMap.set(key, {
        key,
        examDate: offering.examDate,
        examWeek: offering.examWeek,
        examWeekday: offering.examWeekday,
        examPeriods: [...periods].sort((a, b) => a - b),
        examTimeRange: offering.examTimeRange,
        examText: offering.examText,
        exact: isExact,
        sortKey: `${offering.examDate}|${offering.examTimeRange.split("-")[0] ?? ""}`,
      });
    });

    const slots = Array.from(slotMap.values()).sort(compareSlots);
    return {
      poolKey: course.poolKey,
      title: course.title,
      courseCode: course.courseCode,
      sequence,
      teacher: course.option.teacher,
      slots,
      earliestSortKey: slots[0]?.sortKey ?? null,
    };
  });
}

/** 有记录的课程按最早考试时间排序，无记录的课程排在最后（按课程名排序） */
export function sortCourseExamMatches(matches: CourseExamMatch[]): CourseExamMatch[] {
  return [...matches].sort((a, b) => {
    if (a.earliestSortKey !== b.earliestSortKey) {
      if (a.earliestSortKey === null) return 1;
      if (b.earliestSortKey === null) return -1;
      return a.earliestSortKey.localeCompare(b.earliestSortKey);
    }
    return (
      a.title.localeCompare(b.title, "zh-CN") ||
      a.sequence.localeCompare(b.sequence, "zh-CN")
    );
  });
}
