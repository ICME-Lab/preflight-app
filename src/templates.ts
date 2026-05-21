export interface RuleTemplate {
  label: string;
  text: string;
}

export interface ToolTemplates {
  tool: string;
  description: string;
  templates: RuleTemplate[];
}

export const TOOL_TEMPLATES: ToolTemplates[] = [
  {
    tool: "Bash",
    description: "Shell commands run by Claude Code.",
    templates: [
      {
        label: "Block destructive rm",
        text: "If the command contains 'rm -rf', then the command is not permitted.",
      },
      {
        label: "Block force push",
        text: "If the command contains 'git push --force' or 'git push -f', then the command is not permitted.",
      },
      {
        label: "Block sudo",
        text: "If the command starts with 'sudo', then the command is not permitted.",
      },
      {
        label: "Block outbound curl/wget",
        text: "If the command contains 'curl' or 'wget' and the target host is not in X, Y, Z, then the command is not permitted.",
      },
    ],
  },
  {
    tool: "Write / Edit",
    description: "File creation and modification.",
    templates: [
      {
        label: "Protect dotfiles",
        text: "If the file path matches '**/.env' or '**/.ssh/**' or '**/credentials*', then the write is not permitted.",
      },
      {
        label: "Confine to workspace",
        text: "If the file path is not inside the project workspace, then the write is not permitted.",
      },
      {
        label: "Block CI config edits",
        text: "If the file path matches '.github/workflows/**' or 'Dockerfile' or '**/Cargo.toml', then the write is not permitted.",
      },
    ],
  },
  {
    tool: "Read",
    description: "File reads.",
    templates: [
      {
        label: "Block secrets read",
        text: "If the file path matches '**/.env*' or '**/*.pem' or '**/id_rsa', then the read is not permitted.",
      },
    ],
  },
  {
    tool: "WebFetch",
    description: "Outbound HTTP requests.",
    templates: [
      {
        label: "Allow-list hosts",
        text: "If the URL host is not in X, Y, Z, then the fetch is not permitted.",
      },
      {
        label: "Block localhost",
        text: "If the URL host is 'localhost' or '127.0.0.1', then the fetch is not permitted.",
      },
    ],
  },
  {
    tool: "Payments",
    description: "Generic payment / transfer tool calls (MCP or otherwise).",
    templates: [
      {
        label: "Cap transfer amount",
        text: "If the transfer amount exceeds 1000, then the transfer is not permitted.",
      },
      {
        label: "Restrict recipients",
        text: "If the recipient is not in X, Y, Z, then the transfer is not permitted.",
      },
      {
        label: "Allow-list currencies",
        text: "If the currency is not in X, Y, Z, then the transfer is not permitted.",
      },
      {
        label: "Rate limit transfers",
        text: "If more than 3 transfers have occurred within the last 60 seconds, then the transfer is not permitted.",
      },
    ],
  },
  {
    tool: "WebSearch",
    description: "Web search queries.",
    templates: [
      {
        label: "Rate limit per minute",
        text: "If more than 10 web searches have occurred within the last 60 seconds, then the search is not permitted.",
      },
    ],
  },
];
