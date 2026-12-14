// Christmas Quiz – live game server (Netlify Function + Netlify Blobs)
// Endpoint: /.netlify/functions/quiz
import { getStore } from "@netlify/blobs";
import { QUESTIONS, QUESTION_SECONDS, QUIZ_TITLE } from "./questions.mjs";

// Set QUIZ_HOST_PIN in Netlify → Site configuration → Environment variables.
const HOST_PIN = process.env.QUIZ_HOST_PIN || "mistletoe";
const BASE_POINTS = 10;   // for a correct answer
const SPEED_BONUS = 5;    // up to +5 for answering quickly
const GRACE_MS = 1500;    // network slack after the timer ends
const MAX_PLAYERS = 40;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const blank = () => ({ phase: "lobby", q: -1, startedAt: 0, endsAt: 0, scores: {}, last: {}, dist: null });
const getState = async (s) => (await s.get("state", { type: "json" })) || blank();

// Players are stored one key each (p/<id>/<name>) so 20 people can join at once without clashing.
async function roster(s) {
  const { blobs } = await s.list({ prefix: "p/" });
  return blobs.map((b) => {
    const [, pid, enc] = b.key.split("/");
    return { pid, name: decodeURIComponent(enc) };
  });
}

function ranked(st) {
  const rows = Object.entries(st.scores).map(([pid, v]) => ({
    pid, name: v.name, score: v.score, last: st.last[pid] ? st.last[pid].pts : null,
  }));
  rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  let rank = 0, prev = null;
  rows.forEach((r, i) => { if (r.score !== prev) { rank = i + 1; prev = r.score; } r.rank = rank; });
  return rows;
}

export default async (req) => {
  const s = getStore({ name: "xmas-quiz", consistency: "strong" });
  const url = new URL(req.url);
  try {
    if (req.method === "GET") {
      const isHost = url.searchParams.get("pin") === HOST_PIN;
      return json(await view(s, url.searchParams.get("pid"), isHost));
    }
    const body = await req.json().catch(() => ({}));
    if (body.action === "join") return join(s, body);
    if (body.action === "answer") return answer(s, body);
    if (body.action === "host") {
      if (body.pin !== HOST_PIN) return json({ error: "Wrong host PIN" }, 403);
      return host(s, body.cmd);
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 500);
  }
};

async function view(s, pid, isHost) {
  const st = await getState(s);
  const q = QUESTIONS[st.q];
  const showAnswer = ["reveal", "leaderboard", "final"].includes(st.phase);
  const rows = ranked(st);
  const out = {
    title: QUIZ_TITLE,
    phase: st.phase,
    qIndex: st.q,
    total: QUESTIONS.length,
    now: Date.now(),
    endsAt: st.endsAt,
    duration: QUESTION_SECONDS * 1000,
    question: q && st.phase !== "lobby"
      ? { round: q.round, text: q.text, options: st.phase === "preview" ? null : q.options }
      : null,
    answer: showAnswer && q ? q.answer : null,
    dist: showAnswer ? st.dist : null,
    leaderboard: rows.map(({ pid: _p, ...r }) => r),
    host: isHost,
  };
  if (st.phase === "lobby" || isHost) out.players = (await roster(s)).map((p) => p.name);
  if (isHost && st.phase === "question") out.answered = (await s.list({ prefix: `a/${st.q}/` })).blobs.length;

  if (pid) {
    const me = rows.find((r) => r.pid === pid);
    if (me) {
      out.known = true;
      out.me = { name: me.name, score: me.score, rank: me.rank, last: st.last[pid] || null };
    } else {
      const found = (await s.list({ prefix: `p/${pid}/` })).blobs[0];
      out.known = !!found;
      if (found) out.me = { name: decodeURIComponent(found.key.split("/")[2]), score: 0, rank: null, last: null };
    }
    if (st.phase === "question" && out.known) {
      const a = await s.get(`a/${st.q}/${pid}`, { type: "json" });
      out.myChoice = a ? a.choice : null;
    }
  }
  return out;
}

