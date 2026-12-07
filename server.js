// Render用 Node.js / Express API
// RenderのEnvironmentにDATABASE_URLとFRONTEND_ORIGINを設定してください。
const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
});

const allowedOrigin = process.env.FRONTEND_ORIGIN || '*';
app.use(cors({
  origin: allowedOrigin === '*' ? '*' : allowedOrigin.split(',').map(x => x.trim()),
  allowedHeaders: ['authorization', 'content-type'],
  methods: ['GET', 'POST', 'OPTIONS'],
}));
app.use(express.json({ limit: '3mb' }));

const makeId = () => crypto.randomUUID();
const sendError = (res, status, message) => res.status(status).json({ error: message });

async function getUser(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const result = await pool.query('SELECT id, nickname FROM users WHERE token = $1', [token]);
  return result.rows[0] || null;
}
async function isMember(roomId, userId) {
  const result = await pool.query('SELECT 1 FROM room_members WHERE room_id=$1 AND user_id=$2', [roomId, userId]);
  return result.rowCount > 0;
}

app.get('/', (_req, res) => res.json({ ok: true, service: 'Minna Talk API' }));
app.get('/health', (_req, res) => res.json({ ok: true }));

// ゲスト登録
app.post('/api/guest', async (req, res) => {
  try {
    const nickname = String(req.body.nickname || 'ゲスト').trim().slice(0, 24) || 'ゲスト';
    const id = makeId();
    const token = makeId() + makeId();
    await pool.query('INSERT INTO users(id,nickname,token) VALUES($1,$2,$3)', [id, nickname, token]);
    res.json({ token, user: { id, nickname } });
  } catch (e) { console.error(e); sendError(res, 500, 'ゲスト登録に失敗しました'); }
});

// ここから下はログイン済みユーザー向け
app.use('/api', async (req, res, next) => {
  if (req.path === '/guest') return next();
  try {
    req.me = await getUser(req);
    if (!req.me) return sendError(res, 401, 'ログインしてください');
    next();
  } catch (e) { console.error(e); sendError(res, 500, '認証エラー'); }
});

app.get('/api/bootstrap', async (req, res) => {
  try {
    const [rooms, friends, incoming] = await Promise.all([
      pool.query(`SELECT r.id,r.name,r.is_group AS "group",
        (SELECT text FROM messages WHERE room_id=r.id ORDER BY created_at DESC LIMIT 1) AS last
        FROM room_members rm JOIN rooms r ON r.id=rm.room_id
        WHERE rm.user_id=$1 ORDER BY r.created_at DESC`, [req.me.id]),
      pool.query(`SELECT u.id,u.nickname FROM friends f JOIN users u ON u.id=f.friend_id WHERE f.user_id=$1`, [req.me.id]),
      pool.query(`SELECT c.id,c.room_id,c.kind,u.nickname FROM calls c JOIN users u ON u.id=c.caller_id
        WHERE c.callee_id=$1 AND c.status='ringing' ORDER BY c.created_at DESC LIMIT 5`, [req.me.id]),
    ]);
    res.json({ rooms: rooms.rows, friends: friends.rows, incomingCalls: incoming.rows });
  } catch (e) { console.error(e); sendError(res, 500, 'データ取得に失敗しました'); }
});


app.post('/api/friends', async (req, res) => {
  try {
    const key = String(req.body.userId || '').trim();

    if (!key) {
      return sendError(res, 400, 'ニックネームまたはユーザーIDを入力してください');
    }

    const found = await pool.query(
      'SELECT id,nickname FROM users WHERE id=$1 OR nickname=$1 LIMIT 1',
      [key]
    );

    const friend = found.rows[0];

    if (!friend) {
      return sendError(res, 404, 'ユーザーが見つかりません');
    }

    if (friend.id === req.me.id) {
      return sendError(res, 400, '自分自身は追加できません');
    }

    await pool.query(
      'INSERT INTO friends(user_id,friend_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [req.me.id, friend.id]
    );

    res.json({ friend });
  } catch (e) {
    console.error(e);
    sendError(res, 500, '友だち追加に失敗しました');
  }
});


