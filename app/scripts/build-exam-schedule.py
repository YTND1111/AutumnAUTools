#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build-exam-schedule.py —— 把往年考试安排表（.xls/.xlsx）整理为前端使用的 JSON。

输入目录中的每份表都来自教务处「考场考试安排表」：
- 表头行通过包含「课程编号」「考试日期」「考试时间」自动识别（一般位于第 2 行）；
- 同一教学班（课程编号 + 课序号）可能因多个考场拆成多行，这里按考试时间聚合成一条；
- 输出字段：课程编号/课序号/课程名称/教师/校区 + 考试日期/周/星期/节次/时间。

用法：
    python app/scripts/build-exam-schedule.py --input work/exam-schedules
    python app/scripts/build-exam-schedule.py --input <目录> --output <JSON> --term "2025-2026学年春季学期"

依赖：读取 .xlsx 需要 openpyxl（已有）；读取旧版 .xls 需要 xlrd（`pip install xlrd`）。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path
from typing import Iterable, Iterator, Sequence

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INPUT = REPO_ROOT / "work" / "exam-schedules"
DEFAULT_OUTPUT = REPO_ROOT / "app" / "public" / "data" / "exam-schedules.json"

HEADER_SCAN_ROWS = 20
WEEKDAY_TEXT = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7}
EXAM_TEXT_RE = re.compile(
    r"第\s*(\d+)\s*周\s*星期\s*([1-7一二三四五六日天])\s*第\s*([0-9,，、\-\s]+?)\s*节"
)


def cell_text(value: object) -> str:
    """单元格值转字符串：整数型浮点去掉 .0，日期转 YYYY-MM-DD。"""
    if value is None:
        return ""
    if isinstance(value, dt.datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, dt.date):
        return value.isoformat()
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else str(value).strip()
    return str(value).strip()


def normalize_date(value: object) -> str:
    """考试日期统一为 YYYY-MM-DD（兼容 2026/5/23、2026年5月23日等写法）。"""
    if isinstance(value, (dt.datetime, dt.date)):
        return value.strftime("%Y-%m-%d")
    text = cell_text(value)
    match = re.search(r"(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})", text)
    if not match:
        return text
    year, month, day = (int(part) for part in match.groups())
    return f"{year:04d}-{month:02d}-{day:02d}"


def normalize_header(value: object) -> str:
    return re.sub(r"\s+", "", cell_text(value))


def parse_periods(text: str) -> list[int]:
    """「5,6」「5-6」「5,6,7,8」→ 升序去重的小节列表。"""
    periods: set[int] = set()
    for token in re.split(r"[,，、\s]+", text.strip()):
        if not token:
            continue
        if "-" in token:
            parts = token.split("-", 1)
            try:
                start, end = int(parts[0]), int(parts[1])
            except ValueError:
                continue
            periods.update(range(min(start, end), max(start, end) + 1))
        else:
            try:
                periods.add(int(token))
            except ValueError:
                continue
    return sorted(periods)


def parse_exam_text(text: str) -> tuple[int, int, list[int]] | None:
    match = EXAM_TEXT_RE.search(text or "")
    if not match:
        return None
    week_text, weekday_text, periods_text = match.groups()
    weekday = WEEKDAY_TEXT.get(weekday_text, int(weekday_text) if weekday_text.isdigit() else 0)
    periods = parse_periods(periods_text)
    if not weekday or not periods:
        return None
    return int(week_text), weekday, periods


def read_xlsx_rows(path: Path) -> Iterator[tuple[str, list[list[object]]]]:
    from openpyxl import load_workbook

    workbook = load_workbook(path, data_only=True, read_only=True)
    try:
        for worksheet in workbook.worksheets:
            rows = [list(row) for row in worksheet.iter_rows(values_only=True)]
            yield worksheet.title, rows
    finally:
        workbook.close()


def read_xls_rows(path: Path) -> Iterator[tuple[str, list[list[object]]]]:
    try:
        import xlrd
    except ImportError as error:
        raise RuntimeError("读取旧版 .xls 需要安装 xlrd，请执行: pip install xlrd") from error

    workbook = xlrd.open_workbook(filename=str(path))
    try:
        for sheet in workbook.sheets():
            rows: list[list[object]] = []
            for row_index in range(sheet.nrows):
                row: list[object] = []
                for col_index in range(sheet.ncols):
                    value = sheet.cell_value(row_index, col_index)
                    # 日期列在 xlrd 中为数值序列号，转为 date 方便统一格式化
                    if sheet.cell_type(row_index, col_index) == xlrd.XL_CELL_DATE:
                        try:
                            value = xlrd.xldate_as_datetime(value, workbook.datemode)
                        except (TypeError, ValueError):
                            pass
                    row.append(value)
                rows.append(row)
            yield sheet.name, rows
    finally:
        workbook.release_resources()


def iter_workbook_rows(path: Path) -> Iterator[tuple[str, list[list[object]]]]:
    if path.suffix.lower() == ".xls":
        yield from read_xls_rows(path)
    elif path.suffix.lower() in (".xlsx", ".xlsm"):
        yield from read_xlsx_rows(path)
    else:
        raise ValueError(f"不支持的考试安排文件格式: {path.name}")


