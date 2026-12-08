/**
 * AI assistants that send visitors to websites, and how to recognise them from a referrer host or a utm_source.
 * ChatGPT adds utm_source=chatgpt.com to the links it shows; the others usually only leave a referrer.
 * Shared by channel classification, the GA4 sync and the AI visibility panels. No imports, so anything can use it.
 */

export type AiAssistant = { key: string; label: string; domains: string[]; names: string[] };

export const AI_ASSISTANTS: AiAssistant[] = [
  { key: "chatgpt", label: "ChatGPT", domains: ["chatgpt.com", "chat.openai.com", "openai.com"], names: ["chatgpt", "openai"] },
  { key: "perplexity", label: "Perplexity", domains: ["perplexity.ai"], names: ["perplexity"] },
  { key: "gemini", label: "Gemini", domains: ["gemini.google.com", "bard.google.com"], names: ["gemini", "bard"] },
  { key: "copilot", label: "Microsoft Copilot", domains: ["copilot.microsoft.com", "copilot.cloud.microsoft", "copilot.com"], names: ["copilot"] },
  { key: "claude", label: "Claude", domains: ["claude.ai"], names: ["claude"] },
  { key: "meta_ai", label: "Meta AI", domains: ["meta.ai"], names: ["metaai"] },
  { key: "grok", label: "Grok", domains: ["grok.com"], names: ["grok"] },
  { key: "deepseek", label: "DeepSeek", domains: ["deepseek.com"], names: ["deepseek"] },
  { key: "mistral", label: "Mistral Le Chat", domains: ["chat.mistral.ai"], names: ["mistral"] },
  { key: "you", label: "You.com", domains: ["you.com"], names: [] },
];

export const AI_LABELS: Record<string, string> = Object.fromEntries(AI_ASSISTANTS.map((a) => [a.key, a.label]));
export const aiLabel = (key: string) => AI_LABELS[key] ?? "Other AI assistant";

/** "https://www.chatgpt.com/c/abc" | "chatgpt.com" | "ChatGPT" -> "chatgpt.com" | "chatgpt" */
function bare(v: string) {
  return v.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
}

/** Which AI assistant a referrer host, URL or utm_source points to, or null. */
export function aiAssistant(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = bare(value);
  if (!v) return null;
  for (const a of AI_ASSISTANTS) {
    if (a.domains.some((d) => v === d || v.endsWith(`.${d}`))) return a.key;
    if (a.names.includes(v.replace(/[\s_.-]/g, ""))) return a.key;
  }
  return null;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * RE2/POSIX-compatible pattern for GA4's sessionSource (and Postgres ~), matching what aiAssistant() matches.
 * GA4 reports sources as bare hosts ("chatgpt.com") or utm_source values ("chatgpt.com", "perplexity").
 */
export function aiSourcePattern() {
  const hosts = AI_ASSISTANTS.flatMap((a) => a.domains).map(esc).join("|");
  const names = AI_ASSISTANTS.flatMap((a) => a.names).map(esc).join("|");
  return `^(https?://)?(www\\.)?([a-z0-9-]+\\.)*(${hosts})(/.*)?$|^(${names})$`;
}
