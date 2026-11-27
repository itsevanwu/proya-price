"use client";

import { Fragment, useRef, useState } from "react";
import { MechRow, PlayRow, RecognizeResult, mechRowStatus, recognizeWorkbook } from "@/lib/margin/import/recognize";
import { ConvertResult, convertRows } from "@/lib/margin/import/convert";

interface Props {
  onImport: (data: ConvertResult) => void;
}

const STEPS = [
  { no: 1, label: "上传 Excel" },
  { no: 2, label: "机制表识别" },
  { no: 3, label: "玩法表识别" },
  { no: 4, label: "人工校对" },
  { no: 5, label: "进入测算" },
];

/** 机制表列定义：字段名 + 表头 + 是否可编辑。 */
const MECH_COLS: { field: keyof MechRow; label: string; editable: boolean }[] = [
  { field: "period", label: "活动期", editable: true },
  { field: "channel", label: "渠道", editable: true },
  { field: "productName", label: "主品", editable: true },
  { field: "productCode", label: "主品10码", editable: true },
  { field: "giftName", label: "赠品", editable: true },
  { field: "giftCode", label: "赠品10码", editable: true },
  { field: "fixedCost", label: "固定成本初始值 F", editable: true },
  { field: "baseVar", label: "单件可变成本初始值 v", editable: true },
  { field: "baselinePrice", label: "基准到手价 p₀", editable: true },
];

const PLAY_COLS: { field: keyof PlayRow; label: string; editable: boolean }[] = [
  { field: "channel", label: "渠道", editable: true },
  { field: "activityName", label: "活动名称", editable: true },
  { field: "playNature", label: "玩法性质", editable: true },
  { field: "playCategory", label: "玩法分类", editable: true },
  { field: "playName", label: "玩法名称", editable: true },
  { field: "threshold", label: "门槛", editable: true },
  { field: "rate", label: "比例", editable: true },
  { field: "rebate", label: "减免额", editable: true },
  { field: "giftCode", label: "赠品料号", editable: true },
  { field: "giftName", label: "赠品名称", editable: true },
  { field: "giftQty", label: "赠品数量", editable: true },
  { field: "fixedAmount", label: "固定金额", editable: true },
  { field: "giftCost", label: "赠品成本 g", editable: true },
  { field: "date", label: "时间", editable: false },
  { field: "enrollForm", label: "报名形式", editable: false },
  { field: "bearer", label: "承担方", editable: false },
  { field: "stackNote", label: "叠加情况", editable: false },
];

