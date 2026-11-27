import { Check, CircleAlert } from "lucide-react";
import type { CheckStatus } from "@/lib/demo-data";

export function Status({ status }: { status: CheckStatus }) {
  return status === "pass"
    ? <span className="status pass"><Check size={13} aria-hidden />通过</span>
    : <span className="status watch"><CircleAlert size={13} aria-hidden />需关注</span>;
}
