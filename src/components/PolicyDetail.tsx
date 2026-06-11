import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, listenSse, newStreamId } from "../tauri";
import type { CheckResult, LogEntry, PolicySummary, SseEvent } from "../types";
import { usePolicyRulesCache } from "../hooks/usePolicyRulesCache";
import { formatSmt, highlightSmt } from "../utils/smt";
import { deepFind, ruleAsText, extractParsedRules, extractSmt } from "../utils/rules";
import AddScenarioModal from "./AddScenarioModal";

interface Props {
  policy: PolicySummary;
  nickname?: string;
  isHidden: boolean;
  onNicknameChange: (next: string) => void;
  onCheck: (entry: LogEntry) => void;
  onCheckUpdate: (id: string, patch: Partial<LogEntry>) => void;
  onPolicyDetail?: (id: string, patch: Partial<PolicySummary>) => void;
  onHide: (id: string) => void;
  onUnhide: (id: string) => void;
}

/** True if an SSE frame's data carries a verdict (vs. a progress message). */
function hasVerdict(d: unknown): d is Record<string, unknown> {
  if (!d || typeof d !== "object") return false;
  const o = d as Record<string, unknown>;
  return typeof o.result === "string" || typeof o.ar_result === "string" || typeof o.blocked === "boolean";
}

/**
 * Collapse a verdict frame into a definitive SAT/UNSAT result, mirroring the
 * Rust `check_prod` logic: a contradiction in either the top-level `result` or
 * the abstract-refinement `ar_result` blocks the action.
 */
function deriveVerdict(d: Record<string, unknown>): CheckResult {
  const top = typeof d.result === "string" ? d.result.toUpperCase() : "";
  const ar = typeof d.ar_result === "string" ? d.ar_result.toUpperCase() : "";
  const blocked = top || ar
    ? top === "UNSAT" || ar === "UNSAT"
    : typeof d.blocked === "boolean" ? d.blocked : false;
  const reason =
    (typeof d.reason === "string" && d.reason) ||
    (typeof d.detail === "string" && d.detail) || undefined;
  const proof_id =
    (typeof d.check_id === "string" && d.check_id) ||
    (typeof d.proof_id === "string" && d.proof_id) || undefined;
  return { ...d, result: blocked ? "UNSAT" : "SAT", blocked, reason: reason || undefined, proof_id };
}

/** Best-effort human-readable line for a progress/error SSE frame. */
function eventSummary(d: unknown): string {
  if (typeof d === "string") return d;
  if (d && typeof d === "object") {
    const o = d as Record<string, unknown>;
    return (typeof o.message === "string" && o.message) ||
      (typeof o.step === "string" && o.step) ||
      (typeof o.status === "string" && o.status) ||
      JSON.stringify(o);
  }
  return String(d);
}

/** Turn a raw backend error string into something a user can act on. */
function humanizeError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const low = raw.toLowerCase();
  if (low.includes("timed out") || low.includes("timeout")) {
    return "The verification service timed out. It may be slow or unreachable; please try again.";
  }
  if (low.includes("missing icme_api_key")) {
    return "No API key is set. Add your key before checking actions.";
  }
  const apiMatch = raw.match(/api error (\d{3}):\s*([\s\S]*)/i);
  if (apiMatch) {
    const status = apiMatch[1];
    const body = apiMatch[2].trim();
    const short = body.length > 160 ? body.slice(0, 157) + "…" : body;
    return `The verification service rejected the request (HTTP ${status})${short ? `: ${short}` : "."}`;
  }
  if (
    low.includes("error sending request") || low.includes("connect") ||
    low.includes("dns") || low.includes("sse stream")
  ) {
    return "Couldn't reach the verification service. Check your connection and try again.";
  }
  return raw;
}

// --- verdict → rule attribution ----------------------------------------------
// The API returns no structured "which rule" field, so we attribute a BLOCKED
// verdict to specific rules from, in descending confidence: (1) rule numbers the
// explanation names outright, (2) a structured violated-rule signal if one ever
// appears in the payload, (3) a best-effort token-overlap match, labeled as
// inferred. We never assert a rule we cannot justify.