export default function DataSheet({ onImport }: Props) {
  const [mechRows, setMechRows] = useState<MechRow[]>([]);
  const [playRows, setPlayRows] = useState<PlayRow[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imported, setImported] = useState<ConvertResult | null>(null);
  // 原始识别快照，用于「修改留痕」（橙色标记改过的单元格）
  const [snapshot, setSnapshot] = useState<{ mech: MechRow[]; play: PlayRow[] }>({ mech: [], play: [] });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loaded = mechRows.length > 0 || playRows.length > 0;

  const applyResult = (result: RecognizeResult, name: string) => {
    setMechRows(result.mechRows);
    setPlayRows(result.playRows);
    setSnapshot({ mech: result.mechRows, play: result.playRows });
    setNotes(result.notes);
    setFileName(name);
    setImported(null);
    setError(null);
  };

  const readFile = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      applyResult(recognizeWorkbook(buf), file.name);
    } catch (e) {
      setError(`解析失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const loadSample = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/samples/示例输入.xlsx");
      if (!res.ok) throw new Error("示例文件不存在");
      applyResult(recognizeWorkbook(await res.arrayBuffer()), "示例输入.xlsx");
    } catch (e) {
      setError(`载入示例失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const clearAll = () => {
    setMechRows([]);
    setPlayRows([]);
    setNotes([]);
    setFileName("");
    setImported(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const setMechCell = (id: string, field: keyof MechRow, value: string) => {
    setMechRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  };
  const setPlayCell = (id: string, field: keyof PlayRow, value: string | boolean) => {
    setPlayRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  };
  const addGift = (rowId: string) => {
    setMechRows((prev) =>
      prev.map((r) =>
        r.id === rowId
          ? { ...r, gifts: [...r.gifts, { id: `gift-${rowId}-${r.gifts.length + 1}`, name: "", code: "" }] }
          : r,
      ),
    );
  };
  const setGiftCell = (rowId: string, giftId: string, field: "name" | "code", value: string) => {
    setMechRows((prev) =>
      prev.map((r) =>
        r.id === rowId
          ? { ...r, gifts: r.gifts.map((g) => (g.id === giftId ? { ...g, [field]: value } : g)) }
          : r,
      ),
    );
  };
  const removeGift = (rowId: string, giftId: string) => {
    setMechRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, gifts: r.gifts.filter((g) => g.id !== giftId) } : r)),
    );
  };
  const removeMechRow = (id: string) => setMechRows((prev) => prev.filter((r) => r.id !== id));
  const removePlayRow = (id: string) => setPlayRows((prev) => prev.filter((r) => r.id !== id));

  const isModified = (kind: "mech" | "play", id: string, field: string): boolean => {
    const list = kind === "mech" ? snapshot.mech : snapshot.play;
    const orig = list.find((r) => r.id === id) as Record<string, unknown> | undefined;
    const cur = (kind === "mech" ? mechRows : playRows).find((r) => r.id === id) as
      | Record<string, unknown>
      | undefined;
    if (!orig || !cur) return false;
    return String(orig[field] ?? "") !== String(cur[field] ?? "");
  };

  const doImport = () => {
    const result = convertRows(mechRows, playRows);
    if (result.skus.length === 0) {
      setError("机制表没有可用 SKU 行（需主品 + F + v），无法进入测算");
      return;
    }
    setImported(result);
    onImport(result);
  };

  // 步骤完成态
  const stepDone = (no: number): boolean => {
    if (no === 1) return loaded;
    if (no === 2) return mechRows.length > 0;
    if (no === 3) return playRows.length > 0;
    if (no === 4) return loaded; // 校对 = 表格可编辑即进入校对阶段
    return imported !== null;
  };

  return (
    <div className="data-sheet">
      {/* 四步流程 */}
      <div className="steps-strip" aria-label="录入流程">
        {STEPS.map((s, i) => (
          <div key={s.no} className={`step ${stepDone(s.no) ? "done" : ""}`}>
            <span className="step-no2">{s.no}</span>
            <span className="step-label">{s.label}</span>
            {i < STEPS.length - 1 && <span className="step-arrow" aria-hidden="true">→</span>}
          </div>
        ))}
      </div>

      {/* 上传区 */}
      <section className="content-panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <h2 className="panel-title">
            <span className="step-no">01</span>上传 Excel（.xlsx）
          </h2>
          <span className="panel-sub">
            {fileName ? `当前文件：${fileName}` : "支持拖拽 / 点击选择；含「机制表」「玩法表」两张 sheet"}
          </span>
        </div>
        <div className="panel-body">
          <div
            className="upload-zone"
            role="button"
            tabIndex={0}
            aria-label="上传 Excel 文件"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void readFile(file);
            }}
          >
            {busy ? (
              <span className="loading-inline">
                <span className="spin" />
                正在解析…
              </span>
            ) : (
              <>
                <div className="upload-title">拖拽文件到此处，或点击选择</div>
                <div className="upload-sub">要求 .xlsx，包含「机制表」与「玩法表」两个工作表</div>
              </>
            )}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void readFile(file);
            }}
          />
          <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" className="page-action" onClick={loadSample} disabled={busy}>
              载入示例数据
            </button>
            <a className="page-action" href="/samples/示例输入.xlsx" download>
              下载模板
            </a>
            {loaded && (
              <button type="button" className="page-action danger" onClick={clearAll}>
                清空
              </button>
            )}
            {loaded && (
              <button type="button" className="page-action primary" onClick={doImport}>
                进入测算 →
              </button>
            )}
            {imported && (
              <span className="state-pill pass">
                ✓ 已导入 {imported.skus.length} 个 SKU / {imported.plays.length} 个玩法到看板
              </span>
            )}
          </div>
          {notes.length > 0 && (
            <div className="data-note" style={{ marginTop: 12 }}>
              {notes.map((n, i) => (
                <div key={i}>{n}</div>
              ))}
            </div>
          )}
          {error && (
            <p className="data-note amber" style={{ marginTop: 12 }}>
              {error}
            </p>
          )}
        </div>
      </section>

      {/* 机制表 */}
      {mechRows.length > 0 && (
        <section className="content-panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2 className="panel-title">
              <span className="step-no">02</span>机制表（人工校对）
            </h2>
            <span className="panel-sub">可直接编辑单元格，橙色标记已修改的值</span>
          </div>
          <div className="panel-body table-wrap">
            <table className="data-table mech-table">
              <thead>
                <tr>
                  {MECH_COLS.map((c) => (
                    <th key={String(c.field)}>{c.label}</th>
                  ))}
                  <th>识别状态</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {mechRows.map((row) => {
                  const status = mechRowStatus(row);
                  return (
                    <Fragment key={row.id}>
                      <tr>
                        {MECH_COLS.map((c) => (
                          <td key={String(c.field)}>
                            <input
                              className={`cell-input ${isModified("mech", row.id, String(c.field)) ? "modified" : ""}`}
                              value={String(row[c.field] ?? "")}
                              onChange={(e) => setMechCell(row.id, c.field, e.target.value)}
                              aria-label={`${row.productName || row.id}-${c.label}`}
                            />
                          </td>
                        ))}
                        <td>
                          <span className={`state-pill ${status.ok ? "pass" : "warn"}`}>{status.note}</span>
                        </td>
                        <td>
                          <button type="button" className="page-action" onClick={() => addGift(row.id)}>
                            ＋ 赠品子行
                          </button>
                          <button type="button" className="page-action danger" style={{ marginLeft: 6 }} onClick={() => removeMechRow(row.id)}>
                            删行
                          </button>
                        </td>
                      </tr>
                      {row.gifts.map((g) => (
                        <tr key={g.id} className="mech-subrow">                          <td colSpan={2} style={{ color: "#9aa0b0", fontSize: 11.5 }}>
                            └ 赠品
                          </td>
                          <td>
                            <input
                              className="cell-input"
                              value={g.name}
                              placeholder="赠品名称"
                              onChange={(e) => setGiftCell(row.id, g.id, "name", e.target.value)}
                              aria-label="赠品名称"
                            />
                          </td>
                          <td>
                            <input
                              className="cell-input"
                              value={g.code}
                              placeholder="赠品10码"
                              onChange={(e) => setGiftCell(row.id, g.id, "code", e.target.value)}
                              aria-label="赠品10码"
                            />
                          </td>
                          <td colSpan={MECH_COLS.length - 3}>
                            <button type="button" className="page-action danger" onClick={() => removeGift(row.id, g.id)}>
                              删除
                            </button>
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 玩法表 */}
      {playRows.length > 0 && (
        <section className="content-panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <span className="step-no">03</span>玩法表（人工校对）
            </h2>
            <span className="panel-sub">
              共 {playRows.length} 行，参加 {playRows.filter((r) => r.joined).length} 行；表格可横向滚动
            </span>
          </div>
          <div className="panel-body table-wrap">
            <table className="data-table play-table">
              <thead>
                <tr>
                  <th>是否参加</th>
                  {PLAY_COLS.map((c) => (
                    <th key={String(c.field)}>{c.label}</th>
                  ))}
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {playRows.map((row) => (
                  <tr key={row.id} className={row.joined ? "" : "row-off"}>
                    <td>
                      <input
                        type="checkbox"
                        checked={row.joined}
                        onChange={(e) => setPlayCell(row.id, "joined", e.target.checked)}
                        aria-label={`${row.playName}-是否参加`}
                      />
                    </td>
                    {PLAY_COLS.map((c) => (
                      <td key={String(c.field)}>
                        {c.editable ? (
                          <input
                            className={`cell-input ${isModified("play", row.id, String(c.field)) ? "modified" : ""}`}
                            value={String(row[c.field] ?? "")}
                            onChange={(e) => setPlayCell(row.id, c.field, e.target.value)}
                            aria-label={`${row.playName}-${c.label}`}
                          />
                        ) : (
                          String(row[c.field] ?? "")
                        )}
                      </td>
                    ))}
                    <td>
                      <button type="button" className="page-action danger" onClick={() => removePlayRow(row.id)}>
                        删行
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
