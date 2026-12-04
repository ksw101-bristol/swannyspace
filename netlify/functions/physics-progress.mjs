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

  // ---- Admin: list everyone's progress, or delete a user. Needs PHYSICS_ADMIN_KEY set in Netlify. ----
  if (body.action === "admin" || body.action === "admin-delete") {
    const key = process.env.PHYSICS_ADMIN_KEY || "";
    if (!key) return json({ error: "Admin isn't set up yet: add PHYSICS_ADMIN_KEY in Netlify's environment variables, then redeploy." }, 503);
    const h = (s) => crypto.createHash("sha256").update(String(s)).digest();
    if (!crypto.timingSafeEqual(h(body.key || ""), h(key))) return json({ error: "Wrong admin key." }, 401);
    const store = getStore("physics7");
    if (body.action === "admin-delete") {
      const u = cleanName(body.user);
      if (!u) return json({ error: "No user given" }, 400);
      await store.delete(u);
      return json({ ok: true });
    }
    const { blobs } = await store.list();
    const users = await Promise.all(blobs.map(async (b) => {
      const r = await store.get(b.key, { type: "json" });
      return r ? { id: b.key, name: r.name || b.key, created: r.created || null, updated: r.updated || null, res: r.res || {}, missed: r.missed || [] } : null;
    }));
    return json({ users: users.filter(Boolean) });
  }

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
