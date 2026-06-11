import { useEffect, useMemo, useState } from "react";
import type { PolicySummary } from "../types";
import { api } from "../tauri";
import { usePolicyRulesCache } from "../hooks/usePolicyRulesCache";
import { extractParsedRules, ruleAsText } from "../utils/rules";
import { IconChevronDown, IconChevronRight, IconPlus, IconRefresh, IconSearch } from "./icons";

interface Props {
  policies: PolicySummary[];
  policyNames: Record<string, string>;
  hiddenSet: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRefresh: () => void;
  refreshing?: boolean;
  showHidden: boolean;
  hiddenCount: number;
  onToggleHidden: () => void;
}

function labelFor(p: PolicySummary, nickname?: string): { label: string; isNickname: boolean } {
  if (nickname && nickname.length > 0) return { label: nickname, isNickname: true };
  const raw = p.policy_text ?? p.text;
  const t = (typeof raw === "string" && raw.length > 0) ? raw : `Policy ${p.id.slice(0, 8)}`;
  return { label: t.length > 80 ? t.slice(0, 77) + "..." : t, isNickname: false };
}

/** Lazily fetch and render a policy's compiled rules inline in the sidebar. */
function SidebarPolicyRules({ policyId }: { policyId: string }) {
  const { cache } = usePolicyRulesCache();
  const [resp, setResp] = useState<unknown | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    setResp(null);
    api
      .policyRules(policyId)
      .then((r) => { if (!cancelled) setResp(r); })
      .catch((e) => { if (!cancelled) setErr(String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [policyId]);

  // Prefer the live response; fall back to rules captured at compile time.
  const parsed = extractParsedRules(resp) ?? extractParsedRules(cache[policyId]?.raw);
  const notFound = !!err && /api error 404/i.test(err);

  if (loading && !parsed) {
    return (
      <div className="sidebar-rules" aria-label="Loading rules">
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line" style={{ width: "70%" }} />
      </div>
    );
  }
  if (parsed && parsed.length > 0) {
    return (
      <ol className="sidebar-rules">
        {parsed.map((r, i) => (
          <li key={i}>
            <span className="sr-num">{i + 1}.</span>
            <span className="sr-text">{ruleAsText(r)}</span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <div className="sidebar-rules muted small">
      {notFound
        ? "Compiled rules aren't exposed for this policy. Open it to see details."
        : "No rules to show."}
    </div>
  );
}

export default function PoliciesList({
  policies, policyNames, hiddenSet, selectedId, onSelect, onNew, onRefresh, refreshing,
  showHidden, hiddenCount, onToggleHidden,
}: Props) {
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return policies;
    return policies.filter((p) => {
      const name = policyNames[p.id] ?? "";
      const text = p.policy_text ?? p.text ?? "";
      return `${name} ${text} ${p.id}`.toLowerCase().includes(q);
    });
  }, [policies, policyNames, query]);

  return (
    <div className="policies">
      <div className="policies-header">
        <span>Policies ({policies.length})</span>
        <span className="hdr-actions">
          {hiddenCount > 0 && (
            <button className="link" onClick={onToggleHidden}>
              {showHidden ? "hide hidden" : `show hidden (${hiddenCount})`}
            </button>
          )}
          <button className="link" onClick={onRefresh} disabled={refreshing} title="Refresh policies">
            <IconRefresh size={13} className={refreshing ? "spin" : undefined} />
          </button>
          <button className="link" onClick={onNew}><IconPlus size={13} /> new</button>
        </span>
      </div>

      {policies.length > 3 && (
        <div className="sidebar-search">
          <span className="ico"><IconSearch size={14} /></span>
          <input placeholder="Filter policies…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}

      {policies.length === 0 && <div className="empty small">No policies yet.</div>}
      {policies.length > 0 && filtered.length === 0 && (
        <div className="empty small">No policies match “{query}”.</div>
      )}

      <ul>
        {filtered.map((p) => {
          const { label, isNickname } = labelFor(p, policyNames[p.id]);
          const isHidden = hiddenSet.has(p.id);
          const isExpanded = expandedId === p.id;
          const classes = [
            p.id === selectedId ? "selected" : "",
            isHidden ? "hidden-policy" : "",
            isExpanded ? "expanded" : "",
          ].filter(Boolean).join(" ");
          return (
            <li key={p.id} className={classes}>
              <div
                className="policy-row"
                onClick={() => {
                  onSelect(p.id);
                  setExpandedId((prev) => (prev === p.id ? null : p.id));
                }}
                title={isExpanded ? "Collapse" : "Expand to show rules"}
              >
                <span className="policy-chevron">
                  {isExpanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
                </span>
                <div className="policy-row-main">
                  <div className={`policy-text ${isNickname ? "nickname" : ""}`}>
                    {isHidden && <span className="hidden-tag">hidden</span>}
                    {label}
                  </div>
                  <div className="policy-meta">
                    {p.rule_count != null && <span>{p.rule_count} rules</span>}
                    {p.id && <span className="id">{p.id.slice(0, 8)}</span>}
                  </div>
                </div>
              </div>
              {isExpanded && <SidebarPolicyRules policyId={p.id} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
