// What a webhook carries, written the way the receiver expects it. A plain JSON summary suits a service you wrote; Slack's incoming webhooks want a message with blocks, and a Teams
// workflow webhook wants an Adaptive Card in an attachment. The same short message — a title, a sentence, a few facts — is laid out for each; nothing but that message goes out.

export type WebhookFormat = "generic" | "slack" | "teams";

export const WEBHOOK_FORMATS: { value: WebhookFormat; label: string }[] = [
  { value: "generic", label: "JSON summary" },
  { value: "slack", label: "Slack message" },
  { value: "teams", label: "Microsoft Teams card" },
];

export interface WebhookMessage {
  title: string;
  /** One sentence: what happened. */
  text: string;
  /** Something needs a look (a failure, a held run, a warning) as opposed to simply finished. */
  problem: boolean;
  /** Short label–value pairs shown under the text ("Pipeline" – "Nightly refresh"). */
  facts?: [string, string][];
}

const slackEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The body to POST: the generic payload as it is, or the message laid out for Slack or Teams. */
export function webhookBody(message: WebhookMessage, generic: object, format: WebhookFormat | undefined): object {
  if (format === "slack") {
    const icon = message.problem ? ":warning:" : ":white_check_mark:";
    return {
      text: `${icon} ${message.title}: ${message.text}`,
      blocks: [
        { type: "header", text: { type: "plain_text", text: `${message.problem ? "⚠️ " : "✅ "}${message.title}`.slice(0, 150), emoji: true } },
        { type: "section", text: { type: "mrkdwn", text: slackEscape(message.text) } },
        ...(message.facts?.length ? [{ type: "section", fields: message.facts.map(([k, v]) => ({ type: "mrkdwn", text: `*${slackEscape(k)}*\n${slackEscape(v)}` })) }] : []),
      ],
    };
  }
  if (format === "teams") {
    return {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.4",
            body: [
              { type: "TextBlock", text: message.title, weight: "Bolder", size: "Medium", color: message.problem ? "Attention" : "Good", wrap: true },
              { type: "TextBlock", text: message.text, wrap: true },
              ...(message.facts?.length ? [{ type: "FactSet", facts: message.facts.map(([title, value]) => ({ title, value })) }] : []),
            ],
          },
        },
      ],
    };
  }
  return generic;
}
