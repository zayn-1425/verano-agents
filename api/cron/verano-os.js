import { dm } from "../../lib/slack.js";
import { openFileIssues } from "../../lib/deals.js";
import { logRun } from "../../lib/runs.js";
import { cronAllowed, json, usd } from "../../lib/http.js";

/**
 * VERANO OS: 9 AM, 1 PM, 4 PM ET. Checks every open funding file in the portal and sends ONE grouped
 * Slack DM to Kiana (working capital files) and one to Richard (real estate + business HELOC files),
 * in Zayn's voice. Pure database checks, no AI, so it costs nothing to run.
 * Nothing to report = nothing posted.
 */
function message(name, files) {
  const lines = files.slice(0, 15).map((f) => {
    const amt = f.requested_amount ? `, ${usd(f.requested_amount)}` : "";
    const who = f.rep_name ? `${f.rep_name}` : "no rep";
    return `• ${f.business || "Unnamed file"} (${who}${amt}): ${f.issues.join("; ")}`;
  });
  const more = files.length > 15 ? `\n…and ${files.length - 15} more in the portal.` : "";
  const plural = files.length === 1 ? "file needs" : "files need";
  return `Hey ${name}, ${files.length} ${plural} attention:\n${lines.join("\n")}${more}\nCan you get these moving today? Thank you!`;
}

export async function GET(request) {
  if (!cronAllowed(request)) return json({ error: "unauthorized" }, 401);
  const startedAt = new Date();
  try {
    const files = await openFileIssues();
    const kiana = files.filter((f) => f.owner === "kiana");
    const richard = files.filter((f) => f.owner === "richard");
    if (kiana.length && process.env.KIANA_SLACK_USER_ID) await dm(process.env.KIANA_SLACK_USER_ID, message("Kiana", kiana));
    if (richard.length && process.env.RICHARD_SLACK_USER_ID) await dm(process.env.RICHARD_SLACK_USER_ID, message("Richard", richard));
    await logRun({ agent: "verano-os", startedAt, notes: `kiana ${kiana.length}, richard ${richard.length}` });
    return json({ ok: true, kiana: kiana.length, richard: richard.length });
  } catch (e) {
    console.error("[verano-os]", e);
    await logRun({ agent: "verano-os", startedAt, result: "failed", notes: e.message });
    return json({ error: e.message }, 500);
  }
}
