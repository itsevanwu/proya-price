/**
 * 历史记录持久化：服务端 JSON 文件（data/history.json），重启不丢。
 */
import { promises as fs } from "fs";
import path from "path";
import type { ScenarioMode } from "./compute";

export interface HistoryRecord {
  id: string;
  /** ISO 时间戳 */
  ts: string;
  source: "dashboard" | "chat";
  skuId: string;
  skuName: string;
  channel: string;
  comboLabel: string;
  plays: string[];
  fixed: number;
  variable: number;
  price: number;
  mode: ScenarioMode | "margin" | "volume";
  inputLabel: string;
  outputLabel: string;
  note: string;
}

const DATA_DIR = path.join(process.cwd(), "data");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");

// Next.js 路由可能独立打包，共用当前服务进程的写入队列。
const queue = globalThis as typeof globalThis & { marginHistoryWrite?: Promise<unknown> };
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = (queue.marginHistoryWrite ?? Promise.resolve()).then(fn);
  queue.marginHistoryWrite = run.catch(() => undefined);
  return run;
}

export async function readHistory(): Promise<HistoryRecord[]> {
  try {
    return JSON.parse(await fs.readFile(HISTORY_FILE, "utf-8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeHistory(records: HistoryRecord[]) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = HISTORY_FILE + "." + crypto.randomUUID();
  await fs.writeFile(tmp, JSON.stringify(records), "utf-8");
  await fs.rename(tmp, HISTORY_FILE);
}

export function addRecords(records: Omit<HistoryRecord, "id" | "ts">[]) {
  return serialized(async () => {
    const ts = new Date().toISOString();
    const additions = records.map((r) => ({ ...r, id: crypto.randomUUID(), ts }));
    await writeHistory([...additions, ...await readHistory()].slice(0, 500));
  });
}

export function removeRecord(id: string) {
  return serialized(async () => {
    const list = await readHistory();
    const next = list.filter((r) => r.id !== id);
    if (next.length === list.length) return false;
    await writeHistory(next);
    return true;
  });
}

export function clearHistory() {
  return serialized(() => writeHistory([]));
}
