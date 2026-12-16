const QRCode = require('qrcode-svg');
const config = require('../config/config');
const { normalizeTheme } = require('../utils/themeSchema');
const Logger = require('../utils/Logger');

/**
 * HTTP endpoints the host screen and the players use while a quiz runs.
 * Everything that edits quizzes lives in AdminController instead.
 */
class QuizController {
    constructor(quizService, tunnelService = null, auth = null) {
        this.quizService = quizService;
        this.tunnelService = tunnelService;
        this.auth = auth;
    }

    isLoggedIn(req) {
        return !!this.auth && this.auth.isAuthenticated(req);
    }

    startQuiz(req, res) {
        try {
            // ?force=true is required to restart a quiz that is already running,
            // otherwise a stray click would wipe every answer.
            const force = req.query.force === 'true' || req.query.force === '1';
            const result = this.quizService.startQuiz({ force });

            if (!result.started) {
                return res.status(409).json({
                    message: result.reason === 'empty_quiz' ? 'Kvíz neobsahuje žiadne slidy' : 'Quiz already in progress',
                    success: false,
                    reason: result.reason,
                    currentSlideIndex: this.quizService.currentSlideIndex
                });
            }

            res.json({ message: 'Quiz Started', success: true });
        } catch (error) {
            Logger.error('Error starting quiz:', error.message);
            res.status(500).json({ error: 'Failed to start quiz', details: error.message });
        }
    }

    resumeQuiz(req, res) {
        try {
            const resumed = this.quizService.resumeQuiz();
            res.json({
                message: resumed ? 'Quiz resumed' : 'No quiz in progress',
                success: true,
                resumed,
                currentSlideIndex: this.quizService.currentSlideIndex
            });
        } catch (error) {
            Logger.error('Error resuming quiz:', error.message);
            res.status(500).json({ error: 'Failed to resume quiz' });
        }
    }

    nextSlide(req, res) {
        try {
            const hasNext = this.quizService.nextSlide();
            res.json({
                message: hasNext ? 'Next slide' : 'Quiz over',
                success: true,
                finished: !hasNext
            });
        } catch (error) {
            Logger.error('Error moving to next slide:', error.message);
            res.status(500).json({ error: 'Failed to move to next slide' });
        }
    }

    previousSlide(req, res) {
        try {
            this.quizService.previousSlide();
            res.json({ message: 'Went to previous slide', success: true });
        } catch (error) {
            Logger.error('Error going to previous slide:', error.message);
            res.status(500).json({ error: 'Failed to go to previous slide' });
        }
    }

    jumpToSlide(req, res) {
        try {
            const { slideIndex, targetIndex } = req.body || {};
            const index = Number(slideIndex !== undefined ? slideIndex : targetIndex);

            if (!Number.isInteger(index) || index < 0 || index >= this.quizService.questions.length) {
                return res.status(400).json({ error: 'Invalid slide index', success: false });
            }

            this.quizService.jumpToSlide(index);
            res.json({ message: 'Jumped to slide', success: true });
        } catch (error) {
            Logger.error('Error jumping to slide:', error.message);
            res.status(500).json({ error: 'Failed to jump to slide' });
        }
    }

    repeatQuestion(req, res) {
        try {
            this.quizService.repeatQuestion();
            res.json({ message: 'Question repeated', success: true });
        } catch (error) {
            Logger.error('Error repeating question:', error.message);
            res.status(500).json({ error: 'Failed to repeat question' });
        }
    }

    resetQuiz(req, res) {
        try {
            this.quizService.resetQuiz();
            res.json({
                message: 'Quiz reset successfully',
                success: true,
                pin: this.quizService.pin,
                gameId: this.quizService.game.id
            });
        } catch (error) {
            Logger.error('Error resetting quiz:', error.message);
            res.status(500).json({ error: 'Failed to reset quiz' });
        }
    }

    newGame(req, res) {
        try {
            const game = this.quizService.newGame();
            res.json({ message: 'New game started', success: true, pin: game.pin, gameId: game.id });
        } catch (error) {
            Logger.error('Error starting a new game:', error.message);
            res.status(500).json({ error: 'Failed to start a new game' });
        }
    }

