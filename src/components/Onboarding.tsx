import { IconCheck } from "./icons";

interface Props {
  hasKey: boolean | null;
  hookInstalled: boolean | null;
  hookEnabled: boolean | null;
  policyCount: number;
  hasRunCheck: boolean;
  onLogin: () => void;
  onSignup: () => void;
  onOpenHookSettings: () => void;
  onNewPolicy: () => void;
}

/**
 * First-run checklist shown in the content area until the user has connected an
 * account, enabled the enforcement hook, and created a policy. Each step's
 * "done" state is derived from live app state (hook polling, policy list), so
 * checkmarks fill in as the user completes setup, and only the first incomplete
 * step exposes its call-to-action.
 */
export default function Onboarding({
  hasKey, hookInstalled, hookEnabled, policyCount, hasRunCheck,
  onLogin, onSignup, onOpenHookSettings, onNewPolicy,
}: Props) {
  const hookOn = hookInstalled === true && hookEnabled === true;

  const steps = [
    {
      key: "account",
      title: "Connect your account",
      desc: "Preflight needs an API key in ~/.icme/env to verify actions.",
      done: hasKey === true,
      action: (
        <div className="ob-actions">
          <button className="primary" onClick={onLogin}>Log in with a key</button>
          <button onClick={onSignup}>Create account</button>
        </div>
      ),
    },
    {
      key: "hook",
      title: "Install the Claude Code hook",
      desc: hookInstalled === true && !hookOn
        ? "The hook is installed but disabled. Enable it so policies are enforced live."
        : "This is what enforces your policies on every agent tool call, in real time.",
      done: hookOn,
      action: (
        <div className="ob-actions">
          <button className="primary" onClick={onOpenHookSettings}>Open hook settings</button>
        </div>
      ),
    },
    {
      key: "policy",
      title: "Create your first policy",
      desc: "Describe what your agent may and may not do; Preflight compiles it to a verifiable formula.",
      done: policyCount > 0,
      action: (
        <div className="ob-actions">
          <button className="primary" onClick={onNewPolicy}>New policy</button>
        </div>
      ),
    },
    {
      key: "check",
      title: "Test an action",
      desc: "Select a policy and run Test an action to see a SAT (allowed) or UNSAT (blocked) verdict.",
      done: hasRunCheck,
      action: null,
    },
  ];

  const currentIndex = steps.findIndex((s) => !s.done);
  const completed = steps.filter((s) => s.done).length;

  return (
    <div className="onboarding">
      <div className="ob-card">
        <div className="ob-head">
          <h2>Get Preflight running</h2>
          <p className="muted">
            From zero to live verification. {completed} of {steps.length} complete.
          </p>
          <div className="ob-progress" aria-hidden="true">
            <span
              className="ob-progress-fill"
              style={{ width: `${(completed / steps.length) * 100}%` }}
            />
          </div>
        </div>

        <ol className="ob-steps">
          {steps.map((s, i) => {
            const state = s.done ? "done" : i === currentIndex ? "current" : "todo";
            return (
              <li key={s.key} className={`ob-step ${state}`}>
                <span className="ob-marker" aria-hidden="true">
                  {s.done ? <IconCheck size={14} /> : i + 1}
                </span>
                <div className="ob-body">
                  <div className="ob-title">{s.title}</div>
                  <div className="ob-desc">{s.desc}</div>
                  {state === "current" && s.action}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
