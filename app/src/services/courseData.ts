/**
 * 课程数据层：类型定义与纯检索函数。
 *
 * 检索逻辑以 js/CourseArrangement.js 为基础；班级匹配改为按拆分后的班级名精确比对，
 * 修复原实现的子串匹配把普通班与「+智能」双学位合班混在一起的问题。
 * - normalize / splitClasses 与原实现一致；
 * - findCourseCandidates：按「课程编号|课程名称」匹配并去重，标签为 编号-名称；
 * - findClassTimetableCandidates：只按拆分后的单个班级名匹配（合班串不整体成班）。
 * 纯函数设计（数据作为参数传入），便于测试与未来接入后端检索接口。
 */

/** 课程通知单 JSON 记录（字段名为 Excel 表头原文） */
export interface CourseRecord {
  序号: number;
  通知单号: string;
  校区: string;
  开课学院: string;
  教师姓名: string;
  课程编号: string;
  课序号: string;
  课程名称: string;
  课程英文名称?: string;
  上课班级: string;
  班级人数: string;
  限选人数: string;
  学分: string;
  总学时: string;
  课程性质: string;
  课程属性: string;
  上课周次: string;
  上课时间地点: string;
  上课时间: string;
  上课地点: string;
  [key: string]: unknown;
}

export interface CourseCandidate {
  code: string;
  name: string;
  label: string;
}

export interface ClassCandidate {
  className: string;
  label: string;
}

/** 非真实班级的占位标签（如通识课对所有学生开放时的“临班”），不可作为班级课表调用目标 */
export const NON_CLASS_NAME = "临班";

/** 与原脚本一致：trim + 小写 */
export function normalize(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

/** 与原脚本一致：按 ，,、空白 / 拆分班级串 */
export function splitClasses(raw: unknown): string[] {
  return String(raw ?? "")
    .split(/[，,、\s/]+/)
    .map((name) => name.trim())
    .filter(Boolean);
}

/** 与原脚本一致：按 ，,、拆分教师串 */
export function splitTeachers(raw: unknown): string[] {
  return String(raw ?? "")
    .split(/[，,、]/)
    .map((name) => name.trim())
    .filter(Boolean);
}

/** 课程检索：编号|名称 包含匹配，按 编号|名称 去重（对应原 findCourseCandidates） */
export function findCourseCandidates(courses: CourseRecord[], rawQuery: string): CourseCandidate[] {
  const query = normalize(rawQuery);
  const grouped = new Map<string, CourseCandidate>();

  courses.forEach((course) => {
    const code = String(course["课程编号"] ?? "").trim();
    const name = String(course["课程名称"] ?? "").trim();
    if (!code) return;
    if (!normalize(`${code}|${name}`).includes(query)) return;
    const key = `${code}|${name}`;
    if (!grouped.has(key)) {
      grouped.set(key, { code, name, label: `${code}-${name}` });
    }
  });

  return Array.from(grouped.values());
}

/**
 * 班级检索：只按拆分后的单个班级名匹配（不再把原始班级串整体作为候选）。
 *
 * 原始班级串往往是一组合班名单（如「动科+智能251,园艺+智能251」），
 * 若把它整体收进候选，用户选中后会把多个班级的课表当成一个「班」调用，
 * 这正是「智能班」与「动科/园艺+智能」双学位班课表混在一起的来源之一。
 */
export function findClassTimetableCandidates(courses: CourseRecord[], rawQuery: string): ClassCandidate[] {
  const query = normalize(rawQuery);
  const classNames = new Set<string>();

  /** 仅收录真实班级名：过滤“临班”等非班级占位标签 */
  const isRealClassName = (name: string) => name !== NON_CLASS_NAME;

  courses.forEach((course) => {
    const raw = String(course["上课班级"] ?? "").trim();
    if (!raw) return;

    splitClasses(raw).forEach((className) => {
      if (isRealClassName(className) && normalize(className).includes(query)) {
        classNames.add(className);
      }
    });
  });

  return Array.from(classNames)
    // 精确命中查询的班级排在最前：输入「智能251」时先给出「智能251」，
    // 避免第一条就是「动科+智能251」这类双学位合班。
    .sort((a, b) => Number(normalize(b) === query) - Number(normalize(a) === query))
    .map((className) => ({ className, label: className }));
}

/**
 * 教学班唯一键（五元组，与原站 getCourseKey 一致）。
 * 排课表的池内去重、班级组排除项、方案生成都以它为准，这里作为单一实现供各层复用。
 */
export function coursePoolKey(record: CourseRecord): string {
  return [
    String(record["通知单号"] ?? ""),
    String(record["课程编号"] ?? ""),
    String(record["课序号"] ?? ""),
    String(record["课程名称"] ?? ""),
    String(record["上课时间"] ?? ""),
  ].join("|");
}

/**
 * 课程是否属于某个班级：按分隔符拆分后**精确**比对班级名。
 *
 * 这里不能用 `raw.includes(className)`：通知单里存在
 * 「智能241 / 智能251」与「动科+智能241 / 园艺+智能241 / 水电+智能241」
 * 这类前缀包含关系，子串匹配会把普通智能班和双学位（联合培养）智能班
 * 的课表混在一起。原站 courseMatchesClass 的子串分支即此问题的根因。
 */
export function courseMatchesClassText(classText: unknown, className: string): boolean {
  const target = className.trim();
  if (!target) return false;
  const raw = String(classText ?? "").trim();
  if (!raw) return false;
  return splitClasses(raw).includes(target);
}
