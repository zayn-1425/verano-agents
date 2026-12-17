// Small shared helpers for the functions in /api.

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Vercel cron calls send "Authorization: Bearer <CRON_SECRET>". Anything else is refused. */
export function cronAllowed(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/** Today's date in New York (the team works Eastern time), as YYYY-MM-DD. */
export const nyDate = (d = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);

export const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
