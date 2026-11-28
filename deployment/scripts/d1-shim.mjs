import {DatabaseSync} from 'node:sqlite';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const migrations = join(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');

export function openDatabase(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  for (const name of readdirSync(migrations).filter(file => file.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(migrations, name), 'utf8').split(/-->\s*statement-breakpoint/)) {
      const sql = statement.trim();
      if (sql) db.exec(sql);
    }
  }
  return {
    prepare(sql) {
      const bound = params => ({
        _sql: sql,
        _params: params,
        bind(...next) { return bound(next); },
        async all() {
          return {results: db.prepare(sql).all(...params)};
        },
        async first(column) {
          const row = db.prepare(sql).get(...params) ?? null;
          if (!row || column === undefined) return row;
          return row[column];
        },
        async run() {
          const info = db.prepare(sql).run(...params);
          return {meta:{changes:info.changes ?? 0}, results:[]};
        },
      });
      return bound([]);
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) {
          const sql = statement._sql.trim();
          if (/^select\b/i.test(sql)) {
            results.push({results:db.prepare(sql).all(...statement._params), meta:{changes:0}});
          } else {
            const info = db.prepare(sql).run(...statement._params);
            results.push({results:[], meta:{changes:info.changes ?? 0}});
          }
        }
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
