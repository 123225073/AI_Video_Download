import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
const require = createRequire(import.meta.url);
let runtime;

export class Store {
  static async open(directory, defaults) {
    fs.mkdirSync(directory, { recursive: true });
    runtime ??= initSqlJs({ wasmBinary: fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm')) });
    const SQL = await runtime;
    return new Store(SQL, directory, defaults);
  }
  constructor(SQL, directory, defaults) {
    this.file = path.join(directory, 'library.sqlite');
    this.db = fs.existsSync(this.file) ? new SQL.Database(fs.readFileSync(this.file)) : new SQL.Database();
    this.closed = false;
    this.db.run('CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,id)); CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY,value TEXT);');
    this.defaults = defaults;
    this.revisions = new Map();
    this.saveFailures = 0;
    if (!this.get('meta', 'schema')) this.put('meta', 'schema', { version: 1 });
  }
  get(kind, id) {
    if (this.closed) return null;
    const stmt = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?');
    try { stmt.bind([kind, id]); return stmt.step() ? JSON.parse(stmt.get()[0]) : null; } finally { stmt.free(); }
  }
  list(kind) {
    if (this.closed) return [];
    const stmt = this.db.prepare('SELECT data FROM records WHERE kind=?');
    const values = [];
    try { stmt.bind([kind]); while (stmt.step()) values.push(JSON.parse(stmt.get()[0])); } finally { stmt.free(); }
    return values;
  }
  revision(kind) { return this.revisions.get(kind) || 0; }
  schedule(kind) {
    this.revisions.set(kind, this.revision(kind) + 1);
    if (!this.db.getRowsModified()) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.autoSave(), 200);
  }
  autoSave() {
    // flush() records the fault and arranges a limited retry. Explicit
    // callers still receive the exception, including callers during exit.
    try { this.flush(); } catch { /* reported by flush */ }
  }
  put(kind, id, value) {
    if (this.closed) return;
    this.db.run('INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data WHERE data<>excluded.data', [kind, id, JSON.stringify(value)]);
    this.schedule(kind);
  }
  remove(kind, id) {
    if (this.closed) return;
    this.db.run('DELETE FROM records WHERE kind=? AND id=?', [kind, id]);
    this.schedule(kind);
  }
  settings() { return { ...this.defaults, ...(this.get('settings', 'main') || {}) }; }
  flush() {
    clearTimeout(this.timer);
    if (this.closed) return;
    // sql.js reopens the SQLite connection after export(). total_changes
    // covers direct SQL transactions (account removal and creator history)
    // as well as put/remove. Failed exports must be retried even at zero.
    if (!this.saveFailures && !this.db.exec('SELECT total_changes()')[0].values[0][0]) return;
    try {
      this.writeDatabase();
    } catch (error) {
      this.saveFailures++;
      if (this.saveFailures <= 3) {
        this.timer = setTimeout(() => this.autoSave(), 1000 * 2 ** (this.saveFailures - 1));
        this.timer.unref();
      }
      if (this.saveFailures === 1) this.onSaveState?.(false);
      throw error;
    }
    if (this.saveFailures) {
      this.saveFailures = 0;
      this.onSaveState?.(true);
    }
  }
  writeDatabase() {
    const data = this.db.export();
    const handle = fs.openSync(`${this.file}.tmp`, 'w');
    try { fs.writeFileSync(handle, data); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    // Windows scanners can briefly hold the destination immediately after a write.
    // Keep the previous database intact and retry the atomic rename, never delete it.
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(`${this.file}.tmp`, this.file); break; }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
      }
    }
  }
  close() {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    this.db.close();
  }
}
