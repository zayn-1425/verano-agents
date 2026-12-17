import { q } from "./db.js";
import { chat } from "./grok.js";
import { SHARED_RULES } from "./prompts.js";

/**
 * UNDERWRITER. Builds on what the portal already does:
 *  - AI prequal (files.form_data.prequal), bank statements read by the portal (document_insights),
 *  - the Lenders list (boxes, states, credit minimums), and offers parsed from lender emails.
 * Grok reads the whole package and gives a verdict, the numbers, flags, missing items and the best lenders.
 * Submitting goes through the portal's own Send-to-lender endpoint, so the email, PDF, client-contact
 * stripping and stage move all work exactly as when the desk clicks the button.
 */

// Never sent to the model: identifiers and contact details.
const SENSITIVE = /ssn|ein|dateofbirth|dob|email|phone|account|routing|password|login|smartcredit|cert|consent|signature|driver/i;

const MISSING_DOC = ["missing", "requested", "pending_borrower", "needs_updated_version"];

/** Same grouping as the portal's lenderGroup() in src/lib/lender-submit.ts. */
export function lenderCategory(product) {
  if (product === "business_heloc" || product === "commercial_heloc" || !product) return "heloc";
  if (product === "dscr" || product === "fix_flip") return "dscr";
  if (["commercial_loan", "hard_money", "sba_7a", "term_loan"].includes(product)) return "commercial";
  return "mca";
}

const clip = (v, n) => {
  const s = JSON.stringify(v ?? null);
  return s.length > n ? s.slice(0, n) + "…" : s;
};

/** Everything the underwriter needs about one deal, minus identifiers. */
export async function dealPackage(fileId) {
  const [f] = await q(
    `select f.id, f.product, f.stage, f.requested_amount, f.form_data,
            coalesce(nullif(c.business_name, ''), c.name) as business,
            coalesce(rep.name, srep.name) as rep_name, p.name as partner_name
     from files f
     left join clients c on c.id = f.client_id
     left join users rep on rep.id = f.iso_rep_id
     left join users srep on srep.id = f.sales_rep_id
     left join partners p on p.id = f.partner_id
     where f.id = $1 and f.deleted_at is null`,
    [fileId]
  );
  if (!f) return null;
  const fd = f.form_data || {};
  const application = Object.fromEntries(
    Object.entries(fd).filter(([k, v]) => k !== "prequal" && !SENSITIVE.test(k) && v !== "" && v != null && typeof v !== "object")
  );
  const bank = await q(
    `select summary, data -> 'bankStatement' as bs from document_insights
     where file_id = $1 and doc_type = 'bank_statement' order by created_at desc limit 6`,
    [fileId]
  );
  const missingDocs = (await q(
    `select name from file_documents where file_id = $1 and required and status = any($2)`,
    [fileId, MISSING_DOC]
  )).map((r) => r.name);
  const openChecklist = (await q(`select item from file_checklist where file_id = $1 and not done`, [fileId])).map((r) => r.item);
  const offers = await q(
    `select lender, amount, rate, term, payment, fees, conditions, status from offers where file_id = $1 order by created_at desc limit 10`,
    [fileId]
  );
  const category = lenderCategory(f.product);
  let lenders = await q(
    `select id, name, products, min_monthly_revenue, time_in_business, positions, max_funding, states, credit_min, notes, submission_email
     from lenders where active and category = $1 order by sort, name`,
    [category]
  );
  const doesRestructure = (l) => /restructur|settlement/i.test(l.products || "");
  lenders = f.product === "mca_debt_restructure" ? lenders.filter(doesRestructure) : lenders;
  return {
    id: f.id, business: f.business, product: f.product, stage: f.stage, requestedAmount: f.requested_amount,
    rep: f.rep_name, partner: f.partner_name, category,
    application, prequal: fd.prequal || null,
    bankStatements: bank.map((b) => ({ summary: b.summary, data: clip(b.bs, 2500) })),
    missingDocs, openChecklist, offers,
    lenders: lenders.map(({ submission_email, ...l }) => ({ ...l, canEmailSubmit: !!submission_email })),
  };
}

