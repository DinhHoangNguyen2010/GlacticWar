require('dotenv').config();
const path = require('path');
const express = require('express');
const http = require('http');
const cors = require('cors');
const mongoose = require('mongoose');
const { Server } = require('socket.io');

const PlayerProfile = require('./models/PlayerProfile');
const GameRoom = require('./models/GameRoom');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingInterval: 10000,
  pingTimeout: 8000
});

const PORT = process.env.PORT || 10000;
const MONGODB_URI = process.env.MONGODB_URI || '';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let dbConnected = false;
const memProfiles = new Map();
const memRooms = new Map(); // roomCode -> roomObj
const activeRoomPlayers = new Map(); // roomId -> Map(socketId -> playerState)
const socketSession = new Map(); // socketId -> { uid, roomId, roomCode }

async function connectDatabase() {
  if (!MONGODB_URI) {
    console.warn('[DB] MONGODB_URI chưa được cấu hình — chạy tạm bằng RAM (hãy thêm MONGODB_URI trên Render).');
    return;
  }
  try {
    await mongoose.connect(MONGODB_URI, {
      serverSelectionTimeoutMS: 8000
    });
    dbConnected = true;
    console.log('[DB] Đã kết nối MongoDB Atlas thành công!');
  } catch (err) {
    dbConnected = false;
    console.error('[DB] Lỗi kết nối MongoDB:', err.message);
  }
}

function normalizeCode(raw = '') {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^ROOM_/, '');
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function getPlayersArray(roomId) {
  const m = activeRoomPlayers.get(roomId);
  if (!m) return [];
  return Array.from(m.values());
}

async function getRoomByCode(code) {
  const clean = normalizeCode(code);
  if (!clean) return null;
  if (dbConnected) {
    const doc = await GameRoom.findOne({ roomCode: clean, status: 'active' }).lean();
    if (doc) return doc;
  }
  return memRooms.get(clean) || null;
}

async function saveRoomRecord(roomObj) {
  roomObj.updatedAt = Date.now();
  memRooms.set(roomObj.roomCode, roomObj);
  if (dbConnected) {
    await GameRoom.findOneAndUpdate(
      { roomCode: roomObj.roomCode },
      roomObj,
      { upsert: true, new: true }
    );
  }
}

async function listActiveRooms() {
  const roomsMap = new Map();

  // Chỉ hiển thị phòng thực sự còn người chơi trong phiên server hiện tại.
  // Các bản ghi MongoDB cũ sau khi server khởi động lại không được xem là phòng đang mở.
  if (dbConnected) {
    const docs = await GameRoom.find({ status: 'active' })
      .sort({ updatedAt: -1 })
      .lean();

    for (const r of docs) {
      const liveCount = activeRoomPlayers.get(r.roomId)?.size || 0;
      if (liveCount > 0) {
        roomsMap.set(r.roomCode, { ...r, playerCount: liveCount });
      }
    }
  }

  for (const [code, r] of memRooms.entries()) {
    const liveCount = activeRoomPlayers.get(r.roomId)?.size || 0;
    if (r.status === 'active' && liveCount > 0 && !roomsMap.has(code)) {
      roomsMap.set(code, { ...r, playerCount: liveCount });
    }
  }

  return Array.from(roomsMap.values()).slice(0, 30);
}