    clearAnswers(req, res) {
        try {
            this.quizService.db.clearAnswers(this.quizService.game.id);
            this.quizService.broadcastStatus();
            res.json({ message: 'All answers cleared', success: true });
        } catch (error) {
            Logger.error('Error clearing answers:', error.message);
            res.status(500).json({ error: 'Failed to clear answers' });
        }
    }

    // -------------------------------------------------------------------- data

    getAnswers(req, res) {
        try {
            res.json(this.quizService.getAnswers());
        } catch (error) {
            Logger.error('Error getting answers:', error.message);
            res.status(500).json({ error: 'Failed to load answers' });
        }
    }

    getQuestions(req, res) {
        try {
            res.json(this.quizService.getQuestions());
        } catch (error) {
            Logger.error('Error getting questions:', error.message);
            res.status(500).json({ error: 'Failed to load questions' });
        }
    }

    getStatus(req, res) {
        try {
            res.json(this.quizService.getStatusSnapshot());
        } catch (error) {
            Logger.error('Error getting status:', error.message);
            res.status(500).json({ error: 'Failed to get status' });
        }
    }

    getResults(req, res) {
        try {
            res.json({
                quiz: this.quizService.quiz.name,
                gameId: this.quizService.game.id,
                results: this.quizService.getResults()
            });
        } catch (error) {
            Logger.error('Error getting results:', error.message);
            res.status(500).json({ error: 'Failed to get results' });
        }
    }

    /** Mentimeter-style breakdown of the current (or a given) question. */
    /** Who answered one slide and what with - the host's grading panel reads this. */
    getSlideAnswers(req, res) {
        try {
            const raw = req.query.index;
            const index = raw === undefined ? this.quizService.currentSlideIndex : Number(raw);
            if (!Number.isInteger(index) || index < 0 || index >= this.quizService.questions.length) {
                return res.status(400).json({ error: 'Invalid slide index' });
            }
            res.json({ slideIndex: index, answers: this.quizService.listSlideAnswers(index) });
        } catch (error) {
            Logger.error('Error listing slide answers:', error.message);
            res.status(500).json({ error: 'Failed to list answers' });
        }
    }

    /**
     * The active quiz's look. Open on purpose: the projector and every player's
     * phone render with it, and it carries nothing but cosmetics.
     */
    getTheme(req, res) {
        try {
            res.json({
                quizName: this.quizService.quiz.name,
                theme: normalizeTheme(this.quizService.quiz.theme)
            });
        } catch (error) {
            Logger.error('Error reading theme:', error.message);
            res.status(500).json({ error: 'Failed to read theme' });
        }
    }

    getDistribution(req, res) {
        try {
            const raw = req.query.slideIndex;
            const index = raw === undefined ? this.quizService.currentSlideIndex : Number(raw);
            if (!Number.isInteger(index) || index < 0 || index >= this.quizService.questions.length) {
                return res.status(400).json({ error: 'Invalid slide index' });
            }
            const distribution = this.quizService.getAnswerDistribution(index);
            if (!distribution) return res.status(404).json({ error: 'Slide is not a question' });
            res.json(distribution);
        } catch (error) {
            Logger.error('Error getting distribution:', error.message);
            res.status(500).json({ error: 'Failed to get distribution' });
        }
    }

    // ------------------------------------------------------------ join / tunnel

