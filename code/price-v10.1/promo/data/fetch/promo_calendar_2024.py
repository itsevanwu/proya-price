"""导出 2024 渠道活动节奏，供 MC 合并排期表导入。"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import subprocess
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

URL = "https://g2bk4e3ep5.feishu.cn/wiki/R7BCwiJKXiw12dkr144cAS6knxc"
SHEET = "0gOZNR"
START = date(2024, 1, 1)
DAYS = [START + timedelta(days=i) for i in range(366)]
CHANNELS = {
    4: ("天猫店铺", "tmall", "淘系：天猫旗舰店"),
    5: ("京东", "jd", "京东"),
    6: ("抖音店铺", "douyin", "抖音：店铺"),
}
LEGACY_FIELDS = (
    "seq_no", "year", "source_version", "activity_name", "discount_rule", "price_tier", "gift_tier",
    "record_type", "scope", "series_line", "start_date", "end_date", "sheet_days", "stated_days",
    "status", "raw_text", "date_basis", "remark", "check_hint", "source_cell", "clean_action",
    "clean_reason", "activity_type", "activity_type_source", "activity_name_clean", "is_big_promo",
)
EXTRA_FIELDS = ("source_channel", "calendar_tier", "product_scope", "source_revision")
FIELDS = LEGACY_FIELDS + EXTRA_FIELDS
RULE = re.compile(r"([SABD])\s*价\s*(?:([SABD])\s*赠)?")
TYPES = (
    (r"双11|双十一|D11", "双11"), (r"双12|双十二", "双12"),
    ("618", "618"), (r"38|女王", "38节"), (r"88|大牌日", "88大促"),
    ("99", "99大促"), ("年货|春节", "年货节"), ("品牌日|品类日", "品牌/品类日"),
)
BIG_PROMOS = {name for _, name in TYPES[:-1]}


def lark(command, *args):
    """调用飞书命令行读取表格，返回 data 部分；接口报错时抛出异常。"""
    result = subprocess.run(
        ["lark-cli", "sheets", command, "--url", URL, "--as", "user", *args],
        check=True, capture_output=True, text=True,
    )
    response = json.loads(result.stdout)
    if not response.get("ok"):
        raise ValueError(response.get("error"))
    return response["data"]


def columns(letters):
    """列字母 → 从 0 开始的列号（A → 0，AA → 26）。"""
    number = 0
    for char in letters:
        number = number * 26 + ord(char) - ord("A") + 1
    return number - 1


def cell_name(column, row):
    """列号和行号 → 单元格名（0, 3 → A3），用于回查原格。"""
    name = ""
    column += 1
    while column:
        column, letter = divmod(column - 1, 26)
        name = chr(ord("A") + letter) + name
    return f"{name}{row}"


def normalize(text):
    """比较文本前的规范化：去空白，统一逗号和斜杠的全半角。"""
    return re.sub(r"\s+", "", text).replace(",", "，").replace("／", "/")


def read_calendar(grid, merges):
    """读“一行一个渠道、一列一天”的日历表：结合合并单元格信息，还原出每个渠道的活动片段（起止日、原文、档位）。"""
    if grid["col_indices"][4:] != [re.sub(r"\d+$", "", cell_name(i, 3)) for i in range(4, 370)]:
        raise ValueError("日期区必须是 E:NF")
    rows = {}
    for line in re.split(r"(?:^|\n)\[row=", grid["annotated_csv"])[1:]:
        row, values = line.split("] ", 1)
        rows[int(row)] = next(csv.reader(io.StringIO(values)))
    expected_dates = [f"{day.month}/{day.day}" for day in DAYS]
    if rows[3][4:] != expected_dates or rows[14][4:] != expected_dates or rows[4][1] != "Y24活动节奏":
        raise ValueError("日期或 2024 年表头有变化")

    ends = {}
    for merge in merges:
        left, top, right, bottom = re.fullmatch(r"([A-Z]+)(\d+):([A-Z]+)(\d+)", merge["range"]).groups()
        first, last = columns(left), columns(right)
        if int(top) in CHANNELS and last >= 4:
            if top != bottom or first < 4:
                raise ValueError(f"活动格跨行或跨出日期区：{merge['range']}")
            ends[int(top), first] = last

    for row, (channel, code, scope) in CHANNELS.items():
        if rows[row][3] != channel or rows[row + 11][3] != channel:
            raise ValueError(f"第 {row} 行渠道有变化")
        grades = rows[row + 11][4:]
        segments = []
        covered = Counter()
        for index, raw in enumerate(rows[row][4:]):
            if not raw.strip():
                continue
            first, last = index + 4, ends.get((row, index + 4), index + 4)
            span = range(index, last - 3)
            grade = grades[index]
            if grade not in {"S", "A", "B", "D"} or any(grades[i] != grade for i in span):
                raise ValueError(f"{channel} {expected_dates[index]} 档位不一致")
            covered.update(span)
            cells = cell_name(first, row)
            if first != last:
                cells += ":" + cell_name(last, row)
            segments.append({
                "start": DAYS[index], "end": DAYS[last - 4], "raw": raw, "grade": grade, "cells": cells,
            })
        if covered != Counter(range(366)):
            raise ValueError(f"{channel} 存在缺失或重叠的排期日")
        print(f"{channel}：{len(segments)} 个原始区间，{dict(sorted(Counter(grades).items()))}")
        yield channel, code, scope, segments


def combine_adjacent(segments):
    """把相邻日期、原文和档位都相同的片段并成一段。"""
    combined = []
    for segment in segments:
        previous = combined[-1] if combined else None
        if (previous and previous["end"] + timedelta(days=1) == segment["start"]
                and normalize(previous["raw"]) == normalize(segment["raw"])
                and previous["grade"] == segment["grade"]):
            previous["end"] = segment["end"]
            previous["cells"] += "、" + segment["cells"]
        else:
            combined.append(segment.copy())
    return combined


def split_rules(raw):
    """返回文案、商品范围、明确适用的单品/系列、待核原因。"""
    raw = normalize(raw)
    # 原文只有这些能落实到明确的单品或系列。含有「链接」的活动需要链接级名单。
    targets = (
        (r"^盾护防晒B$", "sku", "盾护防晒"),
        (r"^红宝石精华上新-", "sku", "红宝石精华"),
        (r"^红宝石A价S赠$", "series", "赋能鲜颜（红宝石）"),
    )
    for part in raw.split("，"):
        if not part:
            continue
        for pattern, scope, target in targets:
            if re.search(pattern, part):
                yield part, scope, target, ""
                break
        else:
            if re.search(r"部分品|非大单品|链接|防晒品类日\+", part):
                yield part, "pending", "", "原文未提供可确认的商品或链接范围"
            elif "/" in part:
                yield part, "pending", "", "并列力度的适用范围待核"
            else:
                yield part, "all", "", ""


def clean_segment(channel, code, scope, segment, revision):
    """把一个日历片段清洗成若干排期行：拆出价格档和赠品档、适用的商品范围，并给出处理动作（保留 / 待核 / 大促标记等）。"""
    start, end = segment["start"], segment["end"]
    for index, (part, product_scope, target, hint) in enumerate(split_rules(segment["raw"]), 1):
        if code == "tmall" and part == "超品预售A价S赠" and end == DAYS[-1] and segment["grade"] == "B":
            product_scope = "pending"
            hint = "日历汇总 B，原文 A价S赠；2025 年 1 月续期注明部分单品，需确认 2024 年商品范围"
        tier = RULE.search(part)
        price, gift = (tier[1], tier[2] or "") if tier else ("", "")
        if product_scope == "sku" and not price:
            price = part[-1]  # 见明确单品规则：盾护防晒B、红宝石精华上新-预售A/现货A
        rule = f"{price}价" + (f"{gift}赠" if gift else "") if price else ""
        if product_scope == "pending":
            # 完整描述留在原文，避免给多力度或未知名单补上单品档位。
            price = gift = rule = ""
        name = RULE.sub("", part).strip(" -") if product_scope != "pending" else part
        if product_scope == "sku" and not tier:
            name = name[:-1]
        if "取消" in part:
            status, action, reason = "已取消", "删除", "已取消"
        elif re.search(r"待定|暂定|预估|TBD|TBC", part, re.I):
            status, action, reason = "待定", "待核", "活动状态待确认"
        elif product_scope == "pending":
            status, action, reason = "", "待核", hint
        elif part in {"D日常", "日常", "D价D赠"} and product_scope == "all":
            status, action, reason = "", "删除", "原文仅列日常机制，保留排期用于档位对账"
        else:
            status, action, reason = "", "保留", ""
        activity_type = next((name for pattern, name in TYPES if re.search(pattern, part)), "")
        type_source = "名称"
        if not activity_type:
            activity_type = "店铺主题活动" if name else ("未命名活动（S/A档）" if price in ("S", "A") else "日常小促")
            type_source = "有名称" if name else "无名称，按价格档"
        seq = f"2024-{code}-{start:%m%d}-{index}"
        yield dict(
            seq_no=seq, year="2024", source_version=f"{URL}?sheet={SHEET}", activity_name=name,
            discount_rule=rule, price_tier=price, gift_tier=gift, record_type="店铺",
            scope=scope, series_line=target, start_date=start.isoformat(), end_date=end.isoformat(),
            sheet_days=str((end - start).days + 1), status=status, raw_text=segment["raw"],
            date_basis="日期表头与原格范围", check_hint=hint.strip("；"), source_cell=segment["cells"],
            clean_action=action, clean_reason=reason, activity_type=activity_type,
            activity_type_source=type_source,
            activity_name_clean=name.replace("D11", "双11") or f"{rule}·{start:%m-%d}",
            is_big_promo=str(int(activity_type in BIG_PROMOS)), source_channel=channel,
            calendar_tier=segment["grade"], product_scope=product_scope, source_revision=str(revision),
        )


def main():
    """命令行入口：从飞书读取 2024 年活动节奏表，清洗后写成 CSV 和核对清单。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    revision = lark("+workbook-info")["revision"]
    grid = lark("+csv-get", "--sheet-id", SHEET, "--range", "A3:NF17")
    layout = lark("+sheet-info", "--sheet-id", SHEET, "--range", "A3:NF6", "--include", "merges")
    if revision != lark("+workbook-info")["revision"] or grid.get("truncated") or grid.get("has_more"):
        raise ValueError("飞书排期读到一半发生变更或被截断，请重试")
    records = [
        record
        for channel, code, scope, segments in read_calendar(grid, layout["merged_cells"])
        for segment in combine_adjacent(segments)
        for record in clean_segment(channel, code, scope, segment, revision)
    ]
    if len({r["seq_no"] for r in records}) != len(records):
        raise ValueError("活动编号重复")
    with args.out.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(records)
    for (channel, action), count in sorted(Counter((r["source_channel"], r["clean_action"]) for r in records).items()):
        print(f"{channel} {action} {count}")


if __name__ == "__main__":
    main()
