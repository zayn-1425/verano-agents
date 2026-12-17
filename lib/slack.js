import crypto from "node:crypto";

const token = () => process.env.SLACK_BOT_TOKEN;

async function slackApi(method, body) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json();
  if (!data.ok) console.error(`[slack] ${method} failed:`, data.error);
  return data;
}

/** Post to a channel or DM channel id. */
export const post = (channel, text) => slackApi("chat.postMessage", { channel, text, unfurl_links: false });

/** DM a Slack user by user id (opens the DM if needed). */
export async function dm(userId, text) {
  const open = await slackApi("conversations.open", { users: userId });
  if (!open.ok) return open;
  return post(open.channel.id, text);
}

/**
 * Checks Slack's request signature so only Slack can call the events endpoint.
 * https://api.slack.com/authentication/verifying-requests-from-slack
 */
export function verifySlack(headers, rawBody) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  const ts = headers.get("x-slack-request-timestamp");
  const sig = headers.get("x-slack-signature");
  if (!secret || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 60 * 5) return false; // replay protection
  const mine = "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${rawBody}`).digest("hex");
  const a = Buffer.from(mine);
  const b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
