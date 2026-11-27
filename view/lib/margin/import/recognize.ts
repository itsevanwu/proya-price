/**
 * Excel 上传识别（对应《财务侧成本_交互看板.html》页 1「数据录入与识别」）：
 * 解析上传的 .xlsx，识别「机制表」与「玩法表」两张 sheet，转为可人工校对的行数据。
 * 列头用关键词模糊匹配，缺列留空并给出识别状态提示。
 */
import * as XLSX from "xlsx";

export interface GiftSubRow {
  id: string;
  name: string;
  code: string;
}

export interface MechRow {
  id: string;
  period: string; // 活动期
  channel: string; // 渠道
  productName: string; // 主品
  productCode: string; // 主品10码
  giftName: string; // 赠品
  giftCode: string; // 赠品10码
  fixedCost: string; // 固定成本初始值 F
  baseVar: string; // 单件可变成本初始值 v
  baselinePrice: string; // 基准极限到手价 p₀
  gifts: GiftSubRow[]; // 人工追加的赠品子行
}

export interface PlayRow {
  id: string;
  channel: string; // 渠道
  activityName: string; // 活动名称
  playNature: string; // 玩法性质
  playCategory: string; // 玩法分类
  playName: string; // 玩法名称
  threshold: string; // 门槛
  rate: string; // 比例
  rebate: string; // 减免额
  giftCode: string; // 赠品料号
  giftName: string; // 赠品名称
  giftQty: string; // 赠品数量
  fixedAmount: string; // 固定金额
  giftCost: string; // 赠品成本 g
  date: string; // 时间
  enrollForm: string; // 报名形式
  bearer: string; // 承担方
  joined: boolean; // 是否参加
  stackNote: string; // 叠加情况
}

export interface RecognizeResult {
  mechRows: MechRow[];
  playRows: PlayRow[];
  sheetNames: string[];
  notes: string[];
}

let rowSeq = 1;
const nextId = (prefix: string) => `${prefix}-${rowSeq++}`;

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") {
    const rounded = Math.round(v * 10000) / 10000;
    return String(rounded);
  }
  return String(v).trim();
}

function sheetToRows(sheet: XLSX.WorkSheet): string[][] {
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    blankrows: false,
  });
  return matrix.map((row) => (Array.isArray(row) ? row.map(cellText) : []));
}

/** 在表头行里按关键词找列下标（模糊 contains）。 */
function findCol(headers: string[], keywords: string[]): number {
  for (const kw of keywords) {
    const idx = headers.findIndex((h) => h && h.includes(kw));
    if (idx >= 0) return idx;
  }
  return -1;
}

function isMechSheet(name: string, headers: string[]): boolean {
  if (name.includes("机制")) return true;
  return findCol(headers, ["主品"]) >= 0 && findCol(headers, ["固定成本", "可变成本"]) >= 0;
}

function isPlaySheet(name: string, headers: string[]): boolean {
  if (name.includes("玩法")) return true;
  return findCol(headers, ["玩法名称", "玩法分类", "玩法类型"]) >= 0;
}

function mechStatus(row: MechRow): { ok: boolean; note: string } {
  const missing: string[] = [];
  if (!row.productName) missing.push("主品");
  if (!row.channel) missing.push("渠道");
  if (!(parseFloat(row.fixedCost) >= 0)) missing.push("F");
  if (!(parseFloat(row.baseVar) >= 0)) missing.push("v");
  if (!(parseFloat(row.baselinePrice) > 0)) missing.push("p₀");
  if (missing.length === 0) return { ok: true, note: "✓ 已识别" };
  return { ok: false, note: `待补：${missing.join("、")}` };
}

export function mechRowStatus(row: MechRow): { ok: boolean; note: string } {
  return mechStatus(row);
}

function parseMech(rows: string[]): MechRow | null {
  if (rows.every((c) => c === "")) return null;
  return {
    id: nextId("mech"),
    period: rows[0] ?? "",
    channel: rows[1] ?? "",
    productName: rows[2] ?? "",
    productCode: rows[3] ?? "",
    giftName: rows[4] ?? "",
    giftCode: rows[5] ?? "",
    fixedCost: rows[6] ?? "",
    baseVar: rows[7] ?? "",
    baselinePrice: rows[8] ?? "",
    gifts: [],
  };
}

function parsePlay(rows: Record<string, string>): PlayRow {
  const joined = rows.joined === "" ? true : ["是", "y", "yes", "true", "1"].includes(rows.joined.toLowerCase());
  return {
    id: nextId("play"),
    channel: rows.channel ?? "",
    activityName: rows.activityName ?? "",
    playNature: rows.playNature ?? "",
    playCategory: rows.playCategory ?? "",
    playName: rows.playName ?? "",
    threshold: rows.threshold ?? "",
    rate: rows.rate ?? "",
    rebate: rows.rebate ?? "",
    giftCode: rows.giftCode ?? "",
    giftName: rows.giftName ?? "",
    giftQty: rows.giftQty ?? "",
    fixedAmount: rows.fixedAmount ?? "",
    giftCost: rows.giftCost ?? "",
    date: rows.date ?? "",
    enrollForm: rows.enrollForm ?? "",
    bearer: rows.bearer ?? "",
    joined,
    stackNote: rows.stackNote ?? "",
  };
}

