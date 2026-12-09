/**
 * The Autonomy system posts to GitHub as the owner's account, so authorship
 * can't tell its posts from the owner's. Every issue or PR body and comment it
 * writes therefore starts with 🤖 and carries a hidden marker. Anything
 * without the marker is the owner's.
 */

export const AGENT_PREFIX = "🤖";
export const AGENT_MARKER = "<!-- autonomy-system -->";

/** Mark text as written by the Autonomy system (idempotent). */
export function agentBody(text: string): string {
  if (isAgentWritten(text)) return text;
  const body = text.trimStart().startsWith(AGENT_PREFIX) ? text.trimStart() : `${AGENT_PREFIX} ${text.trimStart()}`;
  return `${body.trimEnd()}\n\n${AGENT_MARKER}\n`;
}

/** Whether a body or comment was written by the Autonomy system. */
export function isAgentWritten(text: string | null | undefined): boolean {
  return (text ?? "").includes(AGENT_MARKER);
}
