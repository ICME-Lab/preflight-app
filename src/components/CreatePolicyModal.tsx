import { useEffect, useMemo, useRef, useState } from "react";
import { api, listenSse, newStreamId } from "../tauri";
import type { SseEvent } from "../types";
import { extractPolicyId, usePolicyRulesCache } from "../hooks/usePolicyRulesCache";
import { TOOL_TEMPLATES } from "../templates";

interface Props {
  onClose: () => void;
  onCreated: () => void;
}

interface ProgressLine {
  kind: string;
  text: string;
}

const AUTO_CLOSE_MS = 1200;

/**
 * Split pasted policy text into individual rules: one per line, with leading
 * list markers ("1.", "2)", "- ", "•") stripped and blank lines dropped. Lets a
 * user paste a whole existing numbered policy and have it fan out into boxes.
 */
function parsePolicyText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:\d+[.):\-]|[-*•])\s*/, "").trim())
    .filter((line) => line.length > 0);
}

export default function CreatePolicyModal({ onClose, onCreated }: Props) {
  const [rules, setRules] = useState<string[]>([""]);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<ProgressLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [selectedTool, setSelectedTool] = useState<string>(TOOL_TEMPLATES[0]?.tool ?? "");
  const { save: cacheRules } = usePolicyRulesCache();
  const unlistenRef = useRef<(() => void) | null>(null);
  const closeTimer = useRef<number | null>(null);

  const activeGroup = useMemo(
    () => TOOL_TEMPLATES.find((g) => g.tool === selectedTool) ?? TOOL_TEMPLATES[0],
    [selectedTool],
  );

  const updateRule = (i: number, value: string) => {
    setRules((prev) => prev.map((r, idx) => (idx === i ? value : r)));
  };
  const addRule = () => setRules((prev) => [...prev, ""]);
  const removeRule = (i: number) => {
    setRules((prev) => (prev.length === 1 ? prev : prev.filter((_, idx) => idx !== i)));
  };
  const insertTemplate = (text: string) => {
    setRules((prev) => {
      if (prev.length === 1 && prev[0].trim() === "") return [text];
      return [...prev, text];
    });
  };

  const composedText = rules
    .map((r) => r.trim())
    .filter((r) => r.length > 0)
    .map((r, i) => {
      const stripped = r.replace(/^\s*\d+[.):\-]\s*/, "");
      return `${i + 1}. ${stripped}`;
    })
    .join("\n");
  const hasAnyRule = composedText.length > 0;

  // Unfilled template placeholders, e.g. {your-allowed-host.com}. Compiling costs
  // ~$3, so block submit until these are replaced rather than compiling literal braces.
  const placeholders = useMemo(() => {
    const m = composedText.match(/\{[^}]+\}/g);
    return m ? [...new Set(m)] : [];
  }, [composedText]);
  const hasPlaceholders = placeholders.length > 0;

  useEffect(() => {
    return () => {
      unlistenRef.current?.();
      if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    };
  }, []);

  // When the SSE stream signals done, briefly show success then auto-close + refresh.
  useEffect(() => {
    if (!done) return;
    closeTimer.current = window.setTimeout(() => {
      onCreated();
    }, AUTO_CLOSE_MS);
    return () => {
      if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    };
  }, [done, onCreated]);

  const submit = async () => {
    if (!hasAnyRule || hasPlaceholders || submitting) return;
    setSubmitting(true);
    setProgress([]);
    setError(null);
    setDone(false);

    const streamId = newStreamId();
    // The make-rules stream sends progress, success, AND failure all as `message`
    // frames (it does not use `done`/`error` event names), so we can't key off the
    // event type. Accumulate state and resolve once the stream closes: a captured
    // policy id means success; an error payload with no id means failure.
    let lastPolicyId: string | null = null;
    let lastMessage = "";
    let sawDone = false;
    let sawError = false;

    const looksLikeError = (s: string, data: unknown): boolean => {
      if (/^\s*error\b/i.test(s)) return true;
      if (data && typeof data === "object") {
        const o = data as Record<string, unknown>;
        if (typeof o.error === "string" && o.error.length > 0) return true;
        if (typeof o.status === "string" && /error|fail/i.test(o.status)) return true;
      }
      return false;
    };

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
      setProgress((p) => [...p, { kind: ev.event, text: summary }]);

      const k = ev.event.toLowerCase();
      const pid = extractPolicyId(data);
      if (pid) { lastPolicyId = pid; cacheRules(pid, data); }
      if (summary && summary !== "[object Object]") lastMessage = summary;
      if (k === "done") sawDone = true;
      if (k === "error" || looksLikeError(summary, data)) sawError = true;
    };

    try {
      unlistenRef.current = await listenSse("preflight://make-rules", streamId, handle);
      await api.makeRulesSse(streamId, composedText);
      // Stream closed: resolve the outcome from what we accumulated.
      console.log("[makeRules] resolved", { lastPolicyId, sawDone, sawError, lastMessage });
      if ((sawDone || lastPolicyId) && !sawError) {
        setDone(true);
      } else if (lastPolicyId && sawError) {
        setError(`Compiled with an error: ${lastMessage}. The policy may be incomplete.`);
      } else {
        setError(
          sawError && lastMessage && lastMessage.toLowerCase() !== "error"
            ? `Compilation failed: ${lastMessage}`
            : "Compilation failed: the service returned an error and produced no policy. Rephrase the rule as a described condition (avoid raw glob patterns like **/…/**) and try again.",
        );
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={done ? undefined : onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>New policy</h3>
          {!done && <button className="link" onClick={onClose}>close</button>}
        </div>

        <p className="muted">
          Plain English. Preflight will compile it to formal logic. Costs 300 credits (≈ $3.00).
        </p>

        <div className="card" style={{ marginBottom: 8 }}>
          <div className="card-title">How to write a policy</div>
          <ul className="policy-tips">
            <li>One rule per box. We'll number them when we submit.</li>
            <li>Each rule has <b>exactly one condition</b> and <b>exactly one outcome</b>.</li>
            <li>Use "if ..., then ... is permitted/not permitted" phrasing.</li>
            <li>Have a policy already? Paste the whole numbered list into a rule box and we'll split it into separate rules.</li>
          </ul>
          <details>
            <summary className="muted small">example</summary>
            <pre className="policy-example">{`1. If the transfer amount exceeds 1000 USDC, then the transfer is not permitted.
2. If the recipient address is not in the approved registry, then the transfer is not permitted.
3. If more than 3 transfers have occurred within the last 60 seconds, then the transfer is not permitted.`}</pre>
          </details>
        </div>

        {!done && activeGroup && (
          <div className="card" style={{ marginBottom: 8 }}>
            <div className="card-title">Start from a template</div>
            <div className="template-picker">
              <div className="template-tools">
                {TOOL_TEMPLATES.map((g) => (
                  <button
                    key={g.tool}
                    className={`tool-chip${g.tool === selectedTool ? " active" : ""}`}
                    onClick={() => setSelectedTool(g.tool)}
                    disabled={submitting}
                    type="button"
                  >
                    {g.tool}
                  </button>
                ))}
              </div>
              <div className="muted small" style={{ margin: "4px 0 6px" }}>
                {activeGroup.description}
              </div>
              <ul className="template-list">
                {activeGroup.templates.map((t, i) => (
                  <li key={i}>
                    <button
                      className="link"
                      onClick={() => insertTemplate(t.text)}
                      disabled={submitting}
                      type="button"
                      title={t.text}
                    >
                      + {t.label}
                    </button>
                    <code className="template-preview">{t.text}</code>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        <div className="rules-input">
          {rules.map((r, i) => (
            <div key={i} className="rule-input">
              <span className="rule-num">{i + 1}.</span>
              <textarea
                placeholder={`If ..., then ... is not permitted.`}
                rows={2}
                value={r}
                onChange={(e) => updateRule(i, e.target.value)}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text");
                  if (!text || !/\r?\n/.test(text)) return; // single line: normal paste
                  const parsed = parsePolicyText(text);
                  if (parsed.length <= 1) return;
                  e.preventDefault();
                  setRules((prev) => {
                    const next = [...prev];
                    next.splice(i, 1, ...parsed);
                    return next;
                  });
                }}
                disabled={submitting || done}
              />
              {rules.length > 1 && !done && (
                <button
                  className="link rule-remove"
                  onClick={() => removeRule(i)}
                  disabled={submitting}
                  title="Remove this rule"
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {!done && (
            <button
              className="link add-rule"
              onClick={addRule}
              disabled={submitting}
            >
              + add rule
            </button>
          )}
        </div>

        <div className="row">
          <button className="primary" onClick={submit} disabled={!hasAnyRule || hasPlaceholders || submitting || done}>
            {done ? "Done" : submitting ? "Compiling..." : "Compile policy"}
          </button>
        </div>

        {hasPlaceholders && !done && (
          <div className="error inline">
            Replace the placeholder{placeholders.length > 1 ? "s" : ""} {placeholders.join(", ")} with real values before compiling.
          </div>
        )}

        {error && <div className="error inline">{error}</div>}

        {done && (
          <div className="status success" style={{ marginTop: 10 }}>
            Policy compiled. Refreshing your policies...
          </div>
        )}

        {progress.length > 0 && (
          <div className="card progress">
            <div className="card-title">Compilation</div>
            <ul>
              {progress.map((p, i) => (
                <li key={i}>
                  <span className={`tag ${p.kind.toLowerCase()}`}>{p.kind}</span>
                  <span className="msg">{p.text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
