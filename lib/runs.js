import { q } from "./db.js";

/**
 * Logs one agent run to agent_runs so the Usage Auditor can see cost per agent.
 * Cost is an estimate from token counts and the per-million prices set in the env
 * (XAI_PRICE_IN_PER_M / XAI_PRICE_OUT_PER_M). Logging never breaks the agent.
 */
export async function logRun({ agent, startedAt, model = null, tokensIn = 0, tokensOut = 0, result = "done", notes = null }) {
  const pin = Number(process.env.XAI_PRICE_IN_PER_M || 0);
  const pout = Number(process.env.XAI_PRICE_OUT_PER_M || 0);
  const cost = (tokensIn * pin + tokensOut * pout) / 1_000_000;
  try {
    await q(
      `insert into agent_runs (agent, started_at, ended_at, model, tokens_in, tokens_out, est_cost_usd, result, notes)
       values ($1, $2, now(), $3, $4, $5, $6, $7, $8)`,
      [agent, startedAt, model, tokensIn, tokensOut, cost, result, notes ? String(notes).slice(0, 500) : null]
    );
  } catch (e) {
    console.error("[runs] could not log run", e.message);
  }
}
