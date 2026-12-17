import { post } from "../../lib/slack.js";
import { cronAllowed, json } from "../../lib/http.js";

// 8:35 AM ET: 10 minutes before Jana's 8:45 huddle in #all-verano-capital. No AI, no cost.
export async function GET(request) {
  if (!cronAllowed(request)) return json({ error: "unauthorized" }, 401);
  if (process.env.MEETINGS_OFF === "true") return json({ skipped: true });
  await post(
    process.env.ALL_VERANO_CHANNEL_ID,
    "Good morning !! 10 minutes !! Huddle starts here at 8:45 ET, Jana leading. Have your numbers ready: dials, subs, files moving. <!everyone>"
  );
  return json({ ok: true });
}