app.post('/api/direct-room', async (req, res) => {
  const client = await pool.connect();

  try {
    const friendId = String(req.body.friendId || '');

    if (!friendId || friendId === req.me.id) {
      return sendError(res, 400, '相手を指定してください');
    }

    await client.query('BEGIN');

    const friend = await client.query(
      'SELECT id,nickname FROM users WHERE id=$1',
      [friendId]
    );

    if (!friend.rows[0]) {
      await client.query('ROLLBACK');
      return sendError(res, 404, 'ユーザーが見つかりません');
    }

    const existing = await client.query(`
      SELECT r.id,r.name,r.is_group AS "group"
      FROM rooms r
      JOIN room_members a ON a.room_id=r.id AND a.user_id=$1
      JOIN room_members b ON b.room_id=r.id AND b.user_id=$2
      WHERE r.is_group=false
        AND (SELECT COUNT(*) FROM room_members x WHERE x.room_id=r.id)=2
      LIMIT 1
    `, [req.me.id, friendId]);

    if (existing.rows[0]) {
      await client.query('COMMIT');
      return res.json({ room: existing.rows[0] });
    }

    const id = makeId();
    const name = friend.rows[0].nickname;

    await client.query(
      'INSERT INTO rooms(id,name,is_group,owner_id) VALUES($1,$2,false,$3)',
      [id, name, req.me.id]
    );

    await client.query(
      'INSERT INTO room_members(room_id,user_id) VALUES($1,$2),($1,$3)',
      [id, req.me.id, friendId]
    );

    await client.query('COMMIT');

    res.json({
      room: { id, name, group: false, messages: [] }
    });
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Rollback failed:', rollbackError);
    }

    console.error(e);

    if (!res.headersSent) {
      sendError(res, 500, 'トークを作成できませんでした');
    }
  } finally {
    client.release();
  }
});

app.post('/api/rooms', async (req, res) => {
  const client = await pool.connect();
  try {
    const id = makeId();
    const name = String(req.body.name || 'トーク').slice(0, 60);
    const group = !!req.body.group;
    await client.query('BEGIN');
    await client.query('INSERT INTO rooms(id,name,is_group,owner_id) VALUES($1,$2,$3,$4)', [id, name, group, req.me.id]);
    await client.query('INSERT INTO room_members(room_id,user_id) VALUES($1,$2)', [id, req.me.id]);
    await client.query('COMMIT');
    res.json({ room: { id, name, group, messages: [] } });
  } catch (e) { await client.query('ROLLBACK'); console.error(e); sendError(res, 500, 'トーク作成に失敗しました'); }
  finally { client.release(); }
});

