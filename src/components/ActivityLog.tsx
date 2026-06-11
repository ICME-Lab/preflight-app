import { useMemo, useState } from "react";
import type { LogEntry } from "../types";
import { IconChevronDown, IconChevronRight, IconSearch } from "./icons";

interface Props {
  entries: LogEntry[];
}

type VerdictKind = "allowed" | "blocked" | "pending" | "error";
type SourceFilter = "all" | "app" | "hook";
type VerdictFilter = "all" | VerdictKind;

function verdictClass(e: LogEntry): VerdictKind {
  if (e.result === "PENDING") return "pending";
  if (e.result === "ERROR") return "error";
  if (e.blocked || e.result === "UNSAT") return "blocked";
  return "allowed";
}

function fmt(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtFull(ts: number): string {
  return new Date(ts).toLocaleString();
}

export default function ActivityLog({ entries }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState(false);
  const [source, setSource] = useState<SourceFilter>("all");
  const [verdict, setVerdict] = useState<VerdictFilter>("all");
  const [query, setQuery] = useState("");

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (source !== "all" && (e.source ?? "app") !== source) return false;
      if (verdict !== "all" && verdictClass(e) !== verdict) return false;
      if (q) {
        const hay = `${e.action} ${e.reason ?? ""} ${e.policy_label} ${e.policy_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, source, verdict, query]);

  const filtering = source !== "all" || verdict !== "all" || query.trim().length > 0;

  return (
    <div className={`activity-pane log ${collapsed ? "collapsed" : ""}`}>
      <div className="activity-header">
        <span className="ah-title" onClick={() => setCollapsed((c) => !c)}>
          {collapsed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
          Activity
          <span className="count">
            {filtering ? `${filtered.length} / ${entries.length}` : entries.length}
          </span>
        </span>
        {!collapsed && (
          <div className="activity-filters">
            <div className="seg" role="group" aria-label="source">
              {(["all", "app", "hook"] as SourceFilter[]).map((s) => (
                <button key={s} className={source === s ? "active" : ""} onClick={() => setSource(s)}>
                  {s}
                </button>
              ))}
            </div>
            <div className="seg" role="group" aria-label="verdict">
              {([
                ["all", "all"],
                ["allowed", "SAT"],
                ["blocked", "UNSAT"],
                ["error", "err"],
              ] as [VerdictFilter, string][]).map(([v, label]) => (
                <button key={v} className={verdict === v ? "active" : ""} onClick={() => setVerdict(v)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="activity-search">
              <span className="ico"><IconSearch size={13} /></span>
              <input
                placeholder="Search actions…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
        )}
      </div>

      <div className="activity-body">
        {entries.length === 0 && (
          <div className="muted small" style={{ padding: 16 }}>No actions checked yet.</div>
        )}
        {entries.length > 0 && filtered.length === 0 && (
          <div className="muted small" style={{ padding: 16 }}>No entries match the current filters.</div>
        )}
        <ul>
          {filtered.map((e) => {
            const isOpen = expanded.has(e.id);
            return (
              <li
                key={e.id}
                className={`${verdictClass(e)}${isOpen ? " open" : ""}`}
                onClick={() => toggle(e.id)}
                title={isOpen ? "Click to collapse" : "Click to expand"}
              >
                <span className="chev">{isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}</span>
                <span className="ts" title={fmtFull(e.ts)}>{fmt(e.ts)}</span>
                <span className="verdict-tag">{e.result ?? "?"}</span>
                <span className="action">
                  {e.source === "hook" && <span className="src-tag" title="from the Claude Code hook">hook</span>}
                  {e.action}
                </span>
                <span className="policy-tag" title={e.policy_label}>
                  {e.policy_label.slice(0, 28)}{e.policy_label.length > 28 ? "…" : ""}
                </span>
                {isOpen && (
                  <div className="log-detail">
                    {e.reason && (
                      <div className="detail-row">
                        <span className="k">reason</span>
                        <span className="v">{e.reason}</span>
                      </div>
                    )}
                    <div className="detail-row">
                      <span className="k">policy</span>
                      <span className="v">{e.policy_label}</span>
                    </div>
                    <div className="detail-row">
                      <span className="k">policy_id</span>
                      <code className="v">{e.policy_id || "(none)"}</code>
                    </div>
                    {e.tool && (
                      <div className="detail-row">
                        <span className="k">tool</span>
                        <code className="v">{e.tool}</code>
                      </div>
                    )}
                    {e.proof_id && (
                      <div className="detail-row">
                        <span className="k">check_id</span>
                        <code className="v">{e.proof_id}</code>
                      </div>
                    )}
                    <div className="detail-row">
                      <span className="k">timestamp</span>
                      <span className="v">{fmtFull(e.ts)}</span>
                    </div>
                    <div className="detail-row">
                      <span className="k">source</span>
                      <span className="v">{e.source ?? "app"}</span>
                    </div>
                    <details className="detail-row raw">
                      <summary className="k">raw</summary>
                      <pre>{JSON.stringify(e.raw ?? e, null, 2)}</pre>
                    </details>
                  </div>
                )}
                {!isOpen && e.reason && <div className="reason">{e.reason}</div>}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