export const UNDERWRITER = `${SHARED_RULES}

# ROLE
You are UNDERWRITER for Verano Capital. You pre-underwrite a deal and pick lenders. Accuracy beats speed:
a wrong file to a lender burns a relationship. You never invent a guideline or a number. If data is
missing, say what's missing. The lender makes the credit decision; you decide if it's worth sending.

# RULES BY PRODUCT
- Short-term working capital (MCA, WBL): needs app, 4 months statements incl. MTD, debt schedule.
  Look at avg monthly true revenue, NSFs/negative days, current positions and daily/weekly debits.
- MCA BUYOUT with more than 2 positions = DISQUALIFIED for buyout. Route = "restructure" (book a call with Safeway).
- Business HELOC: max 75% CLTV on non-primary (85% primary for Figure), $500K+ annual revenue, 1+ yr in business.
  Compute CLTV = (all liens + requested line) / value.
- Fix & flip / bridge: LTC, as-is LTV and ARV LTV, rehab budget, experience.
- DSCR: rents / PITIA, LTV, FICO.
- SBA under $350K: SmartBiz. Needs debt schedule, PFS, SREO, 4 months statements.
- Use the portal's prequal score and the bank statement reads as evidence, not as the answer.

# LENDERS
Pick up to 3 lenders ONLY from the list given, by id, best fit first. Prefer lenders with canEmailSubmit = true.
Check each against its box (revenue, time in business, positions, max funding, states, credit minimum).
Business HELOC order of preference: Christina, then Mark Fisher (Lead Bank, via the AccessHELOC portal),
then Ryan / West Capital, then FundRock, when they fit.

# OUTPUT: ONE JSON object, nothing else
{
 "verdict": "FITS" | "FITS_WITH_CONDITIONS" | "DOESNT_FIT" | "NEEDS_INFO",
 "route": null | "restructure",
 "headline": "one line a busy owner reads first",
 "numbers": { "key": "value", ... },
 "flags": ["..."],
 "missing": ["exact doc or fact still needed"],
 "lenders": [ { "id": "...", "name": "...", "why": "one line" } ],
 "nextStep": "one line: who does what next"
}`;

/** Runs Grok over the package. Returns the parsed verdict plus token counts. */
export async function underwrite(fileId) {
  const pkg = await dealPackage(fileId);
  if (!pkg) return null;
  const r = await chat({
    maxTokens: 1200,
    messages: [{ role: "system", content: UNDERWRITER }, { role: "user", content: JSON.stringify(pkg) }],
  });
  const t = r.message.content || "";
  let result;
  try {
    result = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
  } catch {
    result = { verdict: "NEEDS_INFO", headline: "Couldn't read the underwriting result. Check this file by hand.", flags: [], missing: [], lenders: [], nextStep: "Desk review" };
  }
  // Only lenders that are really on the list for this deal survive.
  const valid = new Map(pkg.lenders.map((l) => [l.id, l]));
  result.lenders = (result.lenders || []).filter((l) => valid.has(l.id)).slice(0, 3)
    .map((l) => ({ ...l, name: valid.get(l.id).name, canEmailSubmit: valid.get(l.id).canEmailSubmit }));
  return { pkg, result, model: r.model, tokensIn: r.tokensIn, tokensOut: r.tokensOut };
}

/** Plain-text summary for Slack. */
export function formatUw(pkg, res) {
  const lines = [`*UW: ${pkg.business}* (${(pkg.product || "business_heloc").replace(/_/g, " ")}${pkg.requestedAmount ? `, $${Number(pkg.requestedAmount).toLocaleString("en-US")}` : ""}${pkg.rep ? `, rep ${pkg.rep}` : ""})`];
  lines.push(`*${res.verdict}*${res.route === "restructure" ? " → RESTRUCTURE (book Safeway)" : ""}: ${res.headline || ""}`);
  const nums = Object.entries(res.numbers || {}).slice(0, 8).map(([k, v]) => `${k}: ${v}`);
  if (nums.length) lines.push(nums.join(" | "));
  if (res.flags?.length) lines.push(`Flags: ${res.flags.join("; ")}`);
  if (res.missing?.length) lines.push(`Missing: ${res.missing.join(", ")}`);
  if (res.lenders?.length) lines.push(`Lenders: ${res.lenders.map((l, i) => `${i + 1}) ${l.name}${l.canEmailSubmit ? "" : " (portal, submit by hand)"}: ${l.why || ""}`).join(" ")}`);
  if (res.nextStep) lines.push(`Next: ${res.nextStep}`);
  return lines.join("\n");
}

/** Has this file had a full doc package with nothing missing? */
export const docsComplete = (pkg) => !pkg.missingDocs.length && !pkg.openChecklist.length;

/**
 * Sends the deal through the portal's own Send-to-lender (POST /api/cron/submit-lender).
 * Same email, PDF, contact stripping and stage move as clicking the button on the deal page.
 */
export async function submitViaPortal(fileId, lenderIds, note) {
  const url = process.env.PORTAL_URL;
  const key = process.env.PORTAL_DESK_KEY;
  if (!url || !key) throw new Error("PORTAL_URL and PORTAL_DESK_KEY must be set to submit");
  const res = await fetch(`${url.replace(/\/$/, "")}/api/cron/submit-lender`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ fileId, lenderIds, ...(note ? { note } : {}) }),
    signal: AbortSignal.timeout(110000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`portal submit ${res.status}: ${data.error || ""}`);
  return data;
}

/** How many auto-submissions the underwriter has made (for the "FYI on the first 20" rule). */
export async function submissionCount() {
  const [r] = await q(`select count(*)::int as n from agent_runs where agent = 'underwriter' and result = 'submitted'`);
  return r?.n ?? 0;
}
