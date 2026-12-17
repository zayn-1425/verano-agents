import { waitUntil } from "@vercel/functions";
import { verifySlack, post } from "../../lib/slack.js";
import { chatWithTools } from "../../lib/grok.js";
import { MENTOR } from "../../lib/prompts.js";
import { findFiles, fileDetail, openFileIssues, pipelineSnapshot } from "../../lib/deals.js";
import { logRun } from "../../lib/runs.js";
import { underwrite, formatUw, submitViaPortal } from "../../lib/underwrite.js";
import { isAudio, transcribeSlackFile } from "../../lib/voice.js";
import { json } from "../../lib/http.js";

/**
 * MENTOR: Zayn DMs the Slack bot; Grok answers using read-only portal lookups.
 * Slack needs a reply within 3 seconds, so we acknowledge first and answer in the background.
 * Only Zayn's Slack user id gets answers. Everyone else is ignored.
 */

const TOOLS = [
  { type: "function", function: { name: "find_deal", description: "Search portal deals by business or contact name (partial names OK).", parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
  { type: "function", function: { name: "get_deal", description: "Full status of one deal: stage, rep, lender, amounts, missing docs, open checklist, last notes.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "pipeline_snapshot", description: "Stage moves in the last 24h and files stuck 3+ days.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "open_file_issues", description: "Every open funding file with missing docs, missing info, no rep, two reps or no activity.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "underwrite_deal", description: "Run the Underwriter on one deal: verdict, numbers, flags, missing items, best lenders (with their ids). Use when Zayn says underwrite / look at / UW a file.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } },
  { type: "function", function: { name: "submit_deal", description: "Send a deal to lenders through the portal's Send-to-lender. ONLY call this when Zayn explicitly says to send/submit it in this message, and only with lender ids from underwrite_deal.", parameters: { type: "object", properties: { id: { type: "string" }, lender_ids: { type: "array", items: { type: "string" } } }, required: ["id", "lender_ids"] } } },
];

const HANDLERS = {
  find_deal: ({ name }) => findFiles(name),
  get_deal: ({ id }) => fileDetail(id),
  pipeline_snapshot: () => pipelineSnapshot(),
  open_file_issues: async () => (await openFileIssues()).map(({ business, stage, product, rep_name, issues, owner }) => ({ business, stage, product, rep_name, issues, owner })),
  underwrite_deal: async ({ id }) => {
    const startedAt = new Date();
    const uw = await underwrite(id);
    if (!uw) return { error: "deal not found" };
    await logRun({ agent: "underwriter", startedAt, model: uw.model, tokensIn: uw.tokensIn, tokensOut: uw.tokensOut, notes: `file:${id} ${uw.result.verdict} (asked by Zayn)` });
    return { summary: formatUw(uw.pkg, uw.result), lenders: uw.result.lenders };
  },
  submit_deal: async ({ id, lender_ids }) => {
    const startedAt = new Date();
    const out = await submitViaPortal(id, lender_ids);
    await logRun({ agent: "underwriter", startedAt, result: "submitted", notes: `file:${id} submitted by Zayn via Mentor` });
    return out;
  },
};

async function answer(event) {
  const startedAt = new Date();
  try {
    const r = await chatWithTools({
      messages: [{ role: "system", content: MENTOR }, { role: "user", content: event.text || "" }],
      tools: TOOLS,
      handlers: HANDLERS,
    });
    await post(event.channel, r.text || "Got it.");
    await logRun({ agent: "mentor", startedAt, model: r.model, tokensIn: r.tokensIn, tokensOut: r.tokensOut });
  } catch (e) {
    console.error("[mentor]", e);
    await post(event.channel, "I hit an error on that one. Alex can check the logs.");
    await logRun({ agent: "mentor", startedAt, result: "failed", notes: e.message });
  }
}

/** Voice note: transcribe with Whisper, show Zayn what it heard, then answer it. */
async function answerVoice(event, file) {
  const startedAt = new Date();
  try {
    const text = await transcribeSlackFile(file);
    await logRun({ agent: "voice", startedAt, notes: `${Math.round((file.duration_ms || 0) / 1000)}s clip` });
    if (!text.trim()) return post(event.channel, "Couldn't hear anything in that one. Try again?");
    await post(event.channel, `_Heard:_ "${text.trim()}"`);
    await answer({ ...event, text });
  } catch (e) {
    console.error("[voice]", e);
    await post(event.channel, `Couldn't transcribe that voice note: ${e.message}`);
    await logRun({ agent: "voice", startedAt, result: "failed", notes: e.message });
  }
}

export async function POST(request) {
  const raw = await request.text();
  if (!verifySlack(request.headers, raw)) return json({ error: "bad signature" }, 401);
  const body = JSON.parse(raw);

  if (body.type === "url_verification") return json({ challenge: body.challenge });
  if (request.headers.get("x-slack-retry-num")) return json({ ok: true }); // Slack retry: we already took it

  const ev = body.event || {};
  const isDm = ev.type === "message" && ev.channel_type === "im";
  const fromZayn = ev.user && ev.user === process.env.ZAYN_SLACK_USER_ID;
  if (isDm && fromZayn && !ev.bot_id) {
    const voice = ev.subtype === "file_share" ? (ev.files || []).find(isAudio) : null;
    if (voice) waitUntil(answerVoice(ev, voice));
    else if (!ev.subtype) waitUntil(answer(ev));
  }

  return json({ ok: true });
}