/** 识别一个 workbook（可来自上传文件或 fetch 的模板）。 */
export function recognizeWorkbook(data: ArrayBuffer): RecognizeResult {
  const wb = XLSX.read(data, { type: "array" });
  const notes: string[] = [];
  let mechRows: MechRow[] = [];
  let playRows: PlayRow[] = [];

  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const matrix = sheetToRows(sheet);
    // 表头行 = 第一个 ≥2 个非空单元格的行
    let headerIdx = matrix.findIndex((r) => r.filter((c) => c !== "").length >= 2);
    if (headerIdx < 0) continue;
    const headers = matrix[headerIdx];
    const body = matrix.slice(headerIdx + 1);

    if (mechRows.length === 0 && isMechSheet(name, headers)) {
      const colMap = {
        period: findCol(headers, ["活动期", "活动时间"]),
        channel: findCol(headers, ["渠道"]),
        productName: findCol(headers, ["主品"]),
        productCode: findCol(headers, ["主品10码", "主品编码", "主品料号"]),
        giftName: findCol(headers, ["赠品名", "赠品"]),
        giftCode: findCol(headers, ["赠品10码", "赠品编码", "赠品料号"]),
        fixedCost: findCol(headers, ["固定成本"]),
        baseVar: findCol(headers, ["可变成本", "变动成本"]),
        baselinePrice: findCol(headers, ["基准到手价", "到手价", "规范到手价", "零售价"]),
      };
      mechRows = body
        .map((r) => {
          const get = (i: number) => (i >= 0 ? (r[i] ?? "") : "");
          return parseMech([
            get(colMap.period),
            get(colMap.channel),
            get(colMap.productName),
            get(colMap.productCode),
            get(colMap.giftName),
            get(colMap.giftCode),
            get(colMap.fixedCost),
            get(colMap.baseVar),
            get(colMap.baselinePrice),
          ]);
        })
        .filter((r): r is MechRow => r !== null);
      notes.push(`机制表：识别于「${name}」，${mechRows.length} 行`);
      continue;
    }

    if (playRows.length === 0 && isPlaySheet(name, headers)) {
      const colMap = {
        channel: findCol(headers, ["渠道"]),
        activityName: findCol(headers, ["活动名称"]),
        playNature: findCol(headers, ["玩法性质", "性质"]),
        playCategory: findCol(headers, ["玩法分类", "分类"]),
        playName: findCol(headers, ["玩法名称", "玩法类型"]),
        threshold: findCol(headers, ["门槛", "满"]),
        rate: findCol(headers, ["比例", "折扣"]),
        rebate: findCol(headers, ["减免额", "减"]),
        giftCode: findCol(headers, ["赠品料号", "赠品10码", "赠品编码"]),
        giftQty: findCol(headers, ["赠品数量", "数量"]),
        giftCost: findCol(headers, ["赠品成本"]),
        fixedAmount: findCol(headers, ["固定金额"]),
        date: findCol(headers, ["时间", "日期"]),
        enrollForm: findCol(headers, ["报名形式", "报名"]),
        bearer: findCol(headers, ["承担方", "承担"]),
        joined: findCol(headers, ["是否参加", "参加"]),
        stackNote: findCol(headers, ["叠加"]),
      };
      // 赠品名称列易与赠品料号/成本混淆：单独模糊匹配「赠品名称」
      const giftNameCol = findCol(headers, ["赠品名称"]);
      playRows = body
        .map((r) => {
          const get = (i: number) => (i >= 0 ? (r[i] ?? "") : "");
          return parsePlay({
            channel: get(colMap.channel),
            activityName: get(colMap.activityName),
            playNature: get(colMap.playNature),
            playCategory: get(colMap.playCategory),
            playName: get(colMap.playName),
            threshold: get(colMap.threshold),
            rate: get(colMap.rate),
            rebate: get(colMap.rebate),
            giftCode: get(colMap.giftCode),
            giftName: giftNameCol >= 0 ? get(giftNameCol) : "",
            giftQty: get(colMap.giftQty),
            fixedAmount: get(colMap.fixedAmount),
            giftCost: get(colMap.giftCost),
            date: get(colMap.date),
            enrollForm: get(colMap.enrollForm),
            bearer: get(colMap.bearer),
            joined: get(colMap.joined),
            stackNote: get(colMap.stackNote),
          });
        })
        .filter((r) => r.playName !== "" || r.playCategory !== "");
      notes.push(`玩法表：识别于「${name}」，${playRows.length} 行`);
      continue;
    }
  }

  if (mechRows.length === 0) notes.push("未找到机制表（需含「主品」+「固定成本/可变成本」列，或 sheet 名含「机制」）");
  if (playRows.length === 0) notes.push("未找到玩法表（需含「玩法名称」列，或 sheet 名含「玩法」）");

  return { mechRows, playRows, sheetNames: wb.SheetNames, notes };
}
