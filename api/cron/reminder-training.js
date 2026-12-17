import { post } from "../../lib/slack.js";
import { cronAllowed, json } from "../../lib/http.js";

// 12:50 PM ET: 10 minutes before Zayn's 1 PM training huddle in #all-verano-capital. No AI, no cost.
export async function GET(request) {
  if (!cronAllowed(request)) return json({ error: "unauthorized" }, 401);
  if (process.env.MEETINGS_OFF === "true") return json({ skipped: true });
  await post(
    process.env.ALL_VERANO_CHANNEL_ID,
    "Training in 10 minutes !! Huddle starts here at 1 PM ET. Bring one call or file you want to go over. Let's get better!! <!everyone>"
  );
  return json({ ok: true });
}
