# verano-agents

Phase 1 of the Verano agent system (see the "Mentor agent system: prompts and build plan" doc). Runs on Vercel next to the portal and reads the portal's database with a read-only user. Grok (xAI) is the model.

| Piece | File | When | AI cost |
| --- | --- | --- | --- |
| Mentor, Zayn's Slack DM bot | `api/slack/events.js` | When Zayn DMs the bot | Grok per message |
| Morning brief to Zayn | `api/cron/brief.js` | 8:15 AM ET weekdays | One short note on the cheap model |
| 8:45 huddle reminder | `api/cron/reminder-morning.js` | 8:35 AM ET weekdays | None |
| 1 PM training reminder | `api/cron/reminder-training.js` | 12:50 PM ET weekdays | None |
| Verano OS (portal watchdog) | `api/cron/verano-os.js` | 9 AM, 1 PM, 4 PM ET weekdays | None |
| Evening check | `api/cron/evening-check.js` | 6 PM ET weekdays | None |
| Voice notes to Mentor | `lib/voice.js` | Zayn sends a Slack audio clip in the DM | Whisper, about $0.006 a minute |
| Underwriter | `api/cron/underwriter.js` (+ Mentor "UW the Smith file") | Hourly :20, 9 AM-6 PM ET weekdays, up to 5 files a run | Grok, main model, per file |

## Underwriter (Phase 2)

It builds on what the portal already does instead of redoing it: the AI prequal (`form_data.prequal`), bank statements the portal already read (`document_insights`), the Lenders list, and offers parsed from lender emails. Grok reads the package and returns a verdict (FITS / FITS WITH CONDITIONS / DOESN'T FIT / NEEDS INFO), the key numbers, flags, missing items, and up to 3 lenders from the list. An MCA buyout with more than 2 positions goes to restructure (Safeway).

- Results go to **Kiana** (working capital) or **Richard** (real estate / business HELOC) by Slack DM.
- **Submitting** uses the portal's own Send-to-lender endpoint, `POST /api/cron/submit-lender`. The email, PDF, client-contact stripping and stage move work exactly as when the desk clicks the button.
- **Auto-submit is OFF** until `UNDERWRITER_AUTO_SUBMIT=true`. When on, it submits only when the verdict is FITS, every required doc is in, there's no restructure route, and the lender takes email submissions. Zayn gets a one-line FYI on each of the first 20.
- **Portal-login lenders** (AccessHELOC / Lead Bank) are flagged "submit by hand". Automating those needs a browser agent and 2FA from Ro, which is a later step.
- Zayn can also DM Mentor "UW the Smith file" and "send it to 1 and 2". Mentor submits only when he says so.

**Security note for Alex:** the portal's submit endpoint takes its `CRON_SECRET`, which also unlocks the other desk tools. Better: add a separate `AGENT_DESK_KEY` that the portal accepts **only** on `/api/cron/submit-lender`, and put that in `PORTAL_DESK_KEY` here. That's a small portal PR.

Every run is logged to `agent_runs` so the Usage Auditor can report cost per agent.

**Cron times are in UTC** and set for Eastern Standard Time (winter). When daylight saving starts on March 8, 2027, move every hour in `vercel.json` one earlier.

## What it can and can't do

Mentor can look up any deal, see what's missing, and show what moved or is stuck. It **can't** change deals, email anyone, message clients or touch money. That comes in later phases, once Phase 1 has run clean for five business days.

Verano OS sends Kiana the working capital files (MCA, WBL, line of credit, term, SBA, buyout, restructure) and Richard the real estate and business HELOC files. It sends one grouped DM per person per run, and nothing if nothing is wrong.

## Setup (Alex, about 45 minutes)

1. **Database.** In Supabase (production), run `sql/setup.sql`. Put a long random password in it first and store that password in 1Password. Build the read-only connection string (pooler, port 6543) for the `verano_agents` user.
2. **Slack app.** At api.slack.com/apps, create "Mentor" in the Verano workspace.
   - Bot token scopes: `chat:write`, `im:history`, `im:read`, `im:write`, `files:read` (voice notes).
   - Event Subscriptions: on. Request URL: `https://<verano-agents domain>/api/slack/events`. Subscribe to the bot event `message.im`.
   - App Home: turn on the Messages tab.
   - Install to the workspace, then add the bot to #all-verano-capital.
   - Copy the Bot User OAuth Token and Signing Secret.
3. **Slack user IDs.** Look up Kiana's and Richard's member IDs (profile → ⋯ → Copy member ID).
4. **Vercel.** Import this repo as a new project called `verano-agents`. Add every variable in `.env.example` (Production), then deploy.
5. **Test.** DM the Mentor bot "what's stuck?" and "look at [a real business name]". In Vercel → Cron Jobs, press Run on `verano-os` and check that Kiana and Richard each get one message.

## Rules

- Never commit secrets. They live in Vercel env vars and 1Password.
- The database user is read-only except for `agent_runs`. Keep it that way. Writes to deals go through the portal.
- Client and partner wording follows the shared rules in `lib/prompts.js`.
