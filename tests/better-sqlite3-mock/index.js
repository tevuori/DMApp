// Minimal better-sqlite3 API adapter over node:sqlite for unit tests.
// The production Electron app still uses the real better-sqlite3 native module.
const { DatabaseSync } = require('node:sqlite')

class Database {
  constructor(path) {
    this.db = new DatabaseSync(path)
  }

  pragma(sql) {
    this.db.exec(`PRAGMA ${sql}`)
  }

  exec(sql) {
    this.db.exec(sql)
  }

  prepare(sql) {
    return this.db.prepare(sql)
  }

  transaction(fn) {
    return (...args) => {
      this.exec('BEGIN')
      try {
        const result = fn(...args)
        this.exec('COMMIT')
        return result
      } catch (err) {
        this.exec('ROLLBACK')
        throw err
      }
    }
  }

  close() {
    this.db.close()
  }
}

module.exports = Database
module.exports.Database = Database
