'use strict';
// One database interface for every supported Node version.
//   Node 22.13+ : uses the built-in node:sqlite (nothing to install)
//   Node 20/21  : uses the better-sqlite3 package (run `npm install` once)
// Both expose open(file) -> { exec(sql), prepare(sql) -> { get, all, run }, close() }.
// Set WMS_SQLITE=better to force better-sqlite3 (used by the tests).

function openBuiltin(file) {
  const ew = process.emitWarning;
  process.emitWarning = (w, ...a) => (String(w && w.message || w).includes('SQLite') ? undefined : ew.call(process, w, ...a));
  try {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(file);
  } finally { process.emitWarning = ew; }
}
function openBetter(file) {
  let Database;
  try { Database = require('better-sqlite3'); } catch (e) {
    throw new Error('This Node version (' + process.version + ') has no built-in database. Run "npm install" in this folder once, then start again. (' + e.message.split('\n')[0] + ')');
  }
  return new Database(file);
}
function open(file) {
  const want = process.env.WMS_SQLITE;
  if (want !== 'better') {
    try { return openBuiltin(file); } catch (e) { if (want === 'builtin') throw e; }
  }
  return openBetter(file);
}
module.exports = { open };
