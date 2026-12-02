const mongoose = require('mongoose');

const GameRoomSchema = new mongoose.Schema(
  {
    roomId: { type: String, required: true, unique: true, index: true },
    roomCode: { type: String, required: true, unique: true, index: true },
    mode: { type: String, enum: ['pvp', 'dungeon'], default: 'pvp' },
    name: { type: String, required: true, maxlength: 40 },
    hostUid: { type: String, required: true },
    hostName: { type: String, required: true },
    mapId: { type: String, default: 'cyber_city' },
    bossId: { type: String, default: null },
    bossHp: { type: Number, default: 0 },
    bossMaxHp: { type: Number, default: 0 },
    bossPhase: { type: Number, default: 1 },
    matchEndsAt: { type: Number, default: 0 },
    status: { type: String, default: 'active' },
    alphaScore: { type: Number, default: 0 },
    omegaScore: { type: Number, default: 0 },
    maxPlayers: { type: Number, default: 10 },
    createdAt: { type: Number, default: Date.now },
    updatedAt: { type: Number, default: Date.now }
  },
  { timestamps: true }
);

module.exports = mongoose.model('GameRoom', GameRoomSchema);
