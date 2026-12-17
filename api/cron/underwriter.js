import { q } from "../../lib/db.js";
import { dm } from "../../lib/slack.js";
import { underwrite, formatUw, docsComplete, submitViaPortal, submissionCount } from "../../lib/underwrite.js";
import { logRun } from "../../lib/runs.js";
import { cronAllowed, json, usd } from "../../lib/http.js";

/**
 * UNDERWRITER, every hour 9 AM-6 PM ET on weekdays.
 * Picks up to 5 new or recently changed files that haven't been underwritten in the last 24 hours,
 * underwrites each, and DMs the result to Kiana (working capital) or Richard (real estate / business HELOC).
 *
 * Auto-submit (only when UNDERWRITER_AUTO_SUBMIT=true in Vercel):
 *   verdict FITS, no restructure route, every required doc in, and the lender takes email submissions.
 *   Goes through the portal's own Send-to-lender. Lenders that need a portal login (e.g. AccessHELOC)
 *   are flagged to submit by hand. For the first 20 auto-submissions Zayn gets a one-line FYI each time.
 */
const EARLY_STAGES = ["not_submitted", "ready_to_submit", "prequalify", "doc_collect", "lead_in", "request_docs", "follow_up"];
const MAX_PER_RUN = 5;

export async function GET(request) {
  if (!cronAllowed(request)) return json({ error: "unauthorized" }, 401);

  const candidates = await q(
    `select f.id from files f
     where f.deleted_at is null and f.stage = any($1) and coalesce(f.product, '') <> 'credit_repair'
       and f.last_touched_at > now() - interval '7 days'
       and not exists (select 1 from agent_runs r where r.agent = 'underwriter'
                       and r.notes like 'file:' || f.id || '%' and r.started_at > now() - interval '24 hours')
     order by f.last_touched_at desc limit $2`,
    [EARLY_STAGES, MAX_PER_RUN]
  );

  const autoSubmit = process.env.UNDERWRITER_AUTO_SUBMIT === "true";
  const done = [];
  for (const { id } of candidates) {
    const startedAt = new Date();
    try {
      const uw = await underwrite(id);
      if (!uw) continue;
      const { pkg, result } = uw;
      const owner = pkg.category === "mca" ? process.env.KIANA_SLACK_USER_ID : process.env.RICHARD_SLACK_USER_ID;
      let text = formatUw(pkg, result);
      let outcome = "done";

      const emailLenders = result.lenders.filter((l) => l.canEmailSubmit);
      const canSend = autoSubmit && result.verdict === "FITS" && !result.route && docsComplete(pkg) && emailLenders.length
        && ["not_submitted", "ready_to_submit", "doc_collect"].includes(pkg.stage);
      if (canSend) {
        const sent = await submitViaPortal(id, emailLenders.map((l) => l.id));
        const names = emailLenders.map((l) => l.name).join(", ");
        text += `\n✅ Submitted to ${names} through the portal${sent.ok ? "" : " (some sends failed, check the deal page)"}.`;
        outcome = "submitted";
        const n = (await submissionCount()) + 1;
        if (n <= 20) {
          await dm(process.env.ZAYN_SLACK_USER_ID,
            `Sub #${n}: ${pkg.business} → ${names}, ${pkg.requestedAmount ? usd(pkg.requestedAmount) : "amount n/a"}, ${(pkg.product || "business_heloc").replace(/_/g, " ")}.`);
        }
      }

      if (owner) await dm(owner, text);
      await logRun({ agent: "underwriter", startedAt, model: uw.model, tokensIn: uw.tokensIn, tokensOut: uw.tokensOut, result: outcome, notes: `file:${id} ${result.verdict}` });
      done.push({ id, verdict: result.verdict, outcome });
    } catch (e) {
      console.error("[underwriter]", id, e);
      await logRun({ agent: "underwriter", startedAt, result: "failed", notes: `file:${id} ${e.message}` });
    }
  }
  return json({ ok: true, done });
}
