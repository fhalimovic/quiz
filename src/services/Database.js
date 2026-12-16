const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config/config');
const Logger = require('../utils/Logger');

const SCHEMA_VERSION = 4;

/**
 * SQLite storage for quizzes, games, players and answers.
 *
 * Uses node:sqlite (built into Node 22.5+), so the app still has no native
 * dependency. Everything the quiz needs at runtime lives here; the JSON
 * files in quizzes/ are imported once on first start and then left alone as a
 * backup.
 */
class Database {
    constructor(file = config.files.database) {
        this.file = file;
        // Na serveri ukazuje QUIZ_DATA_DIR na priečinok, ktorý ešte nemusí
        // existovať; bez tohto by SQLite spadlo na "unable to open database".
        const folder = path.dirname(path.resolve(file));
        fs.mkdirSync(folder, { recursive: true });
        this.db = new DatabaseSync(file);
        this.db.exec('PRAGMA journal_mode = WAL');
        this.db.exec('PRAGMA foreign_keys = ON');
        this.createSchema();
        this.upgradeSchema();
        this.createOwnerIndexes();
        this.migrateFromFiles();
    }

    createSchema() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS settings (
                key   TEXT PRIMARY KEY,
                value TEXT
            );

            CREATE TABLE IF NOT EXISTS users (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                username      TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                salt          TEXT NOT NULL,
                role          TEXT NOT NULL DEFAULT 'user',
                created_at    TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS quizzes (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
                name        TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                slides      TEXT NOT NULL,
                theme       TEXT,
                created_at  TEXT NOT NULL,
                updated_at  TEXT NOT NULL
            );

            /* Who else may use a quiz besides its owner.
               can_edit 0 = may see and run it, 1 = may also edit it. */
            CREATE TABLE IF NOT EXISTS quiz_shares (
                quiz_id    INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
                user_id    INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
                can_edit   INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                PRIMARY KEY (quiz_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS games (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                quiz_id             INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
                owner_id            INTEGER REFERENCES users(id) ON DELETE SET NULL,
                quiz_name           TEXT NOT NULL,
                pin                 TEXT NOT NULL,
                status              TEXT NOT NULL DEFAULT 'lobby',
                current_slide_index INTEGER NOT NULL DEFAULT 0,
                answer_revealed     INTEGER NOT NULL DEFAULT 0,
                question_started_at INTEGER,
                created_at          TEXT NOT NULL,
                finished_at         TEXT
            );

            CREATE TABLE IF NOT EXISTS players (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id   INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                name      TEXT NOT NULL,
                joined_at TEXT NOT NULL,
                UNIQUE(game_id, name)
            );

            CREATE TABLE IF NOT EXISTS answers (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id         INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
                player_name     TEXT NOT NULL,
                slide_index     INTEGER NOT NULL,
                question        TEXT,
                answer          TEXT,
                correct_answer  TEXT,
                is_correct      INTEGER NOT NULL DEFAULT 0,
                manual_override INTEGER NOT NULL DEFAULT 0,
                answered_at     TEXT NOT NULL,
                UNIQUE(game_id, player_name, slide_index)
            );

            CREATE INDEX IF NOT EXISTS idx_answers_game  ON answers(game_id);
            CREATE INDEX IF NOT EXISTS idx_answers_slide ON answers(game_id, slide_index);
            CREATE INDEX IF NOT EXISTS idx_players_game  ON players(game_id);
            CREATE INDEX IF NOT EXISTS idx_games_pin     ON games(pin);
        `);

        if (this.getSetting('schema_version') === null) {
            this.setSetting('schema_version', String(SCHEMA_VERSION));
        }
    }

    /**
     * Brings an older database up to the current shape. Version 1 had no users
     * and no ownership, so those columns are added to the existing tables; the
     * rows are handed to the admin account when it is created.
     */
    upgradeSchema() {
        const from = Number(this.getSetting('schema_version')) || 1;
        if (from >= SCHEMA_VERSION) return;

        const columns = (table) => this.db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);

        if (!columns('quizzes').includes('owner_id')) {
            this.db.exec('ALTER TABLE quizzes ADD COLUMN owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
            Logger.info('Schema upgrade: quizzes.owner_id added');
        }
        if (!columns('games').includes('owner_id')) {
            this.db.exec('ALTER TABLE games ADD COLUMN owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
            Logger.info('Schema upgrade: games.owner_id added');
        }
        if (!columns('quizzes').includes('theme')) {
            this.db.exec('ALTER TABLE quizzes ADD COLUMN theme TEXT');
            Logger.info('Schema upgrade: quizzes.theme added');
        }

        this.setSetting('schema_version', String(SCHEMA_VERSION));
        Logger.info(`Schema upgraded from v${from} to v${SCHEMA_VERSION}`);
    }

    /**
     * Indexes on columns that only exist after the upgrade. Creating these inside
     * createSchema would fail on a v1 database, where owner_id is not there yet.
     */
    createOwnerIndexes() {
        this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_quizzes_owner ON quizzes(owner_id);
            CREATE INDEX IF NOT EXISTS idx_games_owner   ON games(owner_id);
            CREATE INDEX IF NOT EXISTS idx_shares_user   ON quiz_shares(user_id);
        `);
    }

    // ------------------------------------------------------------------ shares

    shareQuiz(quizId, userId, canEdit = false) {
        this.db.prepare(`
            INSERT INTO quiz_shares (quiz_id, user_id, can_edit, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(quiz_id, user_id) DO UPDATE SET can_edit = excluded.can_edit
        `).run(quizId, userId, canEdit ? 1 : 0, new Date().toISOString());
    }

    unshareQuiz(quizId, userId) {
        this.db.prepare('DELETE FROM quiz_shares WHERE quiz_id = ? AND user_id = ?').run(quizId, userId);
    }

    listShares(quizId) {
        return this.db.prepare(`
            SELECT s.user_id, s.can_edit, s.created_at, u.username
            FROM quiz_shares s JOIN users u ON u.id = s.user_id
            WHERE s.quiz_id = ?
            ORDER BY u.username
        `).all(quizId).map(row => ({ ...row, can_edit: row.can_edit === 1 }));
    }

    /** The share row for one user on one quiz, or null. */
    getShare(quizId, userId) {
        if (userId === null || userId === undefined) return null;
        const row = this.db.prepare(
            'SELECT can_edit FROM quiz_shares WHERE quiz_id = ? AND user_id = ?'
        ).get(quizId, userId);
        return row ? { canEdit: row.can_edit === 1 } : null;
    }

    /** Everyone who could be shared with - just id and name, no secrets. */
    listPeople() {
        return this.db.prepare('SELECT id, username, role FROM users ORDER BY username').all();
    }

    // ------------------------------------------------------------------- users

    createUser({ username, passwordHash, salt, role = 'user' }) {
        const info = this.db.prepare(`
            INSERT INTO users (username, password_hash, salt, role, created_at)
            VALUES (?, ?, ?, ?, ?)
        `).run(username, passwordHash, salt, role, new Date().toISOString());
        return this.getUser(Number(info.lastInsertRowid));
    }

    getUser(id) {
        return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
    }

    getUserByName(username) {
        return this.db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username)) || null;
    }

    listUsers() {
        return this.db.prepare(`
            SELECT u.id, u.username, u.role, u.created_at,
                   (SELECT COUNT(*) FROM quizzes q WHERE q.owner_id = u.id) AS quiz_count
            FROM users u ORDER BY u.role = 'admin' DESC, u.username
        `).all();
    }

    countUsers() {
        return Number(this.db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
    }

    countAdmins() {
        return Number(this.db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get().n);
    }

    setUserPassword(id, passwordHash, salt) {
        this.db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(passwordHash, salt, id);
    }

    setUserRole(id, role) {
        this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    }

    deleteUser(id) {
        this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    }

    /** Hands every unowned quiz and game to a user - used when the admin is created. */
    claimOrphans(userId) {
        const quizzes = this.db.prepare('UPDATE quizzes SET owner_id = ? WHERE owner_id IS NULL').run(userId);
        const games = this.db.prepare('UPDATE games SET owner_id = ? WHERE owner_id IS NULL').run(userId);
        if (quizzes.changes || games.changes) {
            Logger.info(`Assigned ${quizzes.changes} quizzes and ${games.changes} games to user #${userId}`);
        }
    }

    // ---------------------------------------------------------------- settings

    /** Runs a batch of writes as one transaction, rolling back on an error. */
    transaction(work) {
        this.db.exec('BEGIN');
        try {
            const result = work();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    getSetting(key) {
        const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        return row ? row.value : null;
    }

    setSetting(key, value) {
        this.db.prepare(`
            INSERT INTO settings (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(key, value === null || value === undefined ? null : String(value));
    }

    // --------------------------------------------------------------- migration

    /**
     * One-time import of the pre-database layout: every questions*.json in the
     * project root becomes a quiz, and answers.json becomes a finished game so
     * that nothing recorded so far is lost.
     */
    migrateFromFiles() {
        if (this.getSetting('migrated_from_files') === 'true') return;

        const imported = [];
        const candidates = [
            { file: config.files.questions, name: 'Môj kvíz' },
            { file: 'quizzes/questions.vseobecny.json', name: 'Všeobecný kvíz' }
        ];

        for (const { file, name } of candidates) {
            try {
                if (!fs.existsSync(file)) continue;
                const slides = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (!Array.isArray(slides) || slides.length === 0) continue;
                const quiz = this.createQuiz({
                    name,
                    description: `Naimportované zo súboru ${path.basename(file)}`,
                    slides
                });
                imported.push({ quiz, file });
                Logger.info(`Migration: imported ${slides.length} slides from ${file} as quiz #${quiz.id} "${name}"`);
            } catch (error) {
                Logger.error(`Migration: could not import ${file}:`, error.message);
            }
        }

        if (imported.length > 0) {
            this.setSetting('active_quiz_id', String(imported[0].quiz.id));
            this.migrateAnswersFile(imported[0].quiz);
        }

        this.setSetting('migrated_from_files', 'true');
    }

    /**
     * Turns the old answers.json ({ name: [ {question, answer, correct_answer} ] })
     * into a finished game, so the history page starts with real data.
     */
    migrateAnswersFile(quiz) {
        try {
            if (!fs.existsSync(config.files.answers)) return;
            const answers = JSON.parse(fs.readFileSync(config.files.answers, 'utf8')) || {};
            const names = Object.keys(answers).filter(name => name !== 'Host' && Array.isArray(answers[name]));
            if (names.length === 0) return;

            const game = this.createGame(quiz.id, quiz.name, { status: 'finished' });
            let count = 0;

            // Hundreds of rows: one transaction instead of one disk flush each,
            // which is the difference between a slow first boot and a quick one.
            this.transaction(() => {
                for (const name of names) {
                    this.addPlayer(game.id, name);
                    answers[name].forEach((entry, slideIndex) => {
                        if (!entry || !entry.answer) return;
                        this.saveAnswer(game.id, {
                            playerName: name,
                            slideIndex,
                            question: entry.question || null,
                            answer: entry.answer,
                            correctAnswer: entry.correct_answer || null,
                            isCorrect: entry.answer === entry.correct_answer
                        });
                        count++;
                    });
                }
            });

            this.db.prepare('UPDATE games SET finished_at = ? WHERE id = ?')
                .run(new Date().toISOString(), game.id);
            Logger.info(`Migration: imported ${count} answers from ${config.files.answers} as game #${game.id}`);
        } catch (error) {
            Logger.error('Migration: could not import answers file:', error.message);
        }
    }

    // ----------------------------------------------------------------- quizzes

    createQuiz({ name, description = '', slides = [], ownerId = null }) {
        const now = new Date().toISOString();
        const info = this.db.prepare(`
            INSERT INTO quizzes (owner_id, name, description, slides, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(ownerId, name, description, JSON.stringify(slides), now, now);
        return this.getQuiz(Number(info.lastInsertRowid));
    }

    updateQuiz(id, { name, description, slides, theme }) {
        const existing = this.getQuiz(id);
        if (!existing) return null;
        const nextTheme = theme !== undefined ? theme : existing.theme;
        this.db.prepare(`
            UPDATE quizzes SET name = ?, description = ?, slides = ?, theme = ?, updated_at = ? WHERE id = ?
        `).run(
            name !== undefined ? name : existing.name,
            description !== undefined ? description : existing.description,
            JSON.stringify(slides !== undefined ? slides : existing.slides),
            nextTheme ? JSON.stringify(nextTheme) : null,
            new Date().toISOString(),
            id
        );
        return this.getQuiz(id);
    }

    deleteQuiz(id) {
        this.db.prepare('DELETE FROM quizzes WHERE id = ?').run(id);
        if (Number(this.getSetting('active_quiz_id')) === Number(id)) {
            const fallback = this.listQuizzes()[0];
            this.setSetting('active_quiz_id', fallback ? String(fallback.id) : null);
        }
    }

    getQuiz(id) {
        const row = this.db.prepare(`
            SELECT q.*, u.username AS owner_name
            FROM quizzes q LEFT JOIN users u ON u.id = q.owner_id
            WHERE q.id = ?
        `).get(id);
        return row ? this.hydrateQuiz(row) : null;
    }

    /**
     * Quiz list without the slide payload - cheap enough for the editor screen.
     * `ownerId` limits it to one user's quizzes; null returns every quiz, which
     * is what an admin sees.
     */
    listQuizzes(ownerId = null, viewerId = null) {
        // An admin (ownerId null) sees everything; everyone else sees what they
        // own plus what has been shared with them.
        const who = viewerId !== null ? viewerId : ownerId;
        const where = ownerId === null ? '' : 'WHERE q.owner_id = ? OR s.user_id IS NOT NULL';
        const params = ownerId === null ? [who] : [who, ownerId];

        return this.db.prepare(`
            SELECT q.id, q.name, q.description, q.slides, q.created_at, q.updated_at,
                   q.owner_id, u.username AS owner_name,
                   s.can_edit AS share_can_edit,
                   CASE WHEN s.user_id IS NULL THEN 0 ELSE 1 END AS shared_with_me
            FROM quizzes q
            LEFT JOIN users u ON u.id = q.owner_id
            LEFT JOIN quiz_shares s ON s.quiz_id = q.id AND s.user_id = ?
            ${where}
            ORDER BY q.updated_at DESC
        `).all(...params).map(row => {
            const quiz = this.hydrateQuiz(row);
            const slides = quiz.slides;
            return {
                id: quiz.id,
                name: quiz.name,
                description: quiz.description,
                created_at: quiz.created_at,
                updated_at: quiz.updated_at,
                owner_id: quiz.owner_id,
                owner_name: quiz.owner_name,
                sharedWithMe: row.shared_with_me === 1,
                shareCanEdit: row.share_can_edit === 1,
                shareCount: this.db.prepare('SELECT COUNT(*) AS n FROM quiz_shares WHERE quiz_id = ?')
                    .get(quiz.id).n,
                slideCount: slides.length,
                questionCount: slides.filter(slide => slide.type === 'question').length
            };
        });
    }

    hydrateQuiz(row) {
        let slides = [];
        try {
            slides = JSON.parse(row.slides);
            if (!Array.isArray(slides)) slides = [];
        } catch (error) {
            Logger.error(`Quiz #${row.id} has unreadable slides:`, error.message);
        }

        let theme = null;
        if (row.theme) {
            try {
                theme = JSON.parse(row.theme);
            } catch (error) {
                Logger.error(`Quiz #${row.id} has an unreadable theme:`, error.message);
            }
        }

        return { ...row, slides, theme };
    }

    getActiveQuiz() {
        const id = Number(this.getSetting('active_quiz_id'));
        const quiz = Number.isInteger(id) && id > 0 ? this.getQuiz(id) : null;
        if (quiz) return quiz;
        // Fall back to whatever exists so the app never starts with nothing.
        const first = this.db.prepare('SELECT id FROM quizzes ORDER BY id LIMIT 1').get();
        return first ? this.getQuiz(first.id) : null;
    }

    setActiveQuiz(id) {
        this.setSetting('active_quiz_id', String(id));
    }

    // ------------------------------------------------------------------- games

    createGame(quizId, quizName, { status = 'lobby', pin = null, ownerId = null } = {}) {
        const gamePin = pin || this.generateUniquePin();
        const info = this.db.prepare(`
            INSERT INTO games (quiz_id, owner_id, quiz_name, pin, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(quizId, ownerId, quizName, gamePin, status, new Date().toISOString());
        return this.getGame(Number(info.lastInsertRowid));
    }

    generateUniquePin() {
        for (let attempt = 0; attempt < 50; attempt++) {
            const pin = String(Math.floor(100000 + Math.random() * 900000));
            const clash = this.db.prepare(`
                SELECT 1 FROM games WHERE pin = ? AND status IN ('lobby', 'running')
            `).get(pin);
            if (!clash) return pin;
        }
        return String(Date.now()).slice(-6);
    }

    getGame(id) {
        return this.db.prepare('SELECT * FROM games WHERE id = ?').get(id) || null;
    }

    /** The most recent game that is still open, if the server died mid-quiz. */
    getOpenGame() {
        return this.db.prepare(`
            SELECT * FROM games WHERE status IN ('lobby', 'running') ORDER BY id DESC LIMIT 1
        `).get() || null;
    }

    getGameByPin(pin) {
        return this.db.prepare(`
            SELECT * FROM games WHERE pin = ? AND status IN ('lobby', 'running')
            ORDER BY id DESC LIMIT 1
        `).get(String(pin)) || null;
    }

    updateGame(id, fields) {
        const allowed = ['status', 'current_slide_index', 'answer_revealed', 'question_started_at', 'finished_at', 'quiz_id', 'quiz_name'];
        const keys = Object.keys(fields).filter(key => allowed.includes(key));
        if (keys.length === 0) return this.getGame(id);

        const assignments = keys.map(key => `${key} = ?`).join(', ');
        const values = keys.map(key => {
            const value = fields[key];
            return typeof value === 'boolean' ? (value ? 1 : 0) : value;
        });
        this.db.prepare(`UPDATE games SET ${assignments} WHERE id = ?`).run(...values, id);
        return this.getGame(id);
    }

    finishGame(id) {
        this.db.prepare(`UPDATE games SET status = 'finished', finished_at = ? WHERE id = ?`)
            .run(new Date().toISOString(), id);
    }

    /** Games that were started but never finished - cleaned up on boot. */
    closeStaleGames(exceptId = null) {
        this.db.prepare(`
            UPDATE games SET status = 'finished', finished_at = ?
            WHERE status IN ('lobby', 'running') AND id != ?
        `).run(new Date().toISOString(), exceptId === null ? -1 : exceptId);
    }

    // ----------------------------------------------------------------- players

    addPlayer(gameId, name) {
        this.db.prepare(`
            INSERT INTO players (game_id, name, joined_at) VALUES (?, ?, ?)
            ON CONFLICT(game_id, name) DO NOTHING
        `).run(gameId, name, new Date().toISOString());
    }

    listPlayers(gameId) {
        return this.db.prepare('SELECT name, joined_at FROM players WHERE game_id = ? ORDER BY id')
            .all(gameId).map(row => row.name);
    }

    removePlayer(gameId, name) {
        this.db.prepare('DELETE FROM players WHERE game_id = ? AND name = ?').run(gameId, name);
    }

    // ----------------------------------------------------------------- answers

    saveAnswer(gameId, { playerName, slideIndex, question, answer, correctAnswer, isCorrect, manualOverride = false }) {
        this.db.prepare(`
            INSERT INTO answers (game_id, player_name, slide_index, question, answer, correct_answer, is_correct, manual_override, answered_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(game_id, player_name, slide_index) DO UPDATE SET
                question        = excluded.question,
                answer          = excluded.answer,
                correct_answer  = excluded.correct_answer,
                is_correct      = excluded.is_correct,
                manual_override = excluded.manual_override,
                answered_at     = excluded.answered_at
        `).run(
            gameId, playerName, slideIndex, question || null, answer === undefined ? null : answer,
            correctAnswer || null, isCorrect ? 1 : 0, manualOverride ? 1 : 0, new Date().toISOString()
        );
    }

    setAnswerCorrectness(gameId, playerName, slideIndex, isCorrect) {
        this.db.prepare(`
            UPDATE answers SET is_correct = ?, manual_override = 1
            WHERE game_id = ? AND player_name = ? AND slide_index = ?
        `).run(isCorrect ? 1 : 0, gameId, playerName, slideIndex);
    }

    getAnswer(gameId, playerName, slideIndex) {
        return this.db.prepare(`
            SELECT * FROM answers WHERE game_id = ? AND player_name = ? AND slide_index = ?
        `).get(gameId, playerName, slideIndex) || null;
    }

    listAnswers(gameId) {
        return this.db.prepare('SELECT * FROM answers WHERE game_id = ? ORDER BY slide_index, id').all(gameId);
    }

    listAnswersForSlide(gameId, slideIndex) {
        return this.db.prepare(`
            SELECT * FROM answers WHERE game_id = ? AND slide_index = ? ORDER BY id
        `).all(gameId, slideIndex);
    }

    /** Players who have a real answer stored for one slide. */
    getAnsweredNames(gameId, slideIndex) {
        return this.db.prepare(`
            SELECT player_name FROM answers
            WHERE game_id = ? AND slide_index = ? AND answer IS NOT NULL AND answer != ?
        `).all(gameId, slideIndex, 'No answer provided.').map(row => row.player_name);
    }

    clearAnswers(gameId) {
        this.db.prepare('DELETE FROM answers WHERE game_id = ?').run(gameId);
    }

    clearAnswersForSlide(gameId, slideIndex) {
        this.db.prepare('DELETE FROM answers WHERE game_id = ? AND slide_index = ?').run(gameId, slideIndex);
    }

    /** name -> correct answer count, for the results slide and the leaderboard. */
    getScores(gameId) {
        return this.db.prepare(`
            SELECT p.name AS name,
                   COALESCE(SUM(CASE WHEN a.is_correct = 1 THEN 1 ELSE 0 END), 0) AS score,
                   COUNT(a.id) AS answered
            FROM players p
            LEFT JOIN answers a ON a.game_id = p.game_id AND a.player_name = p.name
            WHERE p.game_id = ?
            GROUP BY p.name
            ORDER BY score DESC, p.name
        `).all(gameId).map(row => ({ name: row.name, score: Number(row.score), answered: Number(row.answered) }));
    }

    // ----------------------------------------------------------------- history

    /** `ownerId` null means every game, which is the admin's view. */
    listGames(limit = 50, ownerId = null) {
        const where = ownerId === null ? '' : 'WHERE g.owner_id = ?';
        const params = ownerId === null ? [limit] : [ownerId, limit];

        return this.db.prepare(`
            SELECT g.*, u.username AS owner_name,
                   (SELECT COUNT(*) FROM players p WHERE p.game_id = g.id) AS player_count,
                   (SELECT COUNT(*) FROM answers a WHERE a.game_id = g.id) AS answer_count
            FROM games g LEFT JOIN users u ON u.id = g.owner_id
            ${where}
            ORDER BY g.id DESC
            LIMIT ?
        `).all(...params);
    }

    deleteGame(id) {
        this.db.prepare('DELETE FROM games WHERE id = ?').run(id);
    }

    close() {
        try {
            this.db.close();
        } catch (error) {
            // Already closed.
        }
    }
}

module.exports = Database;
