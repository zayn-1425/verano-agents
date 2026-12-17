-- Run once in the Supabase SQL editor (production project), by Alex.
-- Creates the agents' run log and a READ-ONLY database user for the agents.
-- Rollback: drop table agent_runs; drop role verano_agents;

-- 1) Run log (Usage Auditor reads this)
create table if not exists agent_runs (
  id bigint generated always as identity primary key,
  agent text not null,
  started_at timestamptz not null,
  ended_at timestamptz not null default now(),
  model text,
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  est_cost_usd numeric(10, 5) not null default 0,
  result text not null default 'done',   -- done | escalated | failed
  notes text
);
create index if not exists agent_runs_started_idx on agent_runs (started_at);

-- 2) Read-only role for the agents. Replace the password with a long random one
--    and store it in 1Password ("Verano Agents" vault). Never paste it in chat.
create role verano_agents login password 'REPLACE_WITH_LONG_RANDOM_PASSWORD';
grant usage on schema public to verano_agents;
grant select on files, clients, users, partners, file_documents, file_checklist,
                file_notes, file_stage_history, lenders, document_insights, offers to verano_agents;
-- The only table the agents can write to:
grant select, insert on agent_runs to verano_agents;
