const { validateSlides, QUESTION_TYPES, SLIDE_TYPES } = require('../utils/slideSchema');
const { THEME_OPTIONS, THEME_DEFAULTS, normalizeTheme } = require('../utils/themeSchema');
const Logger = require('../utils/Logger');

/**
 * The quiz editor's API.
 *
 * Every user sees and edits their own quizzes and their own game history; an
 * admin sees everything and is the only one who can manage accounts.
 */
class AdminController {
    constructor(quizService, auth) {
        this.quizService = quizService;
        this.db = quizService.db;
        this.auth = auth;
        // address -> { count, first }, for the login throttle below.
        this.failedLogins = new Map();
    }

    /** null for an admin (meaning "no filter"), the user's id for everyone else. */
    scopeFor(user) {
        return user.role === 'admin' ? null : user.id;
    }

    /**
     * Loads a quiz only if this user may use it at the asked-for level:
     *   'see'    - owner, admin, or anyone it is shared with
     *   'edit'   - plus the share must carry edit rights
     *   'manage' - owner or admin only (deleting, sharing)
     */
    quizFor(req, res, level = 'see') {
        const quiz = this.db.getQuiz(Number(req.params.id));
        if (!quiz) {
            // Same answer as "no access", so one user cannot probe for another's ids.
            res.status(404).json({ error: 'Kvíz sa nenašiel' });
            return null;
        }

        const allowed = level === 'manage' ? this.auth.canManageQuiz(req.user, quiz)
            : level === 'edit' ? this.auth.canEditQuiz(req.user, quiz)
            : this.auth.canSeeQuiz(req.user, quiz);

        if (!allowed) {
            // Someone who may see it but not change it deserves a real reason.
            if (level !== 'see' && this.auth.canSeeQuiz(req.user, quiz)) {
                res.status(403).json({
                    error: level === 'manage'
                        ? 'Toto môže len vlastník kvízu.'
                        : 'Tento kvíz máš sprístupnený len na spustenie.'
                });
            } else {
                res.status(404).json({ error: 'Kvíz sa nenašiel' });
            }
            return null;
        }
        return quiz;
    }

    // -------------------------------------------------------------------- auth

    getSession(req, res) {
        const user = this.auth.readSession(req);
        res.json({
            authenticated: !!user,
            user: user ? { id: user.id, username: user.username, role: user.role } : null,
            activeQuizId: this.quizService.quiz.id,
            activeQuizName: this.quizService.quiz.name,
            activeQuizOwnerId: this.quizService.quiz.owner_id
        });
    }

    /**
     * Slows down guessing. On a public server the login page is reachable by
     * anyone, and the password is the only thing between them and the quiz.
     */
    loginThrottle(key) {
        const now = Date.now();
        const window = 15 * 60 * 1000;
        const entry = this.failedLogins.get(key);

        if (entry && now - entry.first > window) this.failedLogins.delete(key);
        const current = this.failedLogins.get(key);
        return current && current.count >= 10
            ? Math.ceil((window - (now - current.first)) / 1000)
            : 0;
    }

    noteFailedLogin(key) {
        const now = Date.now();
        const entry = this.failedLogins.get(key);
        if (!entry) {
            this.failedLogins.set(key, { count: 1, first: now });
        } else {
            entry.count++;
        }
        // The map only ever holds addresses that failed recently.
        if (this.failedLogins.size > 500) {
            for (const [address, value] of this.failedLogins) {
                if (now - value.first > 15 * 60 * 1000) this.failedLogins.delete(address);
            }
        }
    }

    login(req, res) {
        const { username, password } = req.body || {};
        const from = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';

        const wait = this.loginThrottle(from);
        if (wait > 0) {
            return res.status(429).json({
                success: false,
                error: `Príliš veľa pokusov. Skús o ${Math.ceil(wait / 60)} min.`
            });
        }

        const user = this.auth.verify(username, password);

        if (!user) {
            this.noteFailedLogin(from);
            Logger.warn(`Failed login for "${String(username || '').slice(0, 32)}" from ${from}`);
            return res.status(401).json({ success: false, error: 'Nesprávne meno alebo heslo.' });
        }

        this.failedLogins.delete(from);
        this.auth.setCookie(res, this.auth.issueToken(user), req);
        Logger.info(`${user.username} logged in (${user.role})`);
        res.json({ success: true, user: { id: user.id, username: user.username, role: user.role } });
    }

