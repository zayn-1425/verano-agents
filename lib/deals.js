import { q } from "./db.js";

/** Stages that mean a file is done (from the portal's src/config/stages.ts, isOpen: false). */
export const CLOSED_STAGES = ["funded", "declined", "not_qualified", "offer_declined", "paused"];

/** Products Kiana owns (working capital desk). Everything else on the funding side goes to Richard. */
export const KIANA_PRODUCTS = ["bridge_funding", "wbl", "line_of_credit", "term_loan", "sba_7a", "mca_restructuring", "mca_debt_restructure"];
/** Real estate and business HELOC files go to Richard. A file with no product sits on the business HELOC board. */
export const RICHARD_PRODUCTS = ["business_heloc", "dscr", "fix_flip", "commercial_loan", "hard_money", "commercial_heloc"];

const MISSING_DOC = ["missing", "requested", "pending_borrower", "needs_updated_version"];

const FILE_COLS = `
  f.id, f.product, f.stage, f.lender, f.requested_amount, f.funded_amount,
  f.stage_changed_at, f.last_touched_at, f.created_at,
  coalesce(nullif(c.business_name, ''), c.name) as business,
  c.name as contact_name, (c.phone is null and c.email is null) as no_contact,
  coalesce(rep.name, srep.name) as rep_name,
  (f.iso_rep_id is not null and f.sales_rep_id is not null and f.iso_rep_id <> f.sales_rep_id) as two_reps,
  p.name as partner_name`;

const FILE_JOINS = `
  from files f
  left join clients c on c.id = f.client_id
  left join users rep on rep.id = f.iso_rep_id
  left join users srep on srep.id = f.sales_rep_id
  left join partners p on p.id = f.partner_id`;

/** Fuzzy search by business or contact name. */
export async function findFiles(name) {
  return q(
    `select ${FILE_COLS} ${FILE_JOINS}
     where f.deleted_at is null and (c.business_name ilike $1 or c.name ilike $1)
     order by f.last_touched_at desc limit 8`,
    [`%${name}%`]
  );
}

/** One file with missing docs, open checklist items and the last 5 notes. */
export async function fileDetail(id) {
  const [file] = await q(`select ${FILE_COLS} ${FILE_JOINS} where f.id = $1`, [id]);
  if (!file) return null;
  const missingDocs = await q(
    `select name, status from file_documents where file_id = $1 and required and status = any($2)`,
    [id, MISSING_DOC]
  );
  const openChecklist = await q(`select item from file_checklist where file_id = $1 and not done`, [id]);
  const notes = await q(
    `select author_label, body, created_at from file_notes where file_id = $1 order by created_at desc limit 5`,
    [id]
  );
  return { ...file, missingDocs, openChecklist: openChecklist.map((r) => r.item), notes };
}

/** Every open funding file (credit repair excluded) with what's missing or wrong on it. */
export async function openFileIssues() {
  const files = await q(
    `select ${FILE_COLS} ${FILE_JOINS}
     where f.deleted_at is null and not (f.stage = any($1)) and coalesce(f.product, 'business_heloc') <> 'credit_repair'
       and f.stage not in ('follow_up', 'lead_in', 'not_submitted', 'prequalify')`,
    [CLOSED_STAGES]
  );
  if (!files.length) return [];
  const ids = files.map((f) => f.id);
  const docs = await q(
    `select file_id, name from file_documents where file_id = any($1) and required and status = any($2)`,
    [ids, MISSING_DOC]
  );
  const checks = await q(`select file_id, item from file_checklist where file_id = any($1) and not done`, [ids]);
  const staleCutoff = Date.now() - 2 * 24 * 3600 * 1000;
  return files
    .map((f) => {
      const issues = [];
      const d = docs.filter((x) => x.file_id === f.id).map((x) => x.name);
      const c = checks.filter((x) => x.file_id === f.id).map((x) => x.item.replace(/_/g, " "));
      if (d.length) issues.push(`missing ${d.join(", ")}`);
      if (c.length) issues.push(`checklist open: ${c.join(", ")}`);
      if (f.no_contact) issues.push("no contact info on file");
      if (!f.rep_name) issues.push("no rep assigned");
      if (f.two_reps) issues.push("two reps on this file, Zayn to decide");
      if (new Date(f.last_touched_at).getTime() < staleCutoff) issues.push("no activity in 2+ days");
      const owner = KIANA_PRODUCTS.includes(f.product) ? "kiana" : "richard";
      return { ...f, issues, owner };
    })
    .filter((f) => f.issues.length);
}

/** Yesterday's stage moves and files stuck 3+ days, for the morning brief. */
export async function pipelineSnapshot() {
  const moved = await q(
    `select coalesce(nullif(c.business_name, ''), c.name) as business, h.from_stage, h.to_stage
     from file_stage_history h join files f on f.id = h.file_id left join clients c on c.id = f.client_id
     where h.created_at >= now() - interval '1 day' and f.deleted_at is null
     order by h.created_at desc limit 25`
  );
  const stuck = await q(
    `select coalesce(nullif(c.business_name, ''), c.name) as business, f.stage, f.product,
            date_part('day', now() - f.stage_changed_at)::int as days
     from files f left join clients c on c.id = f.client_id
     where f.deleted_at is null and not (f.stage = any($1)) and coalesce(f.product, '') <> 'credit_repair'
       and f.stage_changed_at < now() - interval '3 days'
     order by f.stage_changed_at asc limit 15`,
    [CLOSED_STAGES]
  );
  return { moved, stuck };
}

/** Agent spend: yesterday and month to date, plus the top spender yesterday. */
export async function agentSpend() {
  const [row] = await q(
    `select
       coalesce(sum(est_cost_usd) filter (where started_at >= date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York' - interval '1 day'
                                          and started_at <  date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York'), 0) as yesterday,
       coalesce(sum(est_cost_usd) filter (where started_at >= date_trunc('month', now() at time zone 'America/New_York') at time zone 'America/New_York'), 0) as mtd
     from agent_runs`
  );
  const [top] = await q(
    `select agent, sum(est_cost_usd) as cost from agent_runs
     where started_at >= now() - interval '1 day' group by agent order by cost desc limit 1`
  );
  return { yesterday: Number(row?.yesterday || 0), mtd: Number(row?.mtd || 0), top };
}