app.post('/api/rooms/:roomId/invite', async (req, res) => {
  try {
    const room = req.params.roomId;
    if (!await isMember(room, req.me.id)) return sendError(res, 403, '参加者のみ招待できます');
    const key = String(req.body.user || '').trim();
    const found = await pool.query('SELECT id,nickname FROM users WHERE id=$1 OR nickname=$1 LIMIT 1', [key]);
    const friend = found.rows[0];
    if (!friend) return sendError(res, 404, 'ユーザーが見つかりません');
    await pool.query('INSERT INTO room_members(room_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [room, friend.id]);
    res.json({ ok: true, friend });
  } catch (e) { console.error(e); sendError(res, 500, '招待に失敗しました'); }
});

app.get('/api/rooms/:roomId/messages', async (req, res) => {
  try {
    const room = req.params.roomId;
    if (!await isMember(room, req.me.id)) return sendError(res, 403, 'このトークには参加していません');
    const result = await pool.query(`SELECT m.id,m.text,m.image,m.created_at AS "createdAt",u.id AS "userId",u.nickname
      FROM messages m JOIN users u ON u.id=m.user_id WHERE m.room_id=$1 ORDER BY m.created_at LIMIT 200`, [room]);
    res.json({ messages: result.rows });
  } catch (e) { console.error(e); sendError(res, 500, 'メッセージ取得に失敗しました'); }
});
app.post('/api/rooms/:roomId/messages', async (req, res) => {
  try {
    const room = req.params.roomId;
    if (!await isMember(room, req.me.id)) return sendError(res, 403, 'このトークには参加していません');
    const text = String(req.body.text || '').slice(0, 3000);
    const image = req.body.image || null;
    if (image && (typeof image !== 'string' || image.length > 2_000_000)) return sendError(res, 413, '画像が大きすぎます');
    const id = makeId();
    const result = await pool.query(`INSERT INTO messages(id,room_id,user_id,text,image) VALUES($1,$2,$3,$4,$5)
      RETURNING created_at AS "createdAt"`, [id, room, req.me.id, text, image]);
    res.json({ message: { id, text, image, userId: req.me.id, nickname: req.me.nickname, createdAt: result.rows[0].createdAt } });
  } catch (e) { console.error(e); sendError(res, 500, '送信に失敗しました'); }
});

app.post('/api/rooms/:roomId/read', async (req, res) => {
  try {
    const room = req.params.roomId;
    if (!await isMember(room, req.me.id)) return sendError(res, 403, '参加者のみ利用できます');
    await pool.query(`INSERT INTO read_receipts(room_id,user_id,last_read_at) VALUES($1,$2,NOW())
      ON CONFLICT(room_id,user_id) DO UPDATE SET last_read_at=NOW()`, [room, req.me.id]);
    const result = await pool.query(`SELECT u.nickname,rr.last_read_at AS "lastReadAt" FROM read_receipts rr
      JOIN users u ON u.id=rr.user_id WHERE rr.room_id=$1`, [room]);
    res.json({ receipts: result.rows });
  } catch (e) { console.error(e); sendError(res, 500, '既読情報を取得できません'); }
});

app.post('/api/rooms/:roomId/calls', async (req, res) => {
  try {
    const room = req.params.roomId;
    if (!await isMember(room, req.me.id)) return sendError(res, 403, '参加者のみ利用できます');
    const target = await pool.query('SELECT user_id FROM room_members WHERE room_id=$1 AND user_id<>$2 LIMIT 1', [room, req.me.id]);
    if (!target.rows[0]) return sendError(res, 400, '通話相手がこのトークに参加していません。先に「＋招待」で招待してください。');
    const id = makeId();
    const kind = req.body.kind === 'video' ? 'video' : 'audio';
    await pool.query(`INSERT INTO calls(id,room_id,caller_id,callee_id,kind,status) VALUES($1,$2,$3,$4,$5,'ringing')`, [id, room, req.me.id, target.rows[0].user_id, kind]);
    res.json({ call: { id, calleeId: target.rows[0].user_id, kind } });
  } catch (e) { console.error(e); sendError(res, 500, '通話を開始できません'); }
});

app.get('/api/calls/:callId', async (req, res) => {
  try {
    const id = req.params.callId;
    const call = await pool.query('SELECT * FROM calls WHERE id=$1 AND (caller_id=$2 OR callee_id=$2)', [id, req.me.id]);
    if (!call.rows[0]) return sendError(res, 404, '通話がありません');
    const signals = await pool.query('SELECT id,payload,from_user AS "fromUser" FROM call_signals WHERE call_id=$1 AND to_user=$2 ORDER BY created_at', [id, req.me.id]);
    await pool.query('DELETE FROM call_signals WHERE call_id=$1 AND to_user=$2', [id, req.me.id]);
    res.json({ call: call.rows[0], signals: signals.rows.map(x => ({ ...x, payload: typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload })) });
  } catch (e) { console.error(e); sendError(res, 500, '通話情報を取得できません'); }
});
app.post('/api/calls/:callId', async (req, res) => {
  try {
    const id = req.params.callId;
    const b = req.body || {};
    if (b.action === 'end') {
      await pool.query(`UPDATE calls SET status='ended' WHERE id=$1 AND (caller_id=$2 OR callee_id=$2)`, [id, req.me.id]);
      return res.json({ ok: true });
    }
    if (b.action === 'accept') {
      await pool.query(`UPDATE calls SET status='active' WHERE id=$1 AND callee_id=$2`, [id, req.me.id]);
      return res.json({ ok: true });
    }
    if (b.payload) {
      const call = await pool.query('SELECT caller_id,callee_id FROM calls WHERE id=$1', [id]);
      const c = call.rows[0];
      if (!c || (c.caller_id !== req.me.id && c.callee_id !== req.me.id)) return sendError(res, 403, '権限がありません');
      const to = c.caller_id === req.me.id ? c.callee_id : c.caller_id;
      await pool.query('INSERT INTO call_signals(id,call_id,from_user,to_user,payload) VALUES($1,$2,$3,$4,$5)', [makeId(), id, req.me.id, to, JSON.stringify(b.payload)]);
      return res.json({ ok: true });
    }
    sendError(res, 400, '操作が指定されていません');
  } catch (e) { console.error(e); sendError(res, 500, '通話操作に失敗しました'); }
});

app.use((err, _req, res, _next) => {
  console.error(err);
  sendError(res, 500, 'サーバーエラー');
});

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      nickname TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_group BOOLEAN NOT NULL DEFAULT FALSE,
      owner_id TEXT NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(room_id,user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      text TEXT,
      image TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS friends (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(user_id,friend_id)
    );

    CREATE TABLE IF NOT EXISTS read_receipts (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(room_id,user_id)
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      caller_id TEXT NOT NULL REFERENCES users(id),
      callee_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ringing',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS call_signals (
      id TEXT PRIMARY KEY,
      call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
      from_user TEXT NOT NULL REFERENCES users(id),
      to_user TEXT NOT NULL REFERENCES users(id),
      payload TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS messages_room_created_idx
      ON messages(room_id,created_at);

    CREATE INDEX IF NOT EXISTS calls_callee_status_idx
      ON calls(callee_id,status);
  `);
}

const port = process.env.PORT || 3000;

initializeDatabase()
  .then(() => {
    console.log('Database tables ready');
    app.listen(port, () => {
      console.log(`Minna Talk API listening on ${port}`);
    });
  })
  .catch(error => {
    console.error('Database initialization failed:', error);
    process.exit(1);
  });
