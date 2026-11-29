'use strict';
const crypto = require('node:crypto');
const { one, run, sha256, HttpError } = require('./db');
const LEVEL = { viewer: 1, operator: 2, manager: 3, admin: 4 };
const SESSION_MS = 12 * 3600 * 1000;

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') };
}
function checkPassword(pw, salt, hash) {
  const a = Buffer.from(crypto.scryptSync(pw, salt, 64).toString('hex'));
  const b = Buffer.from(hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) throw new HttpError(400, 'Password must be at least 10 characters');
}
function createUser(db, { username, password, role }) {
  if (!LEVEL[role]) throw new HttpError(400, 'Role must be viewer, operator, manager or admin');
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username || '')) throw new HttpError(400, 'Username must be 3-40 letters, digits, dot, dash or underscore');
  validatePassword(password);
  const { salt, hash } = hashPassword(password);
  try {
    return run(db, 'INSERT INTO users(username,salt,hash,role,created_at) VALUES(?,?,?,?,?)', username, salt, hash, role, new Date().toISOString()).lastInsertRowid;
  } catch (e) { if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Username already exists'); throw e; }
}
const attempts = new Map();
function login(db, ip, username, password) {
  const key = ip + '|' + String(username).toLowerCase();
  const rec = attempts.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - rec.t > 300000) { rec.n = 0; rec.t = Date.now(); }
  if (rec.n >= 10) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const u = one(db, 'SELECT * FROM users WHERE username=? AND active=1', String(username));
  if (!u || !checkPassword(String(password), u.salt, u.hash)) { rec.n++; attempts.set(key, rec); throw new HttpError(401, 'Wrong username or password'); }
  attempts.delete(key);
  const token = crypto.randomBytes(32).toString('hex');
  run(db, 'INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)', sha256(token), u.id, Date.now() + SESSION_MS);
  run(db, 'DELETE FROM sessions WHERE expires_at<?', Date.now());
  return { token, user: { id: u.id, username: u.username, role: u.role } };
}
function userFromToken(db, token) {
  if (!token) return null;
  const s = one(db, 'SELECT * FROM sessions WHERE token_hash=? AND expires_at>?', sha256(token), Date.now());
  if (!s) return null;
  const u = one(db, 'SELECT id,username,role FROM users WHERE id=? AND active=1', s.user_id);
  return u || null;
}
function readerFromKey(db, key) {
  if (!key) return null;
  return one(db, 'SELECT * FROM readers WHERE key_hash=? AND active=1', sha256(key)) || null;
}
module.exports = { LEVEL, checkPassword, hashPassword, validatePassword, createUser, login, userFromToken, readerFromKey };
