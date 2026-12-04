// netlify/functions/comments.js
// Per-game comments for the 92 Club graphs page, stored in Netlify Blobs.
//   GET  /.netlify/functions/comments?round=december&game=3
//   POST /.netlify/functions/comments   { round, game, name, text }
const { getStore, connectLambda } = require('@netlify/blobs');
const crypto = require('crypto');

const PLAYERS = ['Kirk Walsh','Lee May','Mike Budd','Richard Boyce','Jordy Chalmers','Steve Kenna','Cameron Walsh','James Boyce','Cathy & Oliver','Lee Grainger','Jason Parsons','Dave Budd','Elliot Walsh'];
const MAX_LEN = 500, MAX_COMMENTS = 200;
const MAX_FAILS = 8, LOCK_MS = 15 * 60 * 1000;
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex');
const slug = (n) => n.toLowerCase().replace(/[^a-z]/g, '');
const json = (code, obj) => ({ statusCode: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });

exports.handler = async (event) => {
  try {
    connectLambda(event);
    const store = getStore('92-club-comments');
    const pins = getStore('92-club-pins');
    const q = event.queryStringParameters || {};

    // PIN status check: ?check=Kirk%20Walsh  ->  { hasPin: true/false }
    if (event.httpMethod === 'GET' && q.check) {
      if (!PLAYERS.includes(q.check)) return json(400, { error: 'Unknown player' });
      return json(200, { hasPin: !!(await pins.get(slug(q.check), { type: 'json' })) });
    }
    const src = event.httpMethod === 'POST' ? JSON.parse(event.body || '{}') : (event.queryStringParameters || {});
    const round = String(src.round || '').toLowerCase();
    const game = parseInt(src.game, 10);
    if (!/^[a-z]{3,12}$/.test(round) || !(game >= 1 && game <= 30)) return json(400, { error: 'Bad round/game' });
    const key = `${round}-game-${game}`;
    const list = (await store.get(key, { type: 'json' })) || [];

    if (event.httpMethod === 'GET') return json(200, { comments: list });

    if (event.httpMethod === 'POST') {
      const name = String(src.name || '');
      const text = String(src.text || '').trim().slice(0, MAX_LEN);
      if (!PLAYERS.includes(name)) return json(400, { error: 'Unknown player' });
      if (!text) return json(400, { error: 'Empty comment' });
      const pin = String(src.pin || '');
      if (!/^\d{4,6}$/.test(pin)) return json(400, { error: 'PIN must be 4 to 6 digits' });
      const rec = await pins.get(slug(name), { type: 'json' });
      if (!rec) {
        // first time: this PIN claims the name
        const salt = crypto.randomBytes(16).toString('hex');
        await pins.setJSON(slug(name), { salt, hash: hashPin(pin, salt), fails: 0, lockUntil: 0 });
      } else {
        if (rec.lockUntil && rec.lockUntil > Date.now()) return json(429, { error: 'Too many wrong PINs. Try again in a few minutes.' });
        const ok = crypto.timingSafeEqual(Buffer.from(hashPin(pin, rec.salt), 'hex'), Buffer.from(rec.hash, 'hex'));
        if (!ok) {
          rec.fails = (rec.fails || 0) + 1;
          if (rec.fails >= MAX_FAILS) { rec.lockUntil = Date.now() + LOCK_MS; rec.fails = 0; }
          await pins.setJSON(slug(name), rec);
          return json(401, { error: 'Wrong PIN' });
        }
        if (rec.fails || rec.lockUntil) { rec.fails = 0; rec.lockUntil = 0; await pins.setJSON(slug(name), rec); }
      }
      list.push({ name, text, ts: Date.now() });
      await store.setJSON(key, list.slice(-MAX_COMMENTS));
      return json(200, { comments: list.slice(-MAX_COMMENTS) });
    }
    return json(405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return json(500, { error: 'Server error' });
  }
};
