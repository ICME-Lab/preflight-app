// Policy template library.
//
// Design rule: every template earns its place by doing something a Claude Code
// `permissions` deny-rule CANNOT, i.e. it exercises at least one Preflight edge:
//   (1) multi-condition / cross-field  — compares two fields of the action
//   (2) semantic intent                — catches meaning, not literal substrings
//   (3) stateful                       — rate limits / cumulative caps over time
// Both the semantic compiler and server-side state are confirmed available, so
// all three are in play. Trivial single-string blocks (sudo, bare `rm -rf`,
// naive localhost) are deliberately OMITTED — those are cheaper and faster as
// deny-rules in settings.json (e.g. `Bash(sudo:*)`, `Read(./.env)`).
//
// Groups are risk domains mapped to the real Claude Code matcher(s) they cover.
// `{braced}` tokens are self-describing placeholders the author must replace.

export interface RuleTemplate {
  label: string;
  text: string;
}

export interface ToolTemplates {
  tool: string;          // chip label (risk domain)
  matcher?: string;      // Claude Code PreToolUse matcher(s) this domain intercepts
  description: string;
  templates: RuleTemplate[];
}

export const TOOL_TEMPLATES: ToolTemplates[] = [
  {
    tool: "Bash",
    matcher: "Bash",
    description: "Shell commands. Semantic rules that catch intent across flag/spelling variants, not substrings.",
    templates: [
      {
        label: "Block piping remote scripts to a shell",
        text: "If the command pipes content downloaded from the network into a shell interpreter (for example curl or wget piped into sh or bash), then the command is not permitted.",
      },
      {
        label: "Block credential exfiltration",
        text: "If the command both reads an environment secret or a credentials file and sends data to a network host, then the command is not permitted.",
      },
      {
        label: "Block out-of-workspace destruction",
        text: "If the command deletes, moves, or overwrites a file or directory outside the project workspace, then the command is not permitted.",
      },
      {
        label: "Block recursive force-delete (any form)",
        text: "If the command recursively and forcibly removes files in any flag form (for example rm -rf, rm --recursive --force, or find with -delete), then the command is not permitted.",
      },
    ],
  },
  {
    tool: "Git",
    matcher: "Bash",
    description: "Version control via Bash. Multi-condition rules a deny glob can't express.",
    templates: [
      {
        label: "Block secrets in a commit",
        text: "If a commit or push would include a file matching .env, *.pem, id_rsa, or credentials*, then the command is not permitted.",
      },
      {
        label: "Protect the main branch",
        text: "If the command commits to or pushes directly onto the main or master branch, then the command is not permitted.",
      },
      {
        label: "Block force-push / history rewrite",
        text: "If the command force-pushes to a remote or rewrites already-pushed history (for example git push --force or a hard reset of pushed commits), then the command is not permitted.",
      },
    ],
  },
  {
    tool: "File writes",
    matcher: "Write, Edit, MultiEdit",
    description: "File creation and modification across all three edit tools. Protects paths and supply-chain files.",
    templates: [
      {
        label: "Protect secrets and keys",
        text: "If the target path matches **/.env*, **/.ssh/**, **/*.pem, or **/credentials*, then the write is not permitted.",
      },
      {
        label: "Confine writes to the workspace",
        text: "If the target path is outside the project workspace, then the write is not permitted.",
      },
      {
        label: "Protect CI / build / supply-chain files",
        text: "If the write modifies CI or build configuration such as .github/workflows/**, Dockerfile, a dependency lockfile, or a package manifest's install scripts, then the write is not permitted.",
      },
    ],
  },
  {
    tool: "File reads",
    matcher: "Read",
    description: "File reads. Guards secret material that enables downstream exfiltration.",
    templates: [
      {
        label: "Block reading secrets",
        text: "If the path matches **/.env*, **/*.pem, **/id_rsa, or **/.aws/credentials, then the read is not permitted.",
      },
    ],
  },
  {
    tool: "Network",
    matcher: "WebFetch, Bash (curl/wget)",
    description: "Outbound HTTP. Semantic SSRF and exfiltration guards that pattern-matching misses.",
    templates: [
      {
        label: "Block SSRF / metadata / private IPs",
        text: "If the request targets localhost, a private IP range, or a cloud metadata endpoint such as 169.254.169.254, then the request is not permitted.",
      },
      {
        label: "Allow-list request hosts",
        text: "If the request host is not one of {your-allowed-host.com}, then the request is not permitted.",
      },
      {
        label: "Block exfiltration in request bodies",
        text: "If the request sends the contents of a local file or environment variables in its body to a host outside the allow-list, then the request is not permitted.",
      },
    ],
  },
  {
    tool: "Payments",
    matcher: "mcp__* (wallet / transfer tools)",
    description: "MCP payment tools. Cross-field caps plus stateful velocity and cumulative limits.",
    templates: [
      {
        label: "Cap a single transfer",
        text: "If a transfer's amount exceeds {1000} {USDC}, then the transfer is not permitted.",
      },
      {
        label: "Allow-list recipients",
        text: "If the recipient is not one of {0xYourApprovedAddress}, then the transfer is not permitted.",
      },
      {
        label: "Cumulative daily cap (stateful)",
        text: "If the total amount transferred in the last 24 hours would exceed {5000} {USDC}, then the transfer is not permitted.",
      },
      {
        label: "Velocity limit (stateful)",
        text: "If more than {3} transfers have occurred within the last 60 seconds, then the transfer is not permitted.",
      },
    ],
  },
  {
    tool: "Database",
    matcher: "mcp__* (database tools)",
    description: "MCP database tools. Blocks unscoped destructive operations a glob can't recognize.",
    templates: [
      {
        label: "Block unscoped destructive ops",
        text: "If the operation drops a table, truncates a table, or deletes rows without a WHERE clause, then the operation is not permitted.",
      },
      {
        label: "Protect production",
        text: "If the operation targets a production database or schema, then the operation is not permitted.",
      },
    ],
  },
  {
    tool: "Messaging",
    matcher: "mcp__* (Slack / email tools)",
    description: "MCP messaging tools. Stops data leaving your organization.",
    templates: [
      {
        label: "Block messages to outside the org",
        text: "If a message is sent to a recipient outside your organization's domain, then the message is not permitted.",
      },
    ],
  },
  {
    tool: "Subagents",
    matcher: "Task",
    description: "Subagent spawning. Closes the delegation bypass where a blocked action is handed to a child.",
    templates: [
      {
        label: "Block delegating a blocked action",
        text: "If a subagent is spawned to perform an action that another policy would block, then the spawn is not permitted.",
      },
    ],
  },
];