    logout(req, res) {
        this.auth.clearCookie(res, req);
        res.json({ success: true });
    }

    /** Anyone may change their own password, with the old one as proof. */
    changeOwnPassword(req, res) {
        const { currentPassword, newPassword } = req.body || {};
        if (!this.auth.verify(req.user.username, currentPassword)) {
            return res.status(403).json({ error: 'Súčasné heslo nesedí.' });
        }
        try {
            this.auth.setPassword(req.user.id, newPassword);
            res.json({ success: true });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    // ------------------------------------------------------------------ users

    listUsers(req, res) {
        res.json({ users: this.db.listUsers(), me: req.user.id });
    }

    createUser(req, res) {
        const { username, password, role } = req.body || {};
        try {
            const user = this.auth.createUser({ username, password, role });
            Logger.info(`${req.user.username} created the account "${user.username}" (${user.role})`);
            res.status(201).json({
                success: true,
                user: { id: user.id, username: user.username, role: user.role }
            });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    resetUserPassword(req, res) {
        const user = this.db.getUser(Number(req.params.id));
        if (!user) return res.status(404).json({ error: 'Používateľ sa nenašiel' });

        try {
            this.auth.setPassword(user.id, (req.body || {}).password);
            Logger.info(`${req.user.username} reset the password of "${user.username}"`);
            res.json({ success: true });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    setUserRole(req, res) {
        const user = this.db.getUser(Number(req.params.id));
        if (!user) return res.status(404).json({ error: 'Používateľ sa nenašiel' });

        const role = (req.body || {}).role === 'admin' ? 'admin' : 'user';
        if (user.role === 'admin' && role === 'user' && this.db.countAdmins() <= 1) {
            return res.status(409).json({ error: 'Posledného admina nemôžeš degradovať.' });
        }

        this.db.setUserRole(user.id, role);
        res.json({ success: true });
    }

    deleteUser(req, res) {
        const user = this.db.getUser(Number(req.params.id));
        if (!user) return res.status(404).json({ error: 'Používateľ sa nenašiel' });

        if (user.id === req.user.id) {
            return res.status(409).json({ error: 'Vlastný účet zmazať nemôžeš.' });
        }
        if (user.role === 'admin' && this.db.countAdmins() <= 1) {
            return res.status(409).json({ error: 'Posledného admina nemôžeš zmazať.' });
        }

        // Their quizzes and history stay, just without an owner, so nothing a
        // deleted account made is silently destroyed.
        this.db.deleteUser(user.id);
        Logger.info(`${req.user.username} deleted the account "${user.username}"`);
        res.json({ success: true });
    }

    // ----------------------------------------------------------------- quizzes

    listQuizzes(req, res) {
        try {
            res.json({
                activeQuizId: this.quizService.quiz.id,
                // The editor warns before saving a reorder into a running game.
                quizInProgress: this.quizService.quizInProgress,
                canSeeAll: req.user.role === 'admin',
                quizzes: this.db.listQuizzes(this.scopeFor(req.user), req.user.id)
            });
        } catch (error) {
            Logger.error('Error listing quizzes:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa načítať kvízy' });
        }
    }

    getQuiz(req, res) {
        const quiz = this.quizFor(req, res);
        if (quiz) res.json(quiz);
    }

    createQuiz(req, res) {
        try {
            const { name, description = '', slides = [] } = req.body || {};
            if (!name || !String(name).trim()) {
                return res.status(400).json({ error: 'Kvíz potrebuje názov' });
            }

            // A brand new quiz may legitimately be empty, so only validate content
            // that was actually sent.
            let normalized = [];
            if (Array.isArray(slides) && slides.length > 0) {
                const check = this.validate(slides);
                if (!check.valid) {
                    return res.status(400).json({ error: 'Kvíz obsahuje chyby', errors: check.errors, warnings: check.warnings });
                }
                normalized = check.slides;
            }

            const quiz = this.db.createQuiz({
                name: String(name).trim(),
                description: String(description || '').trim(),
                slides: normalized,
                ownerId: req.user.id
            });
            Logger.info(`${req.user.username} created quiz #${quiz.id} "${quiz.name}"`);
            res.status(201).json({ success: true, quiz });
        } catch (error) {
            Logger.error('Error creating quiz:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa vytvoriť kvíz' });
        }
    }

    updateQuiz(req, res) {
        try {
            const existing = this.quizFor(req, res, 'edit');
            if (!existing) return;

            const { name, description, slides } = req.body || {};
            let normalized;
            let warnings = [];

            if (slides !== undefined) {
                const check = this.validate(slides);
                if (!check.valid) {
                    return res.status(400).json({ error: 'Kvíz obsahuje chyby', errors: check.errors, warnings: check.warnings });
                }
                normalized = check.slides;
                warnings = check.warnings;
            }

            const quiz = this.db.updateQuiz(existing.id, { name, description, slides: normalized });

            // The live game plays the active quiz, so pick the edit up immediately.
            if (this.quizService.quiz.id === existing.id) {
                this.quizService.reloadActiveQuiz();
            }

            Logger.info(`${req.user.username} updated quiz #${quiz.id} (${quiz.slides.length} slides)`);
            res.json({ success: true, quiz, warnings });
        } catch (error) {
            Logger.error('Error updating quiz:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa uložiť kvíz' });
        }
    }

    deleteQuiz(req, res) {
        try {
            const quiz = this.quizFor(req, res, 'manage');
            if (!quiz) return;

            if (this.db.listQuizzes().length <= 1) {
                return res.status(409).json({ error: 'Posledný kvíz sa nedá zmazať.' });
            }
            if (this.quizService.quiz.id === quiz.id && this.quizService.quizInProgress) {
                return res.status(409).json({ error: 'Tento kvíz práve beží. Najprv ho ukonči alebo resetuj.' });
            }

            this.db.deleteQuiz(quiz.id);

            // The active quiz just went away - fall back to whatever is left.
            if (this.quizService.quiz.id === quiz.id) {
                const fallback = this.db.getActiveQuiz();
                if (fallback) this.quizService.setActiveQuiz(fallback.id);
            }

            Logger.info(`${req.user.username} deleted quiz #${quiz.id}`);
            res.json({ success: true });
        } catch (error) {
            Logger.error('Error deleting quiz:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa zmazať kvíz' });
        }
    }

    /** A copy always lands in your own list, even when copying someone else's. */
    duplicateQuiz(req, res) {
        try {
            const source = this.quizFor(req, res);
            if (!source) return;

            const quiz = this.db.createQuiz({
                name: `${source.name} (kópia)`,
                description: source.description,
                slides: source.slides,
                ownerId: req.user.id
            });
            res.status(201).json({ success: true, quiz });
        } catch (error) {
            Logger.error('Error duplicating quiz:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa duplikovať kvíz' });
        }
    }

    /**
     * Import of a quiz JSON. Accepts either the bare slide array the app has
     * always used, or an object with a name and a slides array.
     */
    importQuiz(req, res) {
        try {
            const body = req.body || {};
            let slides = null;
            let name = body.name;
            let description = body.description || '';

            if (Array.isArray(body)) {
                slides = body;
            } else if (Array.isArray(body.slides)) {
                slides = body.slides;
            } else if (Array.isArray(body.questions)) {
                slides = body.questions;
            } else if (typeof body.json === 'string') {
                try {
                    const parsed = JSON.parse(body.json);
                    slides = Array.isArray(parsed) ? parsed : (parsed.slides || parsed.questions || null);
                    if (!name && parsed && parsed.name) name = parsed.name;
                } catch (error) {
                    return res.status(400).json({ error: `Súbor nie je platný JSON: ${error.message}` });
                }
            }

            if (!Array.isArray(slides)) {
                return res.status(400).json({ error: 'Nenašiel som pole slidov. Čakám JSON pole alebo { "name": ..., "slides": [...] }.' });
            }

            const check = this.validate(slides);
            if (!check.valid) {
                return res.status(400).json({
                    error: `Import zastavený - ${check.errors.length} chýb v kvíze.`,
                    errors: check.errors,
                    warnings: check.warnings
                });
            }

            const targetId = body.quizId ? Number(body.quizId) : null;
            let quiz;

            if (targetId) {
                const target = this.db.getQuiz(targetId);
                if (!target || !this.auth.canEditQuiz(req.user, target)) {
                    return res.status(404).json({ error: 'Cieľový kvíz sa nenašiel' });
                }
                quiz = this.db.updateQuiz(targetId, { slides: check.slides });
                if (this.quizService.quiz.id === targetId) this.quizService.reloadActiveQuiz();
            } else {
                quiz = this.db.createQuiz({
                    name: (name && String(name).trim()) || `Importovaný kvíz ${new Date().toLocaleDateString('sk-SK')}`,
                    description: String(description).trim(),
                    slides: check.slides,
                    ownerId: req.user.id
                });
            }

            Logger.info(`${req.user.username} imported ${check.slides.length} slides into quiz #${quiz.id}`);
            res.json({ success: true, quiz, warnings: check.warnings, slideCount: check.slides.length });
        } catch (error) {
            Logger.error('Error importing quiz:', error.message);
            res.status(500).json({ error: 'Import sa nepodaril' });
        }
    }

    /** Exports as the plain slide array, so old questions.json files stay compatible. */
    exportQuiz(req, res) {
        const quiz = this.quizFor(req, res);
        if (!quiz) return;

        const safeName = quiz.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'kviz';
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}.json"`);
        res.send(JSON.stringify(quiz.slides, null, 2));
    }