    /**
     * Everything the host screen needs to get phones into the game: the PIN, the
     * link players should open, and that link as a QR code.
     */
    getJoinInfo(req, res) {
        try {
            const base = this.resolveBaseUrl(req);
            const pin = this.quizService.pin;
            // Short on purpose: fewer characters means fewer QR modules, which means
            // bigger squares and an easier scan from across the room.
            const joinUrl = `${base}/j/${pin}`;

            // This endpoint stays open - the landing page and the host screen both
            // need it, and the PIN is meant to be shared. The tunnel block is not:
            // it carries the LAN address, which has no business going public.
            res.json({
                pin,
                joinUrl,
                baseUrl: base,
                qrSvg: this.buildQr(joinUrl),
                isPublic: !!(this.tunnelService && this.tunnelService.publicUrl),
                tunnel: (this.tunnelService && this.isLoggedIn(req)) ? this.tunnelService.getStatus() : null,
                quizName: this.quizService.quiz.name,
                gameId: this.quizService.game.id,
                status: this.quizService.game.status
            });
        } catch (error) {
            Logger.error('Error building join info:', error.message);
            res.status(500).json({ error: 'Failed to build join info' });
        }
    }

    /**
     * Prefers the Cloudflare tunnel (works from any phone), then whatever host the
     * browser used, and finally the LAN address.
     */
    resolveBaseUrl(req) {
        // A deployment with its own address says so once, in the environment,
        // and every link and QR code follows it.
        if (config.server.publicUrl) return config.server.publicUrl;

        if (this.tunnelService && this.tunnelService.publicUrl) {
            return this.tunnelService.publicUrl;
        }

        const forwardedHost = req.headers['x-forwarded-host'];
        const host = forwardedHost || req.headers.host;
        if (host && !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host)) {
            const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
            return `${proto}://${host}`;
        }

        // The host screen is open on localhost, which is useless on a phone.
        return this.tunnelService
            ? `http://${this.tunnelService.getLanAddress()}:${req.socket.localPort || 3000}`
            : `http://${host}`;
    }

    /**
     * QR code as an inline SVG.
     *
     * Two things matter for a code that is scanned off a projector:
     *   - padding 4 is the quiet zone the spec requires; with less, many phone
     *     cameras refuse to lock on.
     *   - qrcode-svg emits a fixed width/height and no viewBox, so any CSS that
     *     resizes it crops the code instead of scaling it. Swapping those for a
     *     viewBox makes it scale cleanly at any size.
     */
    buildQr(text) {
        const size = 320;
        try {
            const svg = new QRCode({
                content: text,
                padding: 4,
                width: size,
                height: size,
                color: '#0f1720',
                background: '#ffffff',
                ecl: 'M',
                join: true
            }).svg();

            return svg
                .replace(/^<\?xml[^>]*\?>\s*/, '')
                .replace(
                    /<svg([^>]*?)\s*width="\d+"\s*height="\d+"/,
                    `<svg$1 viewBox="0 0 ${size} ${size}" preserveAspectRatio="xMidYMid meet"`
                );
        } catch (error) {
            Logger.error('QR generation failed:', error.message);
            return null;
        }
    }

    getTunnelStatus(req, res) {
        if (!this.tunnelService) return res.status(503).json({ error: 'Tunnel service not available' });
        res.json(this.tunnelService.getStatus());
    }

    async startTunnel(req, res) {
        if (!this.tunnelService) return res.status(503).json({ error: 'Tunnel service not available' });
        try {
            const result = await this.tunnelService.start();
            res.json({ success: result.ok, reason: result.reason || null, tunnel: result.status });
        } catch (error) {
            Logger.error('Tunnel start failed:', error.message);
            res.status(500).json({ error: 'Failed to start tunnel', details: error.message });
        }
    }

    stopTunnel(req, res) {
        if (!this.tunnelService) return res.status(503).json({ error: 'Tunnel service not available' });
        const result = this.tunnelService.stop();
        res.json({ success: result.ok, tunnel: result.status });
    }

    // ------------------------------------------------------------------- media

    getAvailableMedia(req, res) {
        try {
            res.json(this.quizService.getAvailableMedia());
        } catch (error) {
            Logger.error('Error getting available media:', error.message);
            res.status(500).json({ error: 'Failed to get available media' });
        }
    }

    validateMedia(req, res) {
        try {
            res.json(this.quizService.validateQuestionMedia());
        } catch (error) {
            Logger.error('Error validating media:', error.message);
            res.status(500).json({ error: 'Failed to validate media' });
        }
    }
}

module.exports = QuizController;