async function upsertProfile(data) {
  if (!data || !data.uid) return null;
  const existingMem = memProfiles.get(data.uid) || {};
  const merged = {
    ...existingMem,
    ...data,
    level: 1 + Math.floor(Math.max(0, Number(data.exp ?? existingMem.exp ?? 0)) / 500),
    online: true,
    lastSeen: Date.now()
  };
  memProfiles.set(data.uid, merged);

  if (dbConnected) {
    await PlayerProfile.findOneAndUpdate(
      { uid: data.uid },
      merged,
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  return merged;
}

async function removePlayerFromCurrentRoom(socket) {
  const sess = socketSession.get(socket.id);
  if (!sess) return;

  const { roomId, roomCode } = sess;
  socketSession.delete(socket.id);
  socket.leave(roomId);

  const playersMap = activeRoomPlayers.get(roomId);
  if (playersMap) {
    playersMap.delete(socket.id);
    if (playersMap.size === 0) {
      activeRoomPlayers.delete(roomId);

      // Người cuối cùng rời phòng: xóa hẳn phòng khỏi RAM và MongoDB.
      memRooms.delete(roomCode);
      if (dbConnected) {
        await GameRoom.deleteOne({ roomCode }).catch((err) => {
          console.error('[room:cleanup] Không thể xóa phòng:', roomCode, err.message);
        });
      }
    }
  }

  io.to(roomId).emit('room:players', getPlayersArray(roomId));
  io.emit('rooms:updated', await listActiveRooms());

  if (roomCode && dbConnected && sess.uid) {
    await PlayerProfile.updateOne(
      { uid: sess.uid },
      { $set: { currentRoomCode: '', lastSeen: Date.now() } }
    ).catch(() => {});
  }
}

// REST Health & API Endpoints
app.get('/health', (req, res) => {
  res.status(200).json({
    ok: true,
    dbConnected,
    uptime: process.uptime(),
    activeRooms: activeRoomPlayers.size
  });
});

app.get('/api/rooms', async (req, res) => {
  try {
    const rooms = await listActiveRooms();
    res.json({ ok: true, rooms, dbConnected });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/leaderboard', async (req, res) => {
  try {
    if (dbConnected) {
      const top = await PlayerProfile.find({})
        .sort({ kills: -1, wins: -1 })
        .limit(20)
        .lean();
      return res.json({ ok: true, players: top });
    }
    const list = Array.from(memProfiles.values())
      .sort((a, b) => (b.kills || 0) - (a.kills || 0))
      .slice(0, 20);
    res.json({ ok: true, players: list });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/players', async (req, res) => {
  try {
    if (dbConnected) {
      const list = await PlayerProfile.find({})
        .sort({ lastSeen: -1 })
        .limit(30)
        .lean();
      return res.json({ ok: true, players: list });
    }
    res.json({ ok: true, players: Array.from(memProfiles.values()).slice(0, 30) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Socket.IO Real-time Multiplayer & Room Management
io.on('connection', (socket) => {
  socket.emit('server:hello', {
    socketId: socket.id,
    dbConnected,
    ts: Date.now()
  });

  socket.on('ping:check', (clientTs, cb) => {
    if (typeof cb === 'function') cb({ clientTs, serverTs: Date.now() });
  });

  socket.on('profile:sync', async (payload, cb) => {
    try {
      const saved = await upsertProfile(payload || {});
      if (typeof cb === 'function') cb({ ok: true, profile: saved, dbConnected });
    } catch (err) {
      if (typeof cb === 'function') cb({ ok: false, error: err.message });
    }
  });

  socket.on('rooms:list', async (cb) => {
    try {
      const rooms = await listActiveRooms();
      if (typeof cb === 'function') cb({ ok: true, rooms });
    } catch (err) {
      if (typeof cb === 'function') cb({ ok: false, error: err.message });
    }
  });

  socket.on('room:create', async (opts, cb) => {
    try {
      await removePlayerFromCurrentRoom(socket);

      const mode = opts?.mode === 'dungeon' ? 'dungeon' : 'pvp';
      const maxPlayers = mode === 'dungeon' ? 4 : 10;
      const durationSec = mode === 'dungeon' ? 420 : 300;
      let roomCode = normalizeCode(opts?.roomCode || '');
      if (!roomCode) {
        roomCode = generateRoomCode();
        while (await getRoomByCode(roomCode)) {
          roomCode = generateRoomCode();
        }
      }

      const nowTs = Date.now();
      const roomId = `room_${roomCode}`;
      const roomObj = {
        roomId,
        roomCode,
        mode,
        name: String(opts?.name || `Phòng ${roomCode}`).trim().slice(0, 40),
        hostUid: opts?.uid || socket.id,
        hostName: String(opts?.callsign || 'Chiến Binh').trim().slice(0, 24),
        mapId: mode === 'dungeon' ? 'dungeon_depths' : (opts?.mapId || 'cyber_city'),
        bossId: mode === 'dungeon' ? (opts?.bossId || 'titan_boss') : null,
        bossHp: Number(opts?.bossMaxHp || 2800),
        bossMaxHp: Number(opts?.bossMaxHp || 2800),
        bossPhase: 1,
        matchEndsAt: nowTs + durationSec * 1000,
        status: 'active',
        alphaScore: 0,
        omegaScore: 0,
        maxPlayers,
        createdAt: nowTs,
        updatedAt: nowTs
      };

      await saveRoomRecord(roomObj);

      const team = mode === 'dungeon' ? 'alpha' : (opts?.team === 'omega' ? 'omega' : 'alpha');
      const playerEntry = {
        socketId: socket.id,
        uid: opts?.uid || socket.id,
        callsign: roomObj.hostName,
        team,
        charId: opts?.charId || 'vanguard',
        weaponId: opts?.weaponId || 'ar77',
        skinId: opts?.skinId || 'skin_default',
        x: 0,
        y: 0,
        z: mode === 'dungeon' ? -44 : (team === 'alpha' ? -58 : 58),
        vx: 0,
        vz: 0,
        ry: 0,
        animState: 'IDLE',
        hp: Number(opts?.hp || 130),
        maxHp: Number(opts?.maxHp || 130),
        shield: Number(opts?.shield || 80),
        kills: 0,
        deaths: 0,
        damageDealt: 0,
        alive: true,
        updatedAt: Date.now()
      };

      socket.join(roomId);
      if (!activeRoomPlayers.has(roomId)) activeRoomPlayers.set(roomId, new Map());
      activeRoomPlayers.get(roomId).set(socket.id, playerEntry);
      socketSession.set(socket.id, { uid: playerEntry.uid, roomId, roomCode });

      if (opts?.uid) {
        await upsertProfile({ uid: opts.uid, callsign: playerEntry.callsign, currentRoomCode: roomCode });
      }

      const players = getPlayersArray(roomId);
      io.to(roomId).emit('room:players', players);
      io.emit('rooms:updated', await listActiveRooms());

      if (typeof cb === 'function') {
        cb({ ok: true, room: roomObj, team, players });
      }
    } catch (err) {
      console.error('[room:create]', err);
      if (typeof cb === 'function') cb({ ok: false, error: err.message || 'Lỗi tạo phòng' });
    }
  });

  socket.on('room:join', async (opts, cb) => {
    try {
      const code = normalizeCode(opts?.roomCode || opts?.roomId || '');
      if (!code) {
        if (typeof cb === 'function') cb({ ok: false, error: 'Vui lòng nhập mã phòng hợp lệ!' });
        return;
      }

      const roomObj = await getRoomByCode(code);
      if (!roomObj || roomObj.status !== 'active') {
        if (typeof cb === 'function') cb({ ok: false, error: `Không tìm thấy phòng [${code}]!` });
        return;
      }

      await removePlayerFromCurrentRoom(socket);

      const roomId = roomObj.roomId;
      if (!activeRoomPlayers.has(roomId)) activeRoomPlayers.set(roomId, new Map());
      const playersMap = activeRoomPlayers.get(roomId);
      const cap = roomObj.mode === 'dungeon' ? 4 : (roomObj.maxPlayers || 10);

      if (playersMap.size >= cap) {
        if (typeof cb === 'function') cb({ ok: false, error: `Phòng [${roomObj.roomCode}] đã đầy (${cap}/${cap})!` });
        return;
      }

      let team = opts?.team;
      if (roomObj.mode === 'dungeon') {
        team = 'alpha';
      } else if (team !== 'alpha' && team !== 'omega') {
        let aCnt = 0, oCnt = 0;
        for (const p of playersMap.values()) {
          if (p.team === 'alpha') aCnt++;
          else oCnt++;
        }
        team = aCnt <= oCnt ? 'alpha' : 'omega';
      }

      const playerEntry = {
        socketId: socket.id,
        uid: opts?.uid || socket.id,
        callsign: String(opts?.callsign || 'Chiến Binh').trim().slice(0, 24),
        team,
        charId: opts?.charId || 'vanguard',
        weaponId: opts?.weaponId || 'ar77',
        skinId: opts?.skinId || 'skin_default',
        x: (Math.random() - 0.5) * 6,
        y: 0,
        z: roomObj.mode === 'dungeon' ? -44 : (team === 'alpha' ? -58 : 58),
        vx: 0,
        vz: 0,
        ry: 0,
        animState: 'IDLE',
        hp: Number(opts?.hp || 130),
        maxHp: Number(opts?.maxHp || 130),
        shield: Number(opts?.shield || 80),
        kills: 0,
        deaths: 0,
        damageDealt: 0,
        alive: true,
        updatedAt: Date.now()
      };

      socket.join(roomId);
      playersMap.set(socket.id, playerEntry);
      socketSession.set(socket.id, { uid: playerEntry.uid, roomId, roomCode: roomObj.roomCode });
      await saveRoomRecord(roomObj);

      if (opts?.uid) {
        await upsertProfile({ uid: opts.uid, callsign: playerEntry.callsign, currentRoomCode: roomObj.roomCode });
      }

      const players = getPlayersArray(roomId);
      io.to(roomId).emit('room:players', players);
      io.emit('rooms:updated', await listActiveRooms());

      if (typeof cb === 'function') {
        cb({ ok: true, room: roomObj, team, players });
      }
    } catch (err) {
      console.error('[room:join]', err);
      if (typeof cb === 'function') cb({ ok: false, error: err.message || 'Lỗi tham gia phòng' });
    }
  });

  socket.on('room:leave', async (cb) => {
    await removePlayerFromCurrentRoom(socket);
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('player:state', (stateData) => {
    const sess = socketSession.get(socket.id);
    if (!sess) return;
    const playersMap = activeRoomPlayers.get(sess.roomId);
    if (!playersMap) return;
    const prev = playersMap.get(socket.id) || {};
    playersMap.set(socket.id, {
      ...prev,
      ...stateData,
      socketId: socket.id,
      uid: sess.uid,
      updatedAt: Date.now()
    });
    socket.to(sess.roomId).emit('player:moved', {
      socketId: socket.id,
      uid: sess.uid,
      ...stateData,
      updatedAt: Date.now()
    });
  });

  socket.on('combat:event', async (ev) => {
    const sess = socketSession.get(socket.id);
    if (!sess || !ev) return;

    const fullEv = {
      ...ev,
      senderSocketId: socket.id,
      senderUid: sess.uid,
      ts: Date.now()
    };

    socket.to(sess.roomId).emit('combat:event', fullEv);

    if (ev.type === 'kill' && ev.killerTeam) {
      const roomObj = await getRoomByCode(sess.roomCode);
      if (roomObj && roomObj.mode === 'pvp') {
        if (ev.killerTeam === 'alpha') roomObj.alphaScore = (roomObj.alphaScore || 0) + 1;
        else roomObj.omegaScore = (roomObj.omegaScore || 0) + 1;
        await saveRoomRecord(roomObj);
        io.to(sess.roomId).emit('room:state', roomObj);
      }
    } else if (ev.type === 'boss_damage') {
      const roomObj = await getRoomByCode(sess.roomCode);
      if (roomObj && roomObj.mode === 'dungeon') {
        roomObj.bossHp = Math.max(0, Number(ev.bossHp ?? roomObj.bossHp));
        roomObj.bossPhase = Number(ev.bossPhase ?? roomObj.bossPhase);
        await saveRoomRecord(roomObj);
        io.to(sess.roomId).emit('room:state', roomObj);
      }
    } else if (ev.type === 'room_reset') {
      const roomObj = await getRoomByCode(sess.roomCode);
      if (roomObj) {
        const dur = Number(ev.durationSec) || (roomObj.mode === 'dungeon' ? 420 : 300);
        roomObj.alphaScore = 0;
        roomObj.omegaScore = 0;
        roomObj.matchEndsAt = Date.now() + dur * 1000;
        if (typeof ev.bossHp === 'number') roomObj.bossHp = ev.bossHp;
        if (typeof ev.bossPhase === 'number') roomObj.bossPhase = ev.bossPhase;
        await saveRoomRecord(roomObj);
        io.to(sess.roomId).emit('room:state', roomObj);
      }
    }
  });

  socket.on('social:invite', (payload) => {
    if (!payload || !payload.toUid) return;
    io.emit('social:invite', {
      ...payload,
      ts: Date.now()
    });
  });

  socket.on('disconnect', async () => {
    await removePlayerFromCurrentRoom(socket);
  });
});

// Fallback route to serve index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

connectDatabase().finally(async () => {
  // Sau khi server khởi động lại, các socket cũ không còn tồn tại.
  // Vì vậy mọi phòng active lưu từ phiên trước đều là phòng ma và cần dọn.
  if (dbConnected) {
    try {
      const result = await GameRoom.deleteMany({ status: 'active' });
      console.log(`[ROOM] Đã dọn ${result.deletedCount || 0} phòng cũ sau khi server khởi động.`);
    } catch (err) {
      console.error('[ROOM] Không thể dọn phòng cũ:', err.message);
    }
  }
  memRooms.clear();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[SERVER] GALACTIC WAR đang chạy trên cổng ${PORT}`);
  });
});
