/**
 * Voice notes to Mentor: Zayn records a Slack audio clip in the DM, we download it with the bot token
 * and transcribe it with OpenAI Whisper, then Mentor answers the text like any other message.
 * Needs the Slack scope files:read and OPENAI_API_KEY.
 */
export const isAudio = (f) => f && (/^audio\//.test(f.mimetype || "") || f.subtype === "slack_audio" || /\.(m4a|mp3|mp4|wav|webm|ogg)$/i.test(f.name || ""));

export async function transcribeSlackFile(file) {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set, so voice notes are off");
  const audio = await fetch(file.url_private_download || file.url_private, {
    headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!audio.ok) throw new Error(`couldn't download the voice note (${audio.status})`);
  const blob = await audio.blob();
  if (blob.size > 24 * 1024 * 1024) throw new Error("voice note is over 24 MB");
  const form = new FormData();
  form.append("file", blob, file.name || "voice.m4a");
  form.append("model", process.env.WHISPER_MODEL || "whisper-1");
  form.append("prompt", "Verano Capital, MCA, business HELOC, DSCR, fix and flip, Jana, Kiana, Richard, Leto, Victor, Ro, lender, stips, underwriting");
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`Whisper ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).text || "";
}
