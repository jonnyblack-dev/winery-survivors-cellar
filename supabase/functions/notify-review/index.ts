// Winery Survivors Cellar: email the crew when someone posts a new review,
// and email a review's author (and anyone else in its thread) when someone replies.
// Deployed as the Supabase Edge Function "notify-review".
// Needs two secrets (Edge Functions > Secrets): GMAIL_USER and GMAIL_APP_PASSWORD.
// Only people in public.crew are emailed, never other users of the project.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import nodemailer from "npm:nodemailer@6.9.14";

const SITE = "https://jonnyblack-dev.github.io/winery-survivors-cellar/";
const BUY: Record<string, string> = { yes: "Buy more", maybe: "Maybe", no: "Don't bother" };
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  console.log("notify-review called");
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Who is asking? They must be signed in and on the crew list.
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user?.email) { console.log("Rejected: not signed in"); return json({ error: "Not signed in" }, 401); }
    const { data: crew, error: crewErr } = await admin.from("crew").select("name, email, notify");
    if (crewErr || !crew) {
      console.error("Couldn't read the crew list:", crewErr?.message);
      return json({ error: "Couldn't read the crew list: " + (crewErr?.message ?? "no rows") }, 500);
    }
    if (!crew.some((c) => c.email.toLowerCase() === user.email!.toLowerCase())) return json({ error: "Not in the crew" }, 403);

    const body = await req.json();
    if (body.reply_id) return await notifyReply(admin, crew, body.reply_id);
    const { wine_id, reviewer } = body;
    if (!wine_id || !reviewer) return json({ error: "Missing review" }, 400);

    // Claim the review so it is only ever announced once.
    const { data: claimed, error: claimErr } = await admin.from("reviews")
      .update({ notified_at: new Date().toISOString() })
      .eq("wine_id", wine_id).eq("reviewer", reviewer).is("notified_at", null)
      .select("*");
    if (claimErr) {
      console.error("Couldn't mark the review:", claimErr.message);
      return json({ error: "Couldn't mark the review: " + claimErr.message }, 500);
    }
    if (!claimed?.length) { console.log("Skipped: review already announced", wine_id, reviewer); return json({ skipped: "Already announced" }); }
    const r = claimed[0];
    const { data: w, error: wErr } = await admin.from("wines").select("*").eq("id", wine_id).single();
    if (!w) {
      console.error("Bottle not found:", wErr?.message);
      return json({ error: "Bottle not found" + (wErr ? ": " + wErr.message : "") }, 404);
    }

    const to = crew.filter((c) => c.notify !== false && c.name !== r.reviewer).map((c) => c.email);
    if (!to.length) return json({ sent: 0 });

    const wine = `${w.vintage ? w.vintage + " " : ""}${w.name}`;
    const stars = "★".repeat(r.stars) + "☆".repeat(5 - r.stars);
    const subject = `🍷 ${r.reviewer} reviewed ${wine} (${w.winery})`;
    const text = [
      `${r.reviewer} just reviewed ${wine} from ${w.winery}.`,
      ``,
      `${stars}  ·  ${BUY[r.buy] ?? ""}`,
      r.note ? `\n"${r.note}"\n` : ``,
      `See it and add your own: ${SITE}`,
      ``,
      `(To stop these emails, untick "Email me about new reviews and replies" at the top of the site.)`,
    ].join("\n");
    const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#231a22">
