// Shared helpers for pulling compiled rules / SMT out of a policy-rules API
// response (or a compile-time cache entry). Used by the policy detail panel and
// the sidebar's inline rule expansion so the two never drift.

const PARSED_KEYS = ["rules_parsed", "rulesParsed", "parsed_rules", "parsedRules"];
const SMT_KEYS = ["smt", "smtlib", "smt_lib", "smtLib", "compiled", "smt_content"];

export function deepFind<T>(detail: unknown, keys: string[], pred: (v: unknown) => v is T): T | null {
  if (!detail || typeof detail !== "object") return null;
  const stack: unknown[] = [detail];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (Array.isArray(cur)) {
      for (const v of cur) stack.push(v);
      continue;
    }
    const obj = cur as Record<string, unknown>;
    for (const k of keys) {
      if (k in obj && pred(obj[k])) return obj[k] as T;
    }
    for (const v of Object.values(obj)) stack.push(v);
  }
  return null;
}

export function ruleAsText(r: unknown): string {
  let raw: string;
  if (typeof r === "string") {
    raw = r;
  } else if (r && typeof r === "object") {
    const o = r as Record<string, unknown>;
    raw = "";
    for (const k of ["text", "description", "natural_language", "naturalLanguage", "english", "rule", "content"]) {
      const v = o[k];
      if (typeof v === "string" && v.length > 0) { raw = v; break; }
    }
    if (!raw) raw = JSON.stringify(r);
  } else {
    raw = String(r);
  }
  // Strip API-provided "Rule N:" / "Rule N -" prefixes; we render our own numbering.
  return raw.replace(/^\s*rule\s*\d+\s*[:.\-)]?\s*/i, "").trim();
}

export function extractParsedRules(detail: unknown): unknown[] | null {
  return deepFind<unknown[]>(detail, PARSED_KEYS, (v): v is unknown[] => Array.isArray(v) && v.length > 0);
}

export function extractSmt(detail: unknown): string | null {
  return deepFind<string>(detail, SMT_KEYS, (v): v is string => typeof v === "string" && v.length > 0);
}
