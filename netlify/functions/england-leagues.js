// netlify/functions/england-leagues.js
// One-off check: which English leagues does API-Football cover this season?
// Open https://swannyspace.com/.netlify/functions/england-leagues on your phone.
// Uses ONE API call per page load.

const KEY_ENV = "API_FOOTBALL_KEY"; // <-- change to the env var name your scores function uses

export default async () => {
  const key = process.env[KEY_ENV];
  if (!key) return html(`<p>No API key found in env var <b>${KEY_ENV}</b>. Change KEY_ENV to match your scores function.</p>`);

  const res = await fetch("https://v3.football.api-sports.io/leagues?country=England&current=true", {
    headers: { "x-apisports-key": key },
  });
  const data = await res.json();

  if (data.errors && Object.keys(data.errors).length) {
    return html(`<p>API error:</p><pre>${esc(JSON.stringify(data.errors, null, 2))}</pre>`);
  }

  const rows = (data.response || [])
    .map(({ league, seasons }) => {
      const s = (seasons || []).find((x) => x.current) || {};
      const c = s.coverage || {};
      return {
        id: league.id,
        name: league.name,
        type: league.type,
        season: s.year ?? "",
        start: s.start ?? "",
        standings: c.standings ? "Yes" : "No",
      };
    })
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));

  const body = `
    <h1>API-Football: England (${rows.length} competitions)</h1>
    <p>Requests left today: ${esc(res.headers.get("x-ratelimit-requests-remaining") ?? "n/a")}</p>
    <table>
      <tr><th>ID</th><th>Competition</th><th>Type</th><th>Season</th><th>Standings</th></tr>
      ${rows.map((r) => `<tr><td>${r.id}</td><td>${esc(r.name)}</td><td>${r.type}</td><td>${r.season}</td><td>${r.standings}</td></tr>`).join("")}
    </table>`;
  return html(body);
};

function html(inner) {
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
     <title>England leagues</title>
     <style>body{font:14px system-ui;margin:16px}table{border-collapse:collapse;width:100%}
     td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}th{background:#f3f3f3}</style>${inner}`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}
