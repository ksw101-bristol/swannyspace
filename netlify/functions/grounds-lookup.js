// netlify/functions/grounds-lookup.js
// Pulls every club + home venue for one API-Football league (one API call, fast),
// then YOUR BROWSER geocodes each venue with Photon (OpenStreetMap), so the
// function never runs long enough to time out.
//   /.netlify/functions/grounds-lookup?league=50

const KEY_ENV = "API_FOOTBALL_KEY"; // same env var as england-leagues.js
const SEASON = 2026;

const LEAGUES = {
  39: "Premier League", 40: "Championship", 41: "League One", 42: "League Two",
  43: "National League", 50: "National League North", 51: "National League South",
  58: "Isthmian Premier", 59: "Northern Premier", 931: "Southern Premier Central", 60: "Southern Premier South",
};

export default async (req) => {
  const league = Number(new URL(req.url).searchParams.get("league"));
  if (!LEAGUES[league]) {
    const links = Object.entries(LEAGUES)
      .map(([id, n]) => `<li><a href="?league=${id}">${n} (${id})</a></li>`).join("");
    return page(`<h1>Grounds lookup</h1><p>Pick a league:</p><ul>${links}</ul>`);
  }

  const key = process.env[KEY_ENV];
  if (!key) return page(`<p>No key in env var <b>${KEY_ENV}</b>.</p>`);

  const r = await fetch(`https://v3.football.api-sports.io/teams?league=${league}&season=${SEASON}`, {
    headers: { "x-apisports-key": key },
  });
  const data = await r.json();
  if (data.errors && Object.keys(data.errors).length)
    return page(`<pre>${esc(JSON.stringify(data.errors, null, 2))}</pre>`);

  const teams = (data.response || []).map(({ team, venue }) => ({
    league_id: league, team_id: team.id, team: team.name,
    venue_id: venue?.id ?? "", venue: venue?.name ?? "", address: venue?.address ?? "", city: venue?.city ?? "",
  }));
  if (!teams.length) return page(`<p>No teams returned for league ${league}, season ${SEASON}.</p>`);

  return page(`
    <h1>${LEAGUES[league]} – ${teams.length} clubs</h1>
    <p id="status">Looking up grounds…</p>
    <button id="copy" disabled>Copy CSV</button>
    <table><thead><tr><th>Club</th><th>Venue</th><th>Lat, Lng</th><th>OSM match</th><th></th></tr></thead><tbody id="rows"></tbody></table>
    <script>
      const teams = ${JSON.stringify(teams).replace(/</g, "\\u003c")};
      ${CLIENT_JS}
    </script>`);
};

// Runs in the browser
const CLIENT_JS = `
const UK_BBOX = "-8.7,49.8,1.9,60.9";
const GROUND_TYPES = ["stadium", "pitch", "sports_centre", "track"];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = (s) => { const d = document.createElement("textarea"); d.innerHTML = s ?? ""; return d.value; };

// Two free OpenStreetMap search services. Nominatim allows 1 request a second;
// Photon is the fallback. Each returns {lat, lng, name, kind, place} or null.
const SERVICES = [
  async (q) => {
    const res = await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=gb&q=" + encodeURIComponent(q));
    if (!res.ok) throw new Error("busy");
    const h = (await res.json())[0];
    return h ? { lat: +h.lat, lng: +h.lon, name: h.name || "?", kind: h.type, place: (h.display_name || "").split(",").slice(1, 3).join(",").trim() } : null;
  },
  async (q) => {
    const res = await fetch("https://photon.komoot.io/api/?limit=1&bbox=" + UK_BBOX + "&q=" + encodeURIComponent(q));
    if (!res.ok) throw new Error("busy");
    const f = (await res.json()).features?.[0];
    if (!f) return null;
    const p = f.properties || {};
    return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], name: p.name || "?", kind: p.osm_value, place: p.city || "" };
  },
];

// Try each service, 1.5s apart, with a longer wait and second go if both are busy
async function search(q) {
  for (let round = 0; round < 2; round++) {
    for (const svc of SERVICES) {
      await sleep(round ? 8000 : 1500);
      try { return { hit: await svc(q) }; } catch (e) {}
    }
  }
  return { failed: true };
}

async function geocode(t) {
  t.venue = decode(t.venue); t.address = decode(t.address); t.city = decode(t.city);
  const queries = [[t.venue, t.city].filter(Boolean).join(", "), t.team + " football club"].filter(Boolean);
  for (const q of queries) {
    const r = await search(q);
    if (r.failed) { t.lat = ""; t.lng = ""; t.osm_match = "lookup failed (services busy)"; t.confidence = "Missing"; return; }
    if (!r.hit) continue;
    const h = r.hit;
    t.lat = h.lat.toFixed(4); t.lng = h.lng.toFixed(4);
    t.osm_match = h.name + " (" + (h.kind || "?") + (h.place ? ", " + h.place : "") + ")";
    t.confidence = GROUND_TYPES.includes(h.kind) && q === queries[0] ? "Auto" : "Check";
    return;
  }
  t.lat = ""; t.lng = ""; t.osm_match = "no match"; t.confidence = "Missing";
}

function render() {
  document.getElementById("rows").innerHTML = teams.map((t) =>
    '<tr class="' + (t.confidence === "Auto" || !t.confidence ? "" : "flag") + '"><td>' + esc(t.team) +
    "</td><td>" + esc(t.venue) + "<br><small>" + esc(t.city) + "</small></td><td>" +
    (t.lat ? '<a href="https://www.google.com/maps?q=' + t.lat + "," + t.lng + '">' + t.lat + ", " + t.lng + "</a>" : (t.confidence ? "—" : "…")) +
    "</td><td><small>" + esc(t.osm_match) + "</small></td><td>" + (t.confidence ?? "") + "</td></tr>").join("");
}

const cols = ["league_id","team_id","team","venue_id","venue","address","city","lat","lng","osm_match","confidence"];
const cell = (v) => { const s = String(v ?? ""); return /[",\\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const copyBtn = document.getElementById("copy");
const retryBtn = document.createElement("button");
retryBtn.textContent = "Retry missing";
retryBtn.style.marginLeft = "8px";
retryBtn.hidden = true;
copyBtn.after(retryBtn);

async function run(list) {
  copyBtn.disabled = true; retryBtn.hidden = true;
  render();
  for (let i = 0; i < list.length; i++) {
    await geocode(list[i]);
    document.getElementById("status").textContent = "Looked up " + (i + 1) + " of " + list.length + "…";
    render();
  }
  const flagged = teams.filter((t) => t.confidence !== "Auto").length;
  const missing = teams.filter((t) => t.confidence === "Missing").length;
  document.getElementById("status").textContent = "Done. " + flagged + " need a manual check" + (missing ? " (" + missing + " missing)." : ".");
  const csv = [cols.join(","), ...teams.map((t) => cols.map((c) => cell(t[c])).join(","))].join("\\n");
  copyBtn.disabled = false; copyBtn.textContent = "Copy CSV";
  copyBtn.onclick = () => navigator.clipboard.writeText(csv).then(() => (copyBtn.textContent = "Copied ✓"));
  retryBtn.hidden = !missing;
}
retryBtn.onclick = () => run(teams.filter((t) => t.confidence === "Missing"));
run(teams);
`;

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
function page(inner) {
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Grounds lookup</title>
     <style>body{font:14px system-ui;margin:16px}table{border-collapse:collapse;width:100%;margin-top:12px}
     td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}th{background:#f3f3f3}
     tr.flag{background:#fff4e0}button{font-size:16px;padding:8px 14px}</style>${inner}`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
}