    /** Dry run: check a quiz without saving it. */
    validateQuiz(req, res) {
        const body = req.body || {};
        const slides = Array.isArray(body) ? body : body.slides;
        if (!Array.isArray(slides)) return res.status(400).json({ error: 'Čakám pole slidov' });

        const check = this.validate(slides);
        res.json({ valid: check.valid, errors: check.errors, warnings: check.warnings, slideCount: check.slides.length });
    }

    validate(slides) {
        return validateSlides(slides, {
            mediaExists: (value) => this.quizService.mediaService.validateMediaFile(value)
        });
    }

    /** Puts a quiz on the live game. One game runs at a time, so this takes over. */
    setActiveQuiz(req, res) {
        try {
            const id = Number((req.body || {}).quizId);
            const quiz = this.db.getQuiz(id);
            if (!quiz || !this.auth.canSeeQuiz(req.user, quiz)) {
                return res.status(404).json({ error: 'Kvíz sa nenašiel' });
            }

            if (this.quizService.quizInProgress) {
                const current = this.quizService.gameOwnerId;
                if (!this.auth.canAccess(req.user, current)) {
                    return res.status(409).json({ error: 'Práve beží kvíz iného používateľa.' });
                }
                return res.status(409).json({ error: 'Kvíz práve beží. Najprv ho resetuj.' });
            }

            // The game belongs to whoever started it, not to the quiz's owner -
            // otherwise someone running a shared quiz could not host it.
            const result = this.quizService.setActiveQuiz(quiz.id, { ownerId: req.user.id });
            if (!result.ok) return res.status(404).json({ error: 'Kvíz sa nenašiel' });

            Logger.info(`${req.user.username} made quiz #${quiz.id} live`);
            res.json({ success: true, ...result, pin: this.quizService.pin });
        } catch (error) {
            Logger.error('Error setting active quiz:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa nastaviť aktívny kvíz' });
        }
    }

    // ------------------------------------------------------------------ shares

    /** Everyone who can be shared with - names only, for the picker. */
    listPeople(req, res) {
        res.json({ people: this.db.listPeople(), me: req.user.id });
    }

    listShares(req, res) {
        const quiz = this.quizFor(req, res, 'manage');
        if (!quiz) return;
        res.json({ quizId: quiz.id, ownerId: quiz.owner_id, shares: this.db.listShares(quiz.id) });
    }

    addShare(req, res) {
        const quiz = this.quizFor(req, res, 'manage');
        if (!quiz) return;

        const { userId, canEdit } = req.body || {};
        const target = this.db.getUser(Number(userId));
        if (!target) return res.status(404).json({ error: 'Používateľ sa nenašiel' });

        if (quiz.owner_id !== null && Number(target.id) === Number(quiz.owner_id)) {
            return res.status(409).json({ error: 'Vlastníkovi kvíz sprístupňovať netreba.' });
        }

        this.db.shareQuiz(quiz.id, target.id, !!canEdit);
        Logger.info(`${req.user.username} shared quiz #${quiz.id} with ${target.username} (${canEdit ? 'edit' : 'run'})`);
        res.json({ success: true, shares: this.db.listShares(quiz.id) });
    }

    removeShare(req, res) {
        const quiz = this.quizFor(req, res, 'manage');
        if (!quiz) return;

        this.db.unshareQuiz(quiz.id, Number(req.params.userId));
        res.json({ success: true, shares: this.db.listShares(quiz.id) });
    }

    // ----------------------------------------------------------------- history

    listGames(req, res) {
        try {
            const games = this.db
                .listGames(Number(req.query.limit) || 50, this.scopeFor(req.user))
                .map(game => ({ ...game, isCurrent: game.id === this.quizService.game.id }));
            res.json({ games, currentGameId: this.quizService.game.id });
        } catch (error) {
            Logger.error('Error listing games:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa načítať históriu' });
        }
    }

    getGame(req, res) {
        try {
            const id = Number(req.params.id);
            const game = this.db.getGame(id);
            if (!game || !this.auth.canAccess(req.user, game.owner_id)) {
                return res.status(404).json({ error: 'Hra sa nenašla' });
            }

            res.json({
                game,
                players: this.db.listPlayers(id),
                scores: this.db.getScores(id),
                answers: this.db.listAnswers(id)
            });
        } catch (error) {
            Logger.error('Error getting game:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa načítať hru' });
        }
    }

    deleteGame(req, res) {
        try {
            const id = Number(req.params.id);
            const game = this.db.getGame(id);
            if (!game || !this.auth.canAccess(req.user, game.owner_id)) {
                return res.status(404).json({ error: 'Hra sa nenašla' });
            }
            if (id === this.quizService.game.id) {
                return res.status(409).json({ error: 'Aktuálnu hru nemôžeš zmazať. Použi "Nová hra".' });
            }
            this.db.deleteGame(id);
            res.json({ success: true });
        } catch (error) {
            Logger.error('Error deleting game:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa zmazať hru' });
        }
    }

    // ------------------------------------------------------------------ schema

    getSchema(req, res) {
        res.json({
            slideTypes: SLIDE_TYPES,
            questionTypes: QUESTION_TYPES,
            media: this.quizService.getAvailableMedia(),
            themeOptions: THEME_OPTIONS,
            themeDefaults: THEME_DEFAULTS
        });
    }

    /**
     * Stores a picture or a sound sent from the editor. Any logged-in user may
     * upload: they can already create quizzes, and the file is checked by its
     * bytes before anything is written.
     */
    uploadMedia(req, res) {
        try {
            const { name, data } = req.body || {};
            const result = this.quizService.uploads.save({ name, data });
            if (!result.ok) return res.status(400).json({ error: result.error });

            Logger.info(`${req.user.username} uploaded ${result.path}`);
            res.json({ success: true, ...result, media: this.quizService.getAvailableMedia() });
        } catch (error) {
            Logger.error('Error saving upload:', error.message);
            res.status(500).json({ error: 'Súbor sa nepodarilo uložiť' });
        }
    }

    /** Saves a quiz's look. Needs edit rights, same as changing its slides. */
    setQuizTheme(req, res) {
        try {
            const quiz = this.quizFor(req, res, 'edit');
            if (!quiz) return;

            const theme = normalizeTheme(req.body && req.body.theme);
            this.db.updateQuiz(quiz.id, { theme });

            // The look is live: push it to the projector and every phone at once.
            if (this.quizService.quiz.id === quiz.id) {
                this.quizService.reloadActiveQuiz();
                this.quizService.broadcast({ type: 'theme', theme });
            }

            res.json({ success: true, theme });
        } catch (error) {
            Logger.error('Error saving theme:', error.message);
            res.status(500).json({ error: 'Nepodarilo sa uložiť vzhľad' });
        }
    }
}

module.exports = AdminController;
