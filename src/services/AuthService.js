const crypto = require('crypto');
const config = require('../config/config');
const Logger = require('../utils/Logger');

const COOKIE_NAME = 'quiz_session';
const SCRYPT_KEYLEN = 64;
const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

/**
 * Accounts and sessions.
 *
 * Passwords are stored as scrypt hashes with a per-user salt - never in plain
 * text and never recoverable. A login hands out a cookie holding only the user
 * id and an expiry, signed with a secret kept in the database; the role is read
 * from the database on every request, so changing or deleting an account takes
 * effect immediately instead of waiting for the cookie to expire.
 */
class AuthService {
    constructor(database) {
        this.db = database;
        this.secret = this.loadOrCreateSecret();
        this.ensureAdmin();
    }

    loadOrCreateSecret() {
        let secret = this.db.getSetting('session_secret');
        if (!secret) {
            secret = crypto.randomBytes(32).toString('hex');
            this.db.setSetting('session_secret', secret);
        }
        return secret;
    }

    /**
     * First run (or a database that predates accounts): create the admin from
     * config.admin.password and hand it everything that has no owner yet.
     */
    ensureAdmin() {
        if (this.db.countAdmins() > 0) return;

        const username = String(config.admin.username || 'admin');
        const existing = this.db.getUserByName(username);

        if (existing) {
            this.db.setUserRole(existing.id, 'admin');
            this.db.claimOrphans(existing.id);
            Logger.info(`Promoted "${username}" to admin`);
            return;
        }

        const admin = this.createUser({
            username,
            password: String(config.admin.password),
            role: 'admin'
        });
        this.db.claimOrphans(admin.id);
        Logger.info(`Created the admin account "${username}" with the password from config.js`);
    }

    // ------------------------------------------------------------- passwords

    hash(password, salt) {
        return crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
    }

    createUser({ username, password, role = 'user' }) {
        const name = String(username || '').trim();
        if (!USERNAME_RE.test(name)) {
            throw new Error('Meno môže mať 3-32 znakov: písmená, číslice, bodka, pomlčka, podčiarkovník.');
        }
        if (String(password || '').length < 4) {
            throw new Error('Heslo musí mať aspoň 4 znaky.');
        }
        if (this.db.getUserByName(name)) {
            throw new Error('Používateľ s týmto menom už existuje.');
        }

        const salt = crypto.randomBytes(16).toString('hex');
        return this.db.createUser({
            username: name,
            passwordHash: this.hash(password, salt),
            salt,
            role: role === 'admin' ? 'admin' : 'user'
        });
    }

    setPassword(userId, password) {
        if (String(password || '').length < 4) {
            throw new Error('Heslo musí mať aspoň 4 znaky.');
        }
        const salt = crypto.randomBytes(16).toString('hex');
        this.db.setUserPassword(userId, this.hash(password, salt), salt);
    }

    /** Returns the user on a correct password, null otherwise. */
    verify(username, password) {
        const user = this.db.getUserByName(String(username || '').trim());
        if (!user) {
            // Hash anyway so a missing account is not faster than a wrong password.
            this.hash(String(password || ''), 'absent-user-placeholder');
            return null;
        }

        const given = Buffer.from(this.hash(password, user.salt), 'hex');
        const stored = Buffer.from(user.password_hash, 'hex');
        if (given.length !== stored.length) return null;
        return crypto.timingSafeEqual(given, stored) ? user : null;
    }

    // -------------------------------------------------------------- sessions

    sign(value) {
        return crypto.createHmac('sha256', this.secret).update(value).digest('hex');
    }

    issueToken(user) {
        const payload = `${user.id}.${Date.now() + config.admin.sessionHours * 3600 * 1000}`;
        return `${payload}.${this.sign(payload)}`;
    }

