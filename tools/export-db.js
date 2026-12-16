/**
 * Makes a clean copy of the local database for upload to a server.
 *
 *   node tools/export-db.js <cesta/kam.db>
 *
 * VACUUM INTO is used on purpose: it writes one consistent file even when the
 * database has a write-ahead log beside it, so the copy is safe to take while
 * the app is running and arrives complete at the other end.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../src/config/config');

const target = path.resolve(process.argv[2] || 'quiz-export.db');
const source = path.resolve(process.env.QUIZ_DB || config.files.database);

if (!fs.existsSync(source)) {
    console.error(`Databáza sa nenašla: ${source}`);
    process.exit(1);
}
if (fs.existsSync(target)) fs.unlinkSync(target);

const db = new DatabaseSync(source, { readOnly: true });
try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
} finally {
    db.close();
}

const quizzes = (() => {
    const copy = new DatabaseSync(target, { readOnly: true });
    try {
        return copy.prepare('SELECT COUNT(*) AS n FROM quizzes').get().n;
    } finally {
        copy.close();
    }
})();

console.log(`${target}|${quizzes}`);