<p><b>${esc(r.reviewer)}</b> just reviewed <b>${esc(wine)}</b> from ${esc(w.winery)}.</p>
<p style="font-size:18px;color:#b08516">${stars} <span style="font-size:15px;color:#231a22">· ${esc(BUY[r.buy] ?? "")}</span></p>
${r.note ? `<blockquote style="margin:0;padding:8px 12px;border-left:3px solid #7d1f3a;color:#6c6170;white-space:pre-line">${esc(r.note)}</blockquote>` : ""}
<p><a href="${SITE}" style="color:#7d1f3a;font-weight:600">Open the Winery Survivors Cellar</a></p>
<p style="font-size:12px;color:#6c6170">To stop these emails, untick "Email me about new reviews and replies" at the top of the site.</p></div>`;

    try {
      await send(to, subject, text, html);
    } catch (e) {
      // Un-mark the review so saving it again retries the email.
      await admin.from("reviews").update({ notified_at: null }).eq("wine_id", wine_id).eq("reviewer", reviewer);
      throw e;
    }
    console.log("Emailed", to.length, "crew about", reviewer + "'s review");
    return json({ sent: to.length });
  } catch (e) {
    console.error("notify-review failed:", e);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

// One email, everyone in BCC so addresses stay private.
async function send(to: string[], subject: string, text: string, html: string) {
  const gmailUser = Deno.env.get("GMAIL_USER")!;
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com", port: 465, secure: true,
    auth: { user: gmailUser, pass: Deno.env.get("GMAIL_APP_PASSWORD")! },
  });
  await transport.sendMail({ from: `"Winery Survivors Cellar" <${gmailUser}>`, to: gmailUser, bcc: to, subject, text, html });
}

type Crew = { name: string; email: string; notify: boolean | null }[];

// A reply: email the review's author and everyone else who has replied to it,
// except the person who just replied.
// deno-lint-ignore no-explicit-any
async function notifyReply(admin: any, crew: Crew, replyId: string) {
  // Claim the reply so it is only ever announced once.
  const { data: claimed, error: claimErr } = await admin.from("replies")
    .update({ notified_at: new Date().toISOString() })
    .eq("id", replyId).is("notified_at", null).select("*");
  if (claimErr) {
    console.error("Couldn't mark the reply:", claimErr.message);
    return json({ error: "Couldn't mark the reply: " + claimErr.message }, 500);
  }
  if (!claimed?.length) return json({ skipped: "Already announced" });
  const rp = claimed[0];

  const [{ data: w }, { data: rev }, { data: thread }] = await Promise.all([
    admin.from("wines").select("*").eq("id", rp.wine_id).single(),
    admin.from("reviews").select("*").eq("wine_id", rp.wine_id).eq("reviewer", rp.reviewer).single(),
    admin.from("replies").select("author").eq("wine_id", rp.wine_id).eq("reviewer", rp.reviewer),
  ]);
  if (!w || !rev) return json({ error: "Review not found" }, 404);

  const names = new Set<string>([rp.reviewer, ...(thread ?? []).map((t: { author: string }) => t.author)]);
  names.delete(rp.author);
  const to = crew.filter((c) => c.notify !== false && names.has(c.name)).map((c) => c.email);
  if (!to.length) return json({ sent: 0 });

  const wine = `${w.vintage ? w.vintage + " " : ""}${w.name}`;
  const whose = `${rp.reviewer}'s`;
  const subject = `💬 ${rp.author} replied to ${whose} review of ${wine}`;
  const text = [
    `${rp.author} replied to ${whose} review of ${wine} from ${w.winery}.`,
    ``,
    rev.note ? `${rp.reviewer} wrote: "${rev.note}"` : `${rp.reviewer} gave it ${"★".repeat(rev.stars)}.`,
    ``,
    `${rp.author}: "${rp.body}"`,
    ``,
    `Join in: ${SITE}`,
    ``,
    `(To stop these emails, untick "Email me about new reviews and replies" at the top of the site.)`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#231a22">
<p><b>${esc(rp.author)}</b> replied to ${esc(whose)} review of <b>${esc(wine)}</b> from ${esc(w.winery)}.</p>
${rev.note
    ? `<blockquote style="margin:0 0 10px;padding:8px 12px;border-left:3px solid #e2dce3;color:#6c6170;white-space:pre-line"><b>${esc(rp.reviewer)}:</b> ${esc(rev.note)}</blockquote>`
    : `<p style="color:#6c6170">${esc(rp.reviewer)} gave it <span style="color:#b08516">${"★".repeat(rev.stars)}</span>.</p>`}
<blockquote style="margin:0;padding:8px 12px;border-left:3px solid #7d1f3a;white-space:pre-line"><b>${esc(rp.author)}:</b> ${esc(rp.body)}</blockquote>
<p><a href="${SITE}" style="color:#7d1f3a;font-weight:600">Join in at the Winery Survivors Cellar</a></p>
<p style="font-size:12px;color:#6c6170">To stop these emails, untick "Email me about new reviews and replies" at the top of the site.</p></div>`;

  try {
    await send(to, subject, text, html);
  } catch (e) {
    // Un-mark the reply so a retry can send it.
    await admin.from("replies").update({ notified_at: null }).eq("id", replyId);
    throw e;
  }
  console.log("Emailed", to.length, "crew about", rp.author + "'s reply");
  return json({ sent: to.length });
}
