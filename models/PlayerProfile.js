const mongoose = require('mongoose');

const PlayerProfileSchema = new mongoose.Schema(
  {
    uid: { type: String, required: true, unique: true, index: true },
    callsign: { type: String, required: true, trim: true, maxlength: 24 },
    email: { type: String, default: '' },
    credits: { type: Number, default: 2500 },
    exp: { type: Number, default: 0 },
    level: { type: Number, default: 1 },
    kills: { type: Number, default: 0 },
    deaths: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    selectedCharId: { type: String, default: 'vanguard' },
    selectedWeaponId: { type: String, default: 'ar77' },
    selectedSkinId: { type: String, default: 'skin_default' },
    unlockedSkins: { type: [String], default: ['skin_default'] },
    friends: { type: [String], default: [] },
    online: { type: Boolean, default: true },
    currentRoomCode: { type: String, default: '' },
    lastSeen: { type: Number, default: Date.now }
  },
  { timestamps: true }
);

module.exports = mongoose.model('PlayerProfile', PlayerProfileSchema);
