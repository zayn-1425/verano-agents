import { dm } from "../../lib/slack.js";
import { q } from "../../lib/db.js";
import { cronAllowed, json } from "../../lib/http.js";

/**
 * 6 PM ET: confirms every scheduled agent ran today. Tells Zayn in one line only if one didn't.
 * No AI, no cost.
 */
const EXPECTED = ["brief", "verano-os"];

export async function GET(request) {
  if (!cronAllowed(request)) return json({ error: "unauthorized" }, 401);
  const rows = await q(
    `select agent, count(*) filter (where result = 'failed') as failed, count(*) as runs
     from agent_runs where started_at >= now() - interval '12 hours' group by agent`
  );
  const missing = EXPECTED.filter((a) => !rows.find((r) => r.agent === a));
  const failed = rows.filter((r) => Number(r.failed) > 0).map((r) => `${r.agent} (${r.failed} failed)`);
  if (missing.length || failed.length) {
    const bits = [];
    if (missing.length) bits.push(`didn't run today: ${missing.join(", ")}`);
    if (failed.length) bits.push(`errors: ${failed.join(", ")}`);
    await dm(process.env.ZAYN_SLACK_USER_ID, `Heads up, agents ${bits.join("; ")}. Alex can check the Vercel logs.`);
  }
  return json({ ok: true, missing, failed });
}