const ATTR_STOPWORDS = new Set([
  "the", "a", "an", "to", "of", "in", "on", "and", "or", "is", "are", "be", "by", "for",
  "with", "that", "this", "it", "as", "at", "from", "into", "not", "no", "you", "your",
  "may", "can", "must", "should", "would", "will", "any", "all", "when", "which", "because",
  "blocked", "allowed", "action", "rule", "rules", "violates", "violated", "violation",
  "reason", "policy", "automated", "reasoning", "constraint",
]);

function attrTokens(s: string): string[] {
  // Keep `.env`, `/tmp`, `0xabc…` intact, but strip boundary punctuation so a
  // trailing period ("transaction.") doesn't defeat a match against the bare word.
  const m = s.toLowerCase().match(/[a-z0-9/._-]{3,}/g);
  if (!m) return [];
  const out: string[] = [];
  for (const raw of m) {
    const t = raw.replace(/^[._/-]+/, "").replace(/[._/-]+$/, "");
    if (t.length >= 3 && !ATTR_STOPWORDS.has(t)) out.push(t);
  }
  return out;
}

/** Rule numbers the explanation names outright, e.g. "violates rule 2". 1-based → 0-based. */
function citedRuleIndices(reason: string, ruleCount: number): number[] {
  const out = new Set<number>();
  const re = /\brule\s*#?\s*(\d+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(reason)) !== null) {
    const n = parseInt(m[1], 10) - 1;
    if (n >= 0 && n < ruleCount) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

const VIOLATED_KEYS = [
  "violated_rules", "violatedRules", "violated", "unsat_core", "unsatCore", "core",
  "failed_rules", "failedRules", "rule_indices", "ruleIndices",
];

/** A structured violated-rule list, if the verdict payload ever carries one. */
function structuredViolated(detail: unknown, ruleCount: number): number[] {
  const found = deepFind<unknown[]>(detail, VIOLATED_KEYS, (v): v is unknown[] => Array.isArray(v) && v.length > 0);
  if (!found) return [];
  const out = new Set<number>();
  const accept = (n: number) => {
    if (n >= 0 && n < ruleCount) out.add(n);                  // already 0-based
    else if (n - 1 >= 0 && n - 1 < ruleCount) out.add(n - 1); // 1-based
  };
  for (const v of found) {
    if (typeof v === "number" && Number.isInteger(v)) accept(v);
    else if (typeof v === "string") {
      const n = parseInt(v, 10);
      if (!Number.isNaN(n)) accept(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Best single rule by token overlap with the explanation; null unless ≥2 terms align. */
function inferredRule(reason: string, ruleTexts: string[]): number | null {
  const reasonTokens = new Set(attrTokens(reason));
  if (reasonTokens.size === 0) return null;
  let best = -1;
  let bestHits = 0;
  let bestScore = 0;
  ruleTexts.forEach((text, i) => {
    const seen = new Set(attrTokens(text));
    if (seen.size === 0) return;
    let hits = 0;
    for (const tok of seen) if (reasonTokens.has(tok)) hits++;
    const score = hits / Math.sqrt(seen.size); // normalize by rule length
    if (hits > bestHits || (hits === bestHits && score > bestScore)) {
      best = i;
      bestHits = hits;
      bestScore = score;
    }
  });
  return bestHits >= 2 && best >= 0 ? best : null;
}

type Attribution = { kind: "asserted" | "inferred"; indices: number[] };

/** Resolve a blocked verdict to the rule(s) it violates, or null if unattributable. */
function attributeVerdict(result: CheckResult, ruleTexts: string[]): Attribution | null {
  if (!result.blocked || ruleTexts.length === 0) return null;
  const reason = [
    typeof result.reason === "string" ? result.reason : "",
    typeof result.detail === "string" ? result.detail : "",
  ].join(" ");
  const asserted = [...new Set([
    ...citedRuleIndices(reason, ruleTexts.length),
    ...structuredViolated(result, ruleTexts.length),
  ])].sort((a, b) => a - b);
  if (asserted.length > 0) return { kind: "asserted", indices: asserted };
  const inferred = inferredRule(reason, ruleTexts);
  return inferred != null ? { kind: "inferred", indices: [inferred] } : null;
}

export default function PolicyDetail({ policy, nickname, isHidden, onNicknameChange, onCheck, onCheckUpdate, onPolicyDetail, onHide, onUnhide }: Props) {
  const [nameDraft, setNameDraft] = useState<string>(nickname ?? "");
  const [editingName, setEditingName] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  const [scenarioFeedback, setScenarioFeedback] = useState<Record<string, "approved" | "rejected" | "saving">>({});
  const [scenarioErr, setScenarioErr] = useState<string | null>(null);
  const [action, setAction] = useState("");
  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<string | null>(null);
  const [screenedOut, setScreenedOut] = useState(false);
  const [lastResult, setLastResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checkUnlistenRef = useRef<(() => void) | null>(null);
  const [showAddScenario, setShowAddScenario] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [annotation, setAnnotation] = useState("");
  const [refining, setRefining] = useState(false);
  const [refineProgress, setRefineProgress] = useState<{ kind: string; text: string }[]>([]);
  const [refineDone, setRefineDone] = useState(false);
  const refineUnlistenRef = useRef<(() => void) | null>(null);

  // Scroll/flash a rule when its verdict-attribution chip is clicked.
  const ruleRefs = useRef<Array<HTMLLIElement | null>>([]);
  const [flashRule, setFlashRule] = useState<number | null>(null);
  const flashTimer = useRef<number | null>(null);
  const jumpToRule = useCallback((i: number) => {
    ruleRefs.current[i]?.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashRule(i);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashRule(null), 1300);
  }, []);
  useEffect(() => () => { if (flashTimer.current) window.clearTimeout(flashTimer.current); }, []);

  useEffect(() => {
    setNameDraft(nickname ?? "");
    setEditingName(false);
  }, [policy.id, nickname]);

  const commitName = () => {
    onNicknameChange(nameDraft);
    setEditingName(false);
  };

  const doHide = useCallback(() => {
    onHide(policy.id);
    setConfirmHide(false);
  }, [policy.id, onHide]);

  function scenarioKey(s: unknown, i: number): string {
    if (s && typeof s === "object") {
      const o = s as Record<string, unknown>;
      const k = o.id ?? o.scenario_id ?? o.scenarioId ?? o.guard_content ?? o.guardContent;
      if (typeof k === "string" && k.length > 0) return k;
    }
    return `idx-${i}`;
  }

  function scenarioContent(s: unknown): string {
    if (typeof s === "string") return s;
    if (s && typeof s === "object") {
      const o = s as Record<string, unknown>;
      for (const k of ["guard_content", "guardContent", "scenario", "content", "action", "text"]) {
        const v = o[k];
        if (typeof v === "string" && v.length > 0) return v;
      }
      return JSON.stringify(s);
    }
    return String(s);
  }

  const submitFeedback = useCallback(async (s: unknown, key: string, approved: boolean, annotationText?: string) => {
    setScenarioErr(null);
    setScenarioFeedback((prev) => ({ ...prev, [key]: "saving" }));
    try {
      const content = scenarioContent(s);
      await api.submitScenarioFeedback(policy.id, content, approved, annotationText);
      setScenarioFeedback((prev) => ({ ...prev, [key]: approved ? "approved" : "rejected" }));
      setRejecting(null);
      setAnnotation("");
    } catch (e) {
      setScenarioErr(String(e));
      setScenarioFeedback((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [policy.id]);

  const startRefine = useCallback(async () => {
    if (refining) return;
    setRefining(true);
    setRefineProgress([]);
    setRefineDone(false);
    setScenarioErr(null);
    const streamId = newStreamId();
    const handle = (ev: SseEvent) => {
      const data = ev.data;
      const summary =
        typeof data === "string"
          ? data
          : data && typeof data === "object"
          ? (() => {
              const o = data as Record<string, unknown>;
              return (o.message as string) || (o.step as string) || JSON.stringify(o);
            })()
          : String(data);
      setRefineProgress((p) => [...p, { kind: ev.event, text: summary }]);
      const k = ev.event.toLowerCase();
      if (k === "done") setRefineDone(true);
      if (k === "error") setScenarioErr(summary);
    };
    try {
      refineUnlistenRef.current = await listenSse("preflight://refine-policy", streamId, handle);
      await api.refinePolicySse(streamId, policy.id);
    } catch (e) {
      setScenarioErr(String(e));
    } finally {
      setRefining(false);
    }
  }, [refining, policy.id]);

  useEffect(() => {
    return () => { refineUnlistenRef.current?.(); checkUnlistenRef.current?.(); };
  }, []);

  const handleScenarioSaved = useCallback((newItem: unknown) => {
    setScenarios((prev) => prev ? [newItem, ...prev] : [newItem]);
    setShowAddScenario(false);
  }, []);

  // Stream `/checkIt` over SSE (the formal verification the hook runs once an
  // action passes the relevance screen) rather than the old buffered call: the
  // verdict comes from the last verdict-bearing frame, we show live progress,
  // and there's no 60s buffer-timeout cliff.
  const streamFormalCheck = useCallback(async () => {
    setError(null);
    setLastResult(null);
    setScreenedOut(false);
    setCheckStatus(null);
    setChecking(true);
    const id = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const label = (policy.policy_text ?? policy.text ?? policy.id).slice(0, 60);
    onCheck({
      id,
      ts: Date.now(),
      policy_id: policy.id,
      policy_label: label,
      action,
      result: "PENDING",
    });

    const streamId = newStreamId();
    let latestVerdict: Record<string, unknown> | null = null;
    let streamError: string | null = null;

    const handle = (ev: SseEvent) => {
      const k = ev.event.toLowerCase();
      if (hasVerdict(ev.data)) latestVerdict = ev.data;
      if (k === "error") {
        streamError = eventSummary(ev.data);
      } else if (!hasVerdict(ev.data)) {
        setCheckStatus(eventSummary(ev.data));
      }
    };

    try {
      checkUnlistenRef.current = await listenSse("preflight://check", streamId, handle);
      await api.checkSse(streamId, policy.id, action);
      // The invoke resolves when the stream closes; give any trailing events a
      // brief window to flush over the IPC before we read the accumulated state.
      for (let i = 0; i < 10 && !latestVerdict && !streamError; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (streamError) throw new Error(streamError);
      if (!latestVerdict) throw new Error("The verification service returned no verdict.");
      const res = deriveVerdict(latestVerdict);
      setLastResult(res);
      const verdict = (res.result as LogEntry["result"]) ?? (res.blocked ? "UNSAT" : "SAT");
      onCheckUpdate(id, {
        result: verdict,
        blocked: res.blocked,
        reason: res.reason,
        proof_id: res.proof_id,
        raw: res,
      });
      // Persist to the shared activity log (parity with the old buffered path).
      try {
        await api.logAppCheck(
          policy.id, action, verdict ?? "", res.reason ?? "",
          typeof res.proof_id === "string" ? res.proof_id : "", !!res.blocked,
        );
      } catch {
        // best-effort; the in-memory log already has the entry
      }
    } catch (e) {
      const msg = humanizeError(e);
      setError(msg);
      onCheckUpdate(id, { result: "ERROR", reason: msg });
    } finally {
      checkUnlistenRef.current?.();
      checkUnlistenRef.current = null;
      setCheckStatus(null);
      setChecking(false);
    }
  }, [policy, action, onCheck, onCheckUpdate]);

  // Mirror the hook's pipeline: screen the action for relevance first (free),
  // and only run formal verification if it's relevant. The hook allows actions
  // the relevance screen rejects without ever verifying them, so testing
  // `/checkIt` directly was producing verdicts the hook would never enforce.
  const runCheck = useCallback(async () => {
    if (!action.trim() || checking) return;
    setError(null);
    setLastResult(null);
    setScreenedOut(false);
    setChecking(true);
    setCheckStatus("Checking relevance…");
    let relevant = true;
    try {
      const r = await api.checkRelevance(policy.id, action);
      relevant = r.should_check !== false;
    } catch {
      // Relevance screen failed; fall through to the formal check rather than
      // leaving the test with no result. (The hook fails closed here, but for
      // an interactive test, running the check is more useful than blocking.)
      relevant = true;
    }
    if (!relevant) {
      onCheck({
        id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        ts: Date.now(),
        policy_id: policy.id,
        policy_label: (policy.policy_text ?? policy.text ?? policy.id).slice(0, 60),
        action,
        result: "SAT",
        blocked: false,
        reason: "Not relevant to this policy (allowed without formal verification).",
      });
      setScreenedOut(true);
      setCheckStatus(null);
      setChecking(false);
      return;
    }
    await streamFormalCheck();
  }, [action, checking, policy, onCheck, streamFormalCheck]);
  const [scenarios, setScenarios] = useState<unknown[] | null>(null);
  const [scenariosErr, setScenariosErr] = useState<string | null>(null);
  const [rulesResp, setRulesResp] = useState<unknown | null>(null);
  const [rulesErr, setRulesErr] = useState<string | null>(null);
  const [rulesLoading, setRulesLoading] = useState(true);
  const { cache: rulesCache } = usePolicyRulesCache();

  useEffect(() => {
    setScenarios(null);
    setScenariosErr(null);
    setRulesResp(null);
    setRulesErr(null);
    setRulesLoading(true);
    let cancelled = false;

    api
      .scenarios(policy.id)
      .then((s) => {
        if (cancelled) return;
        if (Array.isArray(s)) setScenarios(s);
        else if (s && typeof s === "object" && "scenarios" in (s as object))
          setScenarios((s as { scenarios: unknown[] }).scenarios);
        else setScenarios([]);
      })
      .catch((e) => !cancelled && setScenariosErr(String(e)));

    api
      .policyRules(policy.id)
      .then((r) => {
        if (cancelled) return;
        console.log(`[policy/${policy.id}] response`, r);
        setRulesResp(r);
      })
      .catch((e) => !cancelled && setRulesErr(String(e)))
      .finally(() => !cancelled && setRulesLoading(false));

    return () => {
      cancelled = true;
    };
  }, [policy.id]);

  // Heads-up the parent if the list summary already carries policy_text, so the sidebar updates.
  useEffect(() => {
    if (!onPolicyDetail) return;
    if (policy.policy_text || policy.text) return;
    // nothing else to backfill from current detail wiring
  }, [policy, onPolicyDetail]);

  const cachedRaw = rulesCache[policy.id]?.raw;
  const parsedRules = extractParsedRules(rulesResp) ?? extractParsedRules(cachedRaw);
  const smt = extractSmt(rulesResp) ?? extractSmt(cachedRaw);
  const fromCache = !extractParsedRules(rulesResp) && !!extractParsedRules(cachedRaw);
  const rulesNotFound = !!rulesErr && /api error 404/i.test(rulesErr);
  const smtFormatted = smt ? formatSmt(smt) : null;
  const smtTokens = smtFormatted ? highlightSmt(smtFormatted) : null;

  const ruleTexts = useMemo(
    () => (parsedRules ? parsedRules.map(ruleAsText) : []),
    [parsedRules],
  );
  const attribution = useMemo(
    () => (lastResult ? attributeVerdict(lastResult, ruleTexts) : null),
    [lastResult, ruleTexts],
  );
  const violatedSet = useMemo(
    () => new Set(attribution?.kind === "asserted" ? attribution.indices : []),
    [attribution],
  );

  const text = policy.policy_text ?? policy.text ?? `Policy ${policy.id.slice(0, 8)}`;
  const displayName = nickname ?? "";

  return (
    <div className="policy-detail">
      <div className="policy-head">
        {editingName ? (
          <input
            className="name-input"
            autoFocus
            value={nameDraft}
            placeholder="Nickname (local only)"
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitName();
              if (e.key === "Escape") {
                setNameDraft(nickname ?? "");
                setEditingName(false);
              }
            }}
          />
        ) : (
          <h2
            className="policy-name"
            title={displayName ? "Click to rename" : "Click to add a nickname"}
            onClick={() => setEditingName(true)}
          >
            {displayName || <span className="muted">Add a nickname</span>}
            <button className="link" onClick={(e) => { e.stopPropagation(); setEditingName(true); }} style={{ marginLeft: 8, fontSize: 12 }}>
              edit
            </button>
          </h2>
        )}
        <div className="policy-text-line">{text}</div>
        <div className="policy-sub">
          <span>id: <code>{policy.id}</code></span>
          {policy.rule_count != null && <span>{policy.rule_count} rules</span>}
          {policy.created_at && <span>{new Date(policy.created_at).toLocaleString()}</span>}
          <span className="policy-actions">
            {isHidden ? (
              <button className="link" onClick={() => onUnhide(policy.id)} title="Bring this policy back to the visible list">
                Unhide policy
              </button>
            ) : !confirmHide ? (
              <button className="link danger" onClick={() => setConfirmHide(true)} title="Hide locally; the policy stays on the server">
                Hide policy
              </button>
            ) : (
              <>
                <span className="muted">Hide locally?</span>
                <button className="danger" onClick={doHide}>Yes, hide</button>
                <button onClick={() => setConfirmHide(false)}>Cancel</button>
              </>
            )}
          </span>
        </div>
        {isHidden && (
          <div className="muted small" style={{ marginTop: 4 }}>
            This policy is hidden locally. It still exists on your ICME account; the API has no delete endpoint.
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">Test an action</div>
        <textarea
          placeholder="e.g. Send 5 USDC to 0xabc... on Base"
          value={action}
          rows={3}
          onChange={(e) => setAction(e.target.value)}
          disabled={checking}
        />
        <div className="row">
          <button onClick={runCheck} disabled={!action.trim() || checking} className="primary">
            {checking ? "Checking..." : "Check"}
          </button>
          <button onClick={() => setAction("")} disabled={checking || !action}>Clear</button>
        </div>
        {checking && checkStatus && <div className="muted small check-status">{checkStatus}</div>}
        {error && <div className="error inline">{error}</div>}
        {lastResult && (
          <div className={`result ${lastResult.blocked ? "blocked" : "allowed"}`}>
            <div className="result-head">
              <span className="verdict">{lastResult.result ?? (lastResult.blocked ? "UNSAT" : "SAT")}</span>
              <span className="badge">{lastResult.blocked ? "BLOCKED" : "ALLOWED"}</span>
              {lastResult.proof_id && (
                <span className="proof">proof: <code>{String(lastResult.proof_id).slice(0, 12)}…</code></span>
              )}
            </div>
            {lastResult.reason && <div className="reason">{lastResult.reason}</div>}
            {attribution && (
              <div className={`verdict-rules ${attribution.kind}`}>
                <span className="vr-label">
                  {attribution.kind === "asserted"
                    ? (attribution.indices.length > 1 ? "Violated rules" : "Violated rule")
                    : "Most relevant rule"}
                </span>
                {attribution.indices.map((idx) => (
                  <button
                    key={idx}
                    className={`vr-chip ${attribution.kind}`}
                    onClick={() => jumpToRule(idx)}
                    title={attribution.kind === "asserted"
                      ? "Jump to this rule"
                      : "Inferred from the explanation; verify against the rule text"}
                  >
                    Rule {idx + 1}
                  </button>
                ))}
                {attribution.kind === "inferred" && <span className="vr-note">inferred</span>}
              </div>
            )}
          </div>
        )}
        {screenedOut && !lastResult && (
          <div className="result allowed">
            <div className="result-head">
              <span className="badge">ALLOWED</span>
              <span className="muted small" style={{ textTransform: "none", letterSpacing: 0 }}>
                not relevant to policy
              </span>
            </div>
            <div className="reason">
              This action isn’t relevant to the policy, so the hook would allow it without running
              formal verification.
            </div>
            <button className="link" style={{ marginTop: 6 }} onClick={streamFormalCheck} disabled={checking}>
              Run formal check anyway
            </button>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          Rules
          {fromCache && (
            <span className="muted small" style={{ marginLeft: 8, textTransform: "none", letterSpacing: 0 }}>
              cached from compile time
            </span>
          )}
        </div>

        {rulesLoading && !parsedRules && (
          <div aria-label="Loading rules">
            <div className="skeleton skeleton-rule" />
            <div className="skeleton skeleton-rule" style={{ width: "85%" }} />
            <div className="skeleton skeleton-rule" style={{ width: "70%" }} />
          </div>
        )}

        {parsedRules && parsedRules.length > 0 && (
          <ol className="rules-list">
            {parsedRules.map((r, i) => (
              <li
                key={i}
                ref={(el) => { ruleRefs.current[i] = el; }}
                className={`rule-item${violatedSet.has(i) ? " violated" : ""}${flashRule === i ? " flash" : ""}`}
              >
                <span className="rule-num">{i + 1}.</span>
                <span className="rule-text">{ruleAsText(r)}</span>
              </li>
            ))}
          </ol>
        )}

        {smtTokens && (
          <details className="rule-smt" style={{ marginTop: 10 }}>
            <summary>
              <span>SMT formula</span>
              <span className="toggle-label" />
            </summary>
            <pre className="smt">
              <code>
                {smtTokens.map((t, i) => (
                  <span key={i} className={`smt-${t.kind}`}>{t.text}</span>
                ))}
              </code>
            </pre>
          </details>
        )}

        {!rulesLoading && !parsedRules && rulesNotFound && (
          <div className="muted small">
            The Preflight API doesn't expose compiled rules for existing policies.
            {policy.rule_count != null && <> The compiler reported <b>{policy.rule_count}</b> rules. </>}
            Recompile a similar policy to capture and display its rules locally.
          </div>
        )}

        {!rulesLoading && !parsedRules && !rulesNotFound && rulesErr && (
          <div className="error inline">{rulesErr}</div>
        )}

        {!rulesLoading && !parsedRules && !rulesErr && rulesResp != null && (
          <details className="rule-extra" style={{ marginTop: 6 }}>
            <summary>view server response</summary>
            <pre style={{ fontSize: 11, overflow: "auto", maxHeight: 240, background: "var(--panel-2)", padding: 8, borderRadius: 6, marginTop: 6 }}>
              {JSON.stringify(rulesResp, null, 2)}
            </pre>
          </details>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          Scenarios
          <button
            className="link"
            style={{ marginLeft: 8 }}
            onClick={() => setShowAddScenario(true)}
          >
            + add scenario
          </button>
        </div>
        {scenariosErr && <div className="error inline">{scenariosErr}</div>}
        {scenarios === null && !scenariosErr && (
          <div aria-label="Loading scenarios">
            <div className="skeleton skeleton-line" />
            <div className="skeleton skeleton-line" style={{ width: "60%" }} />
          </div>
        )}

        {scenarioErr && <div className="error inline">{scenarioErr}</div>}

        {scenarios && scenarios.length === 0 && (
          <div className="muted small">No scenarios yet.</div>
        )}
        {scenarios && scenarios.length > 0 && (
          <ul className="scenarios">
            {scenarios.map((s, i) => {
              const key = scenarioKey(s, i);
              const content = scenarioContent(s);
              const fb = scenarioFeedback[key];
              const isRejecting = rejecting === key;
              return (
                <li key={key} className={fb ? `fb-${fb}` : ""}>
                  <div className="scenario-content">{content}</div>
                  <div className="scenario-actions">
                    {fb === "approved" && <span className="tag approved">approved</span>}
                    {fb === "rejected" && <span className="tag rejected">rejected</span>}
                    {fb === "saving" && <span className="muted small">saving...</span>}
                    {!fb && !isRejecting && (
                      <>
                        <button onClick={() => submitFeedback(s, key, true)}>Approve</button>
                        <button onClick={() => { setRejecting(key); setAnnotation(""); }}>Reject</button>
                      </>
                    )}
                  </div>
                  {isRejecting && (
                    <div className="reject-form">
                      <input
                        type="text"
                        autoFocus
                        placeholder="Why? e.g. 'rule 1 violated: /tmp is outside research'"
                        value={annotation}
                        onChange={(e) => setAnnotation(e.target.value)}
                      />
                      <button
                        onClick={() => submitFeedback(s, key, false, annotation)}
                        disabled={!annotation.trim()}
                        className="danger"
                      >
                        Submit reject
                      </button>
                      <button onClick={() => { setRejecting(null); setAnnotation(""); }}>Cancel</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="row" style={{ marginTop: 12 }}>
          <button
            onClick={startRefine}
            disabled={refining}
            title="Rebuild this policy using the queued reject feedback"
          >
            {refining ? "Refining..." : refineDone ? "Refine again" : "Refine policy"}
          </button>
          {refineDone && (
            <span className="status success" style={{ padding: "6px 10px", fontSize: 12 }}>
              Refined. Click a policy to reload.
            </span>
          )}
        </div>
        {refineProgress.length > 0 && (
          <div className="card progress" style={{ marginTop: 8 }}>
            <div className="card-title">Refinement progress</div>
            <ul>
              {refineProgress.map((p, i) => (
                <li key={i}>
                  <span className={`tag ${p.kind.toLowerCase()}`}>{p.kind}</span>
                  <span className="msg">{p.text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {showAddScenario && (
        <AddScenarioModal
          policyId={policy.id}
          onClose={() => setShowAddScenario(false)}
          onSaved={handleScenarioSaved}
        />
      )}
    </div>
  );
}