    /** The logged-in user for this request, or null. */
    readSession(req) {
        const token = this.readCookie(req);
        if (!token) return null;

        const parts = token.split('.');
        if (parts.length !== 3) return null;

        const [id, expires, signature] = parts;
        const expected = this.sign(`${id}.${expires}`);
        if (signature.length !== expected.length) return null;
        if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
        if (!(Number(expires) > Date.now())) return null;

        // Read the role fresh, so a deleted or demoted account loses access now.
        const user = this.db.getUser(Number(id));
        return user ? { id: user.id, username: user.username, role: user.role } : null;
    }

    isAuthenticated(req) {
        return this.readSession(req) !== null;
    }

    readCookie(req) {
        const header = req.headers && req.headers.cookie;
        if (!header) return null;
        for (const part of header.split(';')) {
            const [name, ...rest] = part.trim().split('=');
            if (name === COOKIE_NAME) return decodeURIComponent(rest.join('='));
        }
        return null;
    }

    /**
     * A cookie marked Secure is never sent over a plain connection, which is
     * what we want on the public https address - but it would also lock the
     * host out of the fallback address (http://ip:port) if the domain ever
     * failed mid-quiz. So the flag follows the connection the login came in
     * on, rather than a fixed setting.
     */
    cookieFlags(req) {
        const forwarded = String((req && req.headers && req.headers['x-forwarded-proto']) || '')
            .split(',')[0].trim();
        const https = req ? ((req.secure === true) || forwarded === 'https') : config.admin.secureCookies;
        return `Path=/; HttpOnly; SameSite=Lax${https ? '; Secure' : ''}`;
    }

    setCookie(res, token, req = null) {
        const maxAge = config.admin.sessionHours * 3600;
        res.setHeader('Set-Cookie',
            `${COOKIE_NAME}=${encodeURIComponent(token)}; ${this.cookieFlags(req)}; Max-Age=${maxAge}`);
    }

    clearCookie(res, req = null) {
        res.setHeader('Set-Cookie', `${COOKIE_NAME}=; ${this.cookieFlags(req)}; Max-Age=0`);
    }

    // ------------------------------------------------------------ middleware

    /** Any logged-in account. Puts the user on req.user. */
    requireAuth() {
        return (req, res, next) => {
            const user = this.readSession(req);
            if (!user) {
                return res.status(401).json({ error: 'Neprihlásený', success: false, needsLogin: true });
            }
            req.user = user;
            next();
        };
    }

    /** Admin only - account management and anything global. */
    requireAdmin() {
        return (req, res, next) => {
            const user = this.readSession(req);
            if (!user) {
                return res.status(401).json({ error: 'Neprihlásený', success: false, needsLogin: true });
            }
            if (user.role !== 'admin') {
                return res.status(403).json({ error: 'Len pre admina', success: false });
            }
            req.user = user;
            next();
        };
    }

    /** True when this user may read or change something owned by ownerId. */
    canAccess(user, ownerId) {
        if (!user) return false;
        if (user.role === 'admin') return true;
        return ownerId !== null && ownerId !== undefined && Number(ownerId) === Number(user.id);
    }

    /**
     * How this user may use a quiz:
     *   'admin' | 'owner' - everything, including deleting and re-sharing
     *   'edit'            - shared with edit rights: see, run and change it
     *   'run'             - shared read-only: see it and run it, no edits
     *   null              - no access at all
     */
    quizAccess(user, quiz) {
        if (!user || !quiz) return null;
        if (user.role === 'admin') return 'admin';
        if (quiz.owner_id !== null && Number(quiz.owner_id) === Number(user.id)) return 'owner';

        const share = this.db.getShare(quiz.id, user.id);
        if (!share) return null;
        return share.canEdit ? 'edit' : 'run';
    }

    canSeeQuiz(user, quiz) {
        return this.quizAccess(user, quiz) !== null;
    }

    canEditQuiz(user, quiz) {
        return ['admin', 'owner', 'edit'].includes(this.quizAccess(user, quiz));
    }

    /** Deleting and managing shares stay with the owner (and admins). */
    canManageQuiz(user, quiz) {
        return ['admin', 'owner'].includes(this.quizAccess(user, quiz));
    }
}

module.exports = AuthService;
module.exports.COOKIE_NAME = COOKIE_NAME;