def extract_records(path: Path) -> list[dict[str, object]]:
    records: list[dict[str, object]] = []
    for sheet_name, rows in iter_workbook_rows(path):
        header_index = -1
        column_index: dict[str, int] = {}
        for row_index, row in enumerate(rows[:HEADER_SCAN_ROWS]):
            headers = [normalize_header(value) for value in row]
            if "课程编号" in headers and "考试日期" in headers and "考试时间" in headers:
                header_index = row_index
                column_index = {name: index for index, name in enumerate(headers) if name}
                break
        if header_index < 0:
            continue

        required = ["课程编号", "课序号", "课程名称", "考试日期", "考试节次", "考试时间"]
        missing = [name for name in required if name not in column_index]
        if missing:
            raise ValueError(f"{path.name} / {sheet_name} 缺少列: {'、'.join(missing)}")

        for row_offset, row in enumerate(rows[header_index + 1 :], start=header_index + 2):
            def get(name: str) -> str:
                index = column_index.get(name)
                if index is None or index >= len(row):
                    return ""
                return cell_text(row[index])

            course_code = get("课程编号")
            course_name = get("课程名称")
            if not course_code and not course_name:
                continue
            exam_date = normalize_date(row[column_index["考试日期"]])
            exam_text = get("考试节次")
            time_range = get("考试时间").replace("—", "-").replace("–", "-")
            parsed = parse_exam_text(exam_text)
            if not exam_date or not time_range or parsed is None:
                raise ValueError(
                    f"{path.name} / {sheet_name} 第 {row_offset} 行考试信息无法解析: "
                    f"日期={exam_date!r} 节次={exam_text!r} 时间={time_range!r}"
                )
            week, weekday, periods = parsed
            records.append(
                {
                    "courseCode": course_code,
                    "sequence": get("课序号"),
                    "courseName": course_name,
                    "teacher": get("授课教师"),
                    "campus": get("开课校区"),
                    "examDate": exam_date,
                    "examWeek": week,
                    "examWeekday": weekday,
                    "examPeriods": periods,
                    "examTimeRange": time_range,
                    "examText": exam_text,
                }
            )
    return records


def dedupe_records(records: Iterable[dict[str, object]]) -> list[dict[str, object]]:
    """同一教学班同一考试时间（多个考场行）合并为一条。"""
    unique: dict[str, dict[str, object]] = {}
    for record in records:
        key = json.dumps(record, ensure_ascii=False, sort_keys=True)
        unique.setdefault(key, record)
    return sorted(
        unique.values(),
        key=lambda r: (
            str(r["examDate"]),
            str(r["examTimeRange"]).split("-")[0],
            str(r["courseCode"]),
            str(r["sequence"]),
        ),
    )


def infer_term(file_names: Sequence[str]) -> str:
    for name in file_names:
        match = re.search(r"(\d{2})-(\d{2})\s*(春|秋)", name)
        if match:
            first, second, season = match.groups()
            term = "春季学期" if season == "春" else "秋季学期"
            return f"20{first}-20{second}学年{term}"
    return ""


def build(input_dir: Path, term: str = "") -> dict[str, object]:
    files = sorted(
        path
        for path in input_dir.iterdir()
        if path.is_file() and path.suffix.lower() in (".xls", ".xlsx", ".xlsm")
    )
    if not files:
        raise FileNotFoundError(f"输入目录中没有考试安排表: {input_dir}")

    raw_records: list[dict[str, object]] = []
    for path in files:
        raw_records.extend(extract_records(path))

    offerings = dedupe_records(raw_records)
    file_names = [path.name for path in files]
    reference_term = term.strip() or infer_term(file_names)
    return {
        "meta": {
            "referenceTerm": reference_term,
            "sourceFiles": file_names,
            "rawRowCount": len(raw_records),
            "offeringCount": len(offerings),
            "note": "往年考试安排仅供参考，不代表本学期的最终考试时间；请以学校和开课学院的正式通知为准。",
        },
        "offerings": offerings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="把往年考试安排表整理为前端使用的 JSON")
    parser.add_argument("--input", default=str(DEFAULT_INPUT), help=f"考试安排表所在目录（默认：{DEFAULT_INPUT}）")
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT), help=f"输出 JSON（默认：{DEFAULT_OUTPUT}）")
    parser.add_argument("--term", default="", help="参考学期名称（默认从文件名如「25-26春」自动推断）")
    args = parser.parse_args()

    input_dir = Path(args.input).expanduser().resolve()
    output_path = Path(args.output).expanduser().resolve()
    if not input_dir.is_dir():
        print(f"输入目录不存在: {input_dir}", file=sys.stderr)
        return 1

    try:
        data = build(input_dir, args.term)
    except Exception as error:
        print(f"生成失败: {error}", file=sys.stderr)
        return 1

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    meta = data["meta"]
    print(f"参考学期: {meta['referenceTerm']}")
    print(f"读取文件: {len(meta['sourceFiles'])} 份，原始考场记录: {meta['rawRowCount']} 条")
    print(f"聚合后考试安排: {meta['offeringCount']} 条")
    print(f"已写入: {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
