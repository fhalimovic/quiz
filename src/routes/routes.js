const express = require('express');
const QuizController = require('../controllers/QuizController');
const AdminController = require('../controllers/AdminController');

function createRoutes(quizService, { tunnelService = null, auth = null } = {}) {
    const router = express.Router();
    const quiz = new QuizController(quizService, tunnelService, auth);
    const admin = auth ? new AdminController(quizService, auth) : null;

    const requireAuth = auth ? auth.requireAuth() : (req, res, next) => next();
    const requireAdmin = auth ? auth.requireAdmin() : (req, res, next) => next();

    /**
     * Driving the live game is for whoever owns it - the user whose quiz is on
     * screen - plus any admin. One game runs at a time, so this keeps a second
     * user from clicking through someone else's quiz night.
     */
    const requireGameOwner = (req, res, next) => {
        if (!auth) return next();
        if (auth.canAccess(req.user, quizService.gameOwnerId)) return next();
        res.status(403).json({ error: 'Túto hru spustil iný používateľ.', success: false });
    };

    const hostOnly = [requireAuth, requireGameOwner];

    // ----------------------------------------------------------- quiz control
    router.get('/start-quiz', hostOnly, (req, res) => quiz.startQuiz(req, res));
    router.get('/resume-quiz', hostOnly, (req, res) => quiz.resumeQuiz(req, res));
    router.get('/next-slide', hostOnly, (req, res) => quiz.nextSlide(req, res));
    router.get('/reset-quiz', hostOnly, (req, res) => quiz.resetQuiz(req, res));
    router.get('/clear-answers', hostOnly, (req, res) => quiz.clearAnswers(req, res));

    router.post('/api/jump-slide', hostOnly, (req, res) => quiz.jumpToSlide(req, res));
    router.post('/api/previous-slide', hostOnly, (req, res) => quiz.previousSlide(req, res));
    router.post('/api/repeat-question', hostOnly, (req, res) => quiz.repeatQuestion(req, res));
    router.post('/api/reset-quiz', hostOnly, (req, res) => quiz.resetQuiz(req, res));
    router.post('/api/new-game', hostOnly, (req, res) => quiz.newGame(req, res));

    // -------------------------------------------------------------------- data
    // /questions carries every correct answer and /answers everyone's scores, so
    // these stay behind the login - a player must not be able to curl them.
    router.get('/answers', hostOnly, (req, res) => quiz.getAnswers(req, res));
    router.get('/questions', hostOnly, (req, res) => quiz.getQuestions(req, res));
    router.get('/status', hostOnly, (req, res) => quiz.getStatus(req, res));
    router.get('/api/results', hostOnly, (req, res) => quiz.getResults(req, res));
    router.get('/api/distribution', hostOnly, (req, res) => quiz.getDistribution(req, res));
    router.get('/api/slide-answers', hostOnly, (req, res) => quiz.getSlideAnswers(req, res));

    // Looks only, so the projector and the players may read it without a login.
    router.get('/api/theme', (req, res) => quiz.getTheme(req, res));

    // ------------------------------------------------------------ join / tunnel
    // Short join link behind the QR code: /j/123456 -> the player page with the
    // code already filled in.
    router.get('/j/:pin', (req, res) => {
        const pin = String(req.params.pin).replace(/\D/g, '').slice(0, 6);
        res.redirect(302, `/client.html?pin=${pin}`);
    });

    router.get('/api/join-info', (req, res) => quiz.getJoinInfo(req, res));
    router.get('/api/tunnel', requireAuth, (req, res) => quiz.getTunnelStatus(req, res));
    // Starting a tunnel puts the app on the public internet - admin only.
    router.post('/api/tunnel/start', requireAdmin, (req, res) => quiz.startTunnel(req, res));
    router.post('/api/tunnel/stop', requireAdmin, (req, res) => quiz.stopTunnel(req, res));

    // ------------------------------------------------------------------- media
    router.get('/media/available', requireAuth, (req, res) => quiz.getAvailableMedia(req, res));
    router.get('/media/validate', requireAuth, (req, res) => quiz.validateMedia(req, res));

    // -------------------------------------------------------------------- auth
    if (admin) {
        router.get('/api/admin/session', (req, res) => admin.getSession(req, res));
        router.post('/api/admin/login', (req, res) => admin.login(req, res));
        router.post('/api/admin/logout', (req, res) => admin.logout(req, res));
        router.post('/api/admin/password', requireAuth, (req, res) => admin.changeOwnPassword(req, res));

        // ------------------------------------------------------------- účty
        router.get('/api/admin/users', requireAdmin, (req, res) => admin.listUsers(req, res));
        router.post('/api/admin/users', requireAdmin, (req, res) => admin.createUser(req, res));
        router.post('/api/admin/users/:id/password', requireAdmin, (req, res) => admin.resetUserPassword(req, res));
        router.post('/api/admin/users/:id/role', requireAdmin, (req, res) => admin.setUserRole(req, res));
        router.delete('/api/admin/users/:id', requireAdmin, (req, res) => admin.deleteUser(req, res));

        // ------------------------------------------------------------ kvízy
        router.get('/api/admin/schema', requireAuth, (req, res) => admin.getSchema(req, res));
        router.post('/api/admin/media', requireAuth, (req, res) => admin.uploadMedia(req, res));

        router.get('/api/admin/quizzes', requireAuth, (req, res) => admin.listQuizzes(req, res));
        router.post('/api/admin/quizzes', requireAuth, (req, res) => admin.createQuiz(req, res));
        router.post('/api/admin/quizzes/import', requireAuth, (req, res) => admin.importQuiz(req, res));
        router.post('/api/admin/quizzes/validate', requireAuth, (req, res) => admin.validateQuiz(req, res));
        router.post('/api/admin/active-quiz', requireAuth, (req, res) => admin.setActiveQuiz(req, res));
        router.get('/api/admin/quizzes/:id', requireAuth, (req, res) => admin.getQuiz(req, res));
        router.put('/api/admin/quizzes/:id', requireAuth, (req, res) => admin.updateQuiz(req, res));
        router.delete('/api/admin/quizzes/:id', requireAuth, (req, res) => admin.deleteQuiz(req, res));
        router.post('/api/admin/quizzes/:id/duplicate', requireAuth, (req, res) => admin.duplicateQuiz(req, res));
        router.put('/api/admin/quizzes/:id/theme', requireAuth, (req, res) => admin.setQuizTheme(req, res));
        router.get('/api/admin/quizzes/:id/export', requireAuth, (req, res) => admin.exportQuiz(req, res));

        // ------------------------------------------------------- zdieľanie
        router.get('/api/admin/people', requireAuth, (req, res) => admin.listPeople(req, res));
        router.get('/api/admin/quizzes/:id/shares', requireAuth, (req, res) => admin.listShares(req, res));
        router.post('/api/admin/quizzes/:id/shares', requireAuth, (req, res) => admin.addShare(req, res));
        router.delete('/api/admin/quizzes/:id/shares/:userId', requireAuth, (req, res) => admin.removeShare(req, res));

        router.get('/api/admin/games', requireAuth, (req, res) => admin.listGames(req, res));
        router.get('/api/admin/games/:id', requireAuth, (req, res) => admin.getGame(req, res));
        router.delete('/api/admin/games/:id', requireAuth, (req, res) => admin.deleteGame(req, res));
    }

    // -------------------------------------------------------------------- misc
    router.get('/debug', requireAdmin, (req, res) => {
        res.json({
            status: 'OK',
            timestamp: new Date().toISOString(),
            quiz: { id: quizService.quiz.id, name: quizService.quiz.name, slides: quizService.questions.length },
            game: quizService.game,
            quizStatus: quizService.getStatusSnapshot(),
            tunnel: tunnelService ? tunnelService.getStatus() : null
        });
    });

    return router;
}

module.exports = createRoutes;
