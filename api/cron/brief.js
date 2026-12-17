import { dm } from "../../lib/slack.js";
import { chat } from "../../lib/grok.js";
import { MENTOR_NOTE } from "../../lib/prompts.js";
import { pipelineSnapshot, openFileIssues, agentSpend } from "../../lib/deals.js";
import { logRun } from "../../lib/runs.js";
import { cronAllowed, json, usd } from "../../lib/http.js";

/**
 * MENTOR morning brief, 8:15 AM ET weekdays, to Zayn's Slack DM.
 * Numbers come straight from the portal (no AI). Grok writes only the one-line Mentor note,
 * on the cheap model, so the brief costs a fraction of a cent.
 * Emails and calendar join the brief when the Admin agent is live.
 */
export async function GET(request) {
  if (!cronAllowed(request)) return json({ error: "unauthorized" }, 401);
  const startedAt = new Date();
  let tokensIn = 0, tokensOut = 0, model = null;
  try {
    const [{ moved, stuck }, issues, spend] = await Promise.all([pipelineSnapshot(), openFileIssues(), agentSpend()]);
    const funded = moved.filter((m) => m.to_stage === "funded");

    const parts = ["*Morning brief*"];
    parts.push(`*Pipeline:* ${moved.length} stage moves in the last 24h${funded.length ? `, ${funded.length} funded (${funded.map((f) => f.business).join(", ")})` : ""}.`);
    if (stuck.length) parts.push(`*Stuck 3+ days:*\n${stuck.slice(0, 8).map((s) => `• ${s.business} (${s.stage.replace(/_/g, " ")}, ${s.days}d)`).join("\n")}`);
    if (issues.length) parts.push(`*Files with gaps:* ${issues.length} (Kiana ${issues.filter((i) => i.owner === "kiana").length}, Richard ${issues.filter((i) => i.owner === "richard").length}). Verano OS pinged them.`);
    parts.push("*Today:* 8:45 huddle (Jana), 1 PM training (you).");
    parts.push(`*Agent cost:* yesterday ${usd(spend.yesterday)}, month to date ${usd(spend.mtd)}${spend.top ? `, top: ${spend.top.agent}` : ""}.`);

    try {
      const r = await chat({
        fast: true,
        maxTokens: 120,
        messages: [
          { role: "system", content: MENTOR_NOTE },
          { role: "user", content: JSON.stringify({ movedLast24h: moved.length, fundedLast24h: funded.length, stuck: stuck.length, filesWithGaps: issues.length }) },
        ],
      });
      tokensIn = r.tokensIn; tokensOut = r.tokensOut; model = r.model;
      if (r.message.content) parts.push(`*Mentor:* ${r.message.content.trim()}`);
    } catch (e) {
      console.error("[brief] mentor note skipped", e.message);
    }

    await dm(process.env.ZAYN_SLACK_USER_ID, parts.join("\n\n"));
    await logRun({ agent: "brief", startedAt, model, tokensIn, tokensOut });
    return json({ ok: true });
  } catch (e) {
    console.error("[brief]", e);
    await logRun({ agent: "brief", startedAt, result: "failed", notes: e.message });
    return json({ error: e.message }, 500);
  }
}
