// Physics Seven a Day: per-user progress, stored in Netlify Blobs.
// POST /api/physics  { action: "load" | "save", user, pin, res?, missed? }
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Names are case-insensitive: "Cameron" and "cameron" are the same person.
const cleanName = (u) => String(u || "").trim().toLowerCase().replace(/[^a-z0-9 _-]/g, "").replace(/\s+/g, "-").slice(0, 24);
const pinHash = (user, pin) => crypto.createHash("sha256").update(`physics7:${user}:${pin}`).digest("hex");

export default async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }

  const display = String(body.user || "").trim().slice(0, 24);
  const user = cleanName(body.user);
  const pin = String(body.pin || "").trim();
  if (!user || !/^\d{4}$/.test(pin)) return json({ error: "Enter a name and a 4-digit PIN." }, 400);

  const store = getStore("physics7");
  const rec = await store.get(user, { type: "json" });
  if (rec && rec.pin !== pinHash(user, pin)) return json({ error: "That PIN doesn't match this name." }, 401);

  if (body.action === "load") {
    if (!rec) {
      const fresh = { name: display, pin: pinHash(user, pin), res: {}, missed: [], created: Date.now() };
      await store.setJSON(user, fresh);
      return json({ user: display, res: {}, missed: [], isNew: true });
    }
    return json({ user: rec.name || display, res: rec.res || {}, missed: rec.missed || [] });
  }

  if (body.action === "save") {
    if (!rec) return json({ error: "Unknown user" }, 404);
    const res = body.res && typeof body.res === "object" && !Array.isArray(body.res) ? body.res : {};
    const missed = Array.isArray(body.missed) ? body.missed.slice(0, 500).map(String) : [];
    if (JSON.stringify(res).length > 250000) return json({ error: "Too much data" }, 413);
    await store.setJSON(user, { ...rec, res, missed, updated: Date.now() });
    return json({ ok: true });
  }

  return json({ error: "Unknown action" }, 400);
};

export const config = { path: "/api/physics" };
