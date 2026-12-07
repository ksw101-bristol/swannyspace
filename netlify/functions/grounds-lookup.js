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

// One request at a time, ~1.2s apart, retrying when Photon says "slow down"
async function photon(q) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(attempt ? 4000 * attempt : 1200);
    try {
      const res = await fetch("https://photon.komoot.io/api/?limit=1&bbox=" + UK_BBOX + "&q=" + encodeURIComponent(q));
      if (res.ok) return await res.json();
    } catch (e) {}
  }
  throw new Error("rate limited");
}

async function geocode(t) {
  t.venue = decode(t.venue); t.address = decode(t.address); t.city = decode(t.city);
  const queries = [[t.venue, t.city].filter(Boolean).join(", "), t.team + " football club"].filter(Boolean);
  for (const q of queries) {
    try {
      const f = (await photon(q)).features?.[0];
      if (!f) continue;
      const [lng, lat] = f.geometry.coordinates, p = f.properties || {};
      t.lat = lat.toFixed(4); t.lng = lng.toFixed(4);
      t.osm_match = (p.name ?? "?") + " (" + (p.osm_value ?? "?") + (p.city ? ", " + p.city : "") + ")";
      t.confidence = GROUND_TYPES.includes(p.osm_value) && q === queries[0] ? "Auto" : "Check";
      return;
    } catch (e) { t.osm_match = "lookup failed (rate limited)"; t.lat = ""; t.lng = ""; t.confidence = "Missing"; return; }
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

(async () => {
  render();
  for (let i = 0; i < teams.length; i++) {
    await geocode(teams[i]);
    document.getElementById("status").textContent = "Looked up " + (i + 1) + " of " + teams.length + "…";
    render();
  }
  const flagged = teams.filter((t) => t.confidence !== "Auto").length;
  document.getElementById("status").textContent = "Done. " + flagged + " need a manual check.";
  const cols = ["league_id","team_id","team","venue_id","venue","address","city","lat","lng","osm_match","confidence"];
  const cell = (v) => { const s = String(v ?? ""); return /[",\\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = [cols.join(","), ...teams.map((t) => cols.map((c) => cell(t[c])).join(","))].join("\\n");
  const btn = document.getElementById("copy");
  btn.disabled = false;
  btn.onclick = () => navigator.clipboard.writeText(csv).then(() => (btn.textContent = "Copied ✓"));
})();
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
