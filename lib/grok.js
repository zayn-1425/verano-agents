/**
 * Calls Grok through xAI's OpenAI-compatible chat completions API.
 * Models come from env so Zayn/Alex can switch to a cheaper one without a code change:
 *   XAI_MODEL       - the main model (Mentor's judgment)
 *   XAI_MODEL_FAST  - a cheaper model for short writing jobs (falls back to XAI_MODEL)
 */
const URL = "https://api.x.ai/v1/chat/completions";

export async function chat({ messages, tools, fast = false, maxTokens = 800 }) {
  const model = (fast && process.env.XAI_MODEL_FAST) || process.env.XAI_MODEL;
  if (!process.env.XAI_API_KEY || !model) throw new Error("XAI_API_KEY and XAI_MODEL must be set");
  const res = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.XAI_API_KEY}` },
    body: JSON.stringify({ model, messages, tools, max_tokens: maxTokens, temperature: 0.3 }),
    signal: AbortSignal.timeout(50000),
  });
  if (!res.ok) throw new Error(`xAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return {
    model,
    message: data.choices?.[0]?.message ?? { role: "assistant", content: "" },
    tokensIn: data.usage?.prompt_tokens ?? 0,
    tokensOut: data.usage?.completion_tokens ?? 0,
  };
}

/**
 * Runs a tool-calling loop: Grok asks for tools, we run them, feed results back,
 * until it answers in text (max `rounds`). Returns the final text and total tokens.
 */
export async function chatWithTools({ messages, tools, handlers, rounds = 4 }) {
  let tokensIn = 0, tokensOut = 0, model = null;
  const convo = [...messages];
  for (let i = 0; i < rounds; i++) {
    const r = await chat({ messages: convo, tools });
    tokensIn += r.tokensIn; tokensOut += r.tokensOut; model = r.model;
    const calls = r.message.tool_calls || [];
    if (!calls.length) return { text: r.message.content || "", tokensIn, tokensOut, model };
    convo.push(r.message);
    for (const call of calls) {
      let out;
      try {
        const fn = handlers[call.function.name];
        const args = JSON.parse(call.function.arguments || "{}");
        out = fn ? await fn(args) : { error: `unknown tool ${call.function.name}` };
      } catch (e) {
        out = { error: e.message };
      }
      convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(out).slice(0, 12000) });
    }
  }
  return { text: "I hit my step limit on that one. Ask me again more specifically.", tokensIn, tokensOut, model };
}