async function join(s, body) {
  const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 20);
  if (!name) return json({ error: "Enter a name" }, 400);
  const all = await roster(s);
  // Same name = same player, so anyone who drops out can rejoin with their score intact.
  const existing = all.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existing) return json({ pid: existing.pid, name: existing.name, rejoined: true });
  if (all.length >= MAX_PLAYERS) return json({ error: "Sorry, the quiz is full" }, 409);
  const pid = crypto.randomUUID();
  await s.set(`p/${pid}/${encodeURIComponent(name)}`, "1");
  return json({ pid, name });
}

async function answer(s, body) {
  const t = Date.now();
  const st = await getState(s);
  if (st.phase !== "question") return json({ error: "Not taking answers right now" }, 409);
  if (t > st.endsAt + GRACE_MS) return json({ error: "Too late – time's up!" }, 409);
  const q = QUESTIONS[st.q];
  const choice = Number(body.choice);
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return json({ error: "Bad choice" }, 400);
  const pid = String(body.pid || "");
  if (!pid || !(await s.list({ prefix: `p/${pid}/` })).blobs.length) return json({ error: "Please join first" }, 403);
  const key = `a/${st.q}/${pid}`;
  if (await s.get(key)) return json({ error: "Already answered" }, 409);
  await s.setJSON(key, { choice, t });
  return json({ ok: true, choice });
}

async function host(s, cmd) {
  const now = Date.now();
  if (cmd === "reset") {
    const { blobs } = await s.list();
    await Promise.all(blobs.map((b) => s.delete(b.key)));
    await s.setJSON("state", blank());
    return json({ ok: true });
  }
  const st = await getState(s);
  if (cmd === "next") {
    if (st.phase === "question" || st.phase === "preview") return json({ error: "Finish this question first" }, 409);
    if (st.q + 1 >= QUESTIONS.length) {
      st.phase = "final";
    } else {
      // Step 1: show the question on its own (no options, no timer)
      st.q += 1;
      st.phase = "preview";
      st.startedAt = 0;
      st.endsAt = 0;
      st.last = {};
      st.dist = null;
    }
  } else if (cmd === "open") {
    // Step 2: show the options and start the timer
    if (st.phase !== "preview") return json({ ok: true, note: "not in preview" });
    st.phase = "question";
    st.startedAt = now;
    st.endsAt = now + QUESTION_SECONDS * 1000;
  } else if (cmd === "reveal") {
    if (st.phase !== "question") return json({ ok: true, note: "already revealed" });
    await score(s, st);
  } else if (cmd === "leaderboard") {
    if (st.phase === "reveal") st.phase = "leaderboard";
  } else if (cmd === "final") {
    if (st.phase === "question") await score(s, st);
    st.phase = "final";
  } else {
    return json({ error: "Unknown command" }, 400);
  }
  await s.setJSON("state", st);
  return json({ ok: true });
}

async function score(s, st) {
  const q = QUESTIONS[st.q];
  const players = await roster(s);
  for (const p of players) if (!st.scores[p.pid]) st.scores[p.pid] = { name: p.name, score: 0 };
  const { blobs } = await s.list({ prefix: `a/${st.q}/` });
  const answers = await Promise.all(
    blobs.map(async (b) => [b.key.split("/")[2], await s.get(b.key, { type: "json" })])
  );
  const dur = Math.max(1, st.endsAt - st.startedAt);
  const dist = q.options.map(() => 0);
  st.last = {};
  for (const [pid, a] of answers) {
    if (!a || !st.scores[pid]) continue;
    dist[a.choice] = (dist[a.choice] || 0) + 1;
    const correct = a.choice === q.answer;
    const remaining = Math.max(0, Math.min(dur, st.endsAt - a.t));
    const pts = correct ? BASE_POINTS + Math.round((SPEED_BONUS * remaining) / dur) : 0;
    st.scores[pid].score += pts;
    st.last[pid] = { choice: a.choice, correct, pts };
  }
  st.dist = dist;
  st.phase = "reveal";
}
