"use client";

import { useState } from "react";
import Dashboard from "./Dashboard";
import dynamic from "next/dynamic";
import { useMarginData } from "./data-context";

const DataSheet = dynamic(() => import("./DataSheet"));

export function MarginDatasetLabel() {
  const { imported, skus } = useMarginData();
  return <span className="dataset-label">{imported ? "已导入 Excel" : "内置示例"} · {skus.length} 个 SKU</span>;
}

export function MarginWorkspace() {
  const { imported, applyImport, skus, plays } = useMarginData();
  const [tab, setTab] = useState<"board" | "upload">("board");
  const [openedUpload, setOpenedUpload] = useState(false);
  const [version, setVersion] = useState(0);

  return (
    <div className="margin-ui">
      {imported?.warnings.length ? <p className="data-note amber" role="status">{imported.warnings.join(" ")}</p> : null}
      <div className="dashboard-tabs" role="group" aria-label="利润测算视图">
        <button aria-current={tab === "board" ? "true" : undefined} onClick={() => setTab("board")}>净利率看板</button>
        <button aria-current={tab === "upload" ? "true" : undefined} onClick={() => { setOpenedUpload(true); setTab("upload"); }}>数据录入与识别</button>
      </div>
      <div hidden={tab !== "upload"}>
        {openedUpload && <DataSheet onImport={(data) => { applyImport(data); setVersion(version + 1); setTab("board"); }} />}
        {imported && <button className="button quiet reset-data" onClick={() => {
          applyImport(null); setVersion(version + 1); setTab("board");
        }}>切回内置示例</button>}
      </div>
      <div hidden={tab !== "board"}>
        <Dashboard key={`${Boolean(imported)}-${version}`} skus={skus} plays={plays} />
      </div>
    </div>
  );
}
