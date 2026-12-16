const fs = require('fs');
const path = require('path');
const config = require('../config/config');
const Database = require('./Database');
const MediaService = require('./MediaService');
const UploadService = require('./UploadService');
const { isTypedQuestion } = require('../utils/slideSchema');
const Logger = require('../utils/Logger');

const NO_ANSWER = 'No answer provided.';

/**
 * Runs the quiz: owns the active quiz, the current game, every connected socket
 * and all of the answer bookkeeping.
 *
 * Two rules keep the host screen honest:
 *   1. The database is the only source of truth for who joined and who answered.
 *      Nothing is counted from socket events alone.
 *   2. Every change broadcasts a full status snapshot, so a client that missed a
 *      message still ends up with the right numbers.
 */
class QuizService {
    constructor(database = null) {
        this.db = database || new Database();
        this.mediaService = new MediaService();
        this.uploads = new UploadService();

        this.clients = [];
        this.host = null;
        this.questionTimer = null;
        this.correctAnswerTimer = null;
        this.heartbeatInterval = null;
        this.cleanupInterval = null;
        this.statusListeners = new Set();
        this.statusTimer = null;
        // Whether the projector currently has the join code and QR on top.
        this.joinOverlay = false;

        this.quiz = this.db.getActiveQuiz();
        if (!this.quiz) {
            this.quiz = this.db.createQuiz({
                name: 'Nový kvíz',
                description: 'Prázdny kvíz - uprav ho v editore na /admin',
                slides: [{ type: 'title', content: 'Nový kvíz' }]
            });
            this.db.setActiveQuiz(this.quiz.id);
            Logger.info('No quiz found, created an empty one');
        }

        this.game = this.restoreOrCreateGame();
        this.startHeartbeat();

        Logger.info(`Quiz "${this.quiz.name}" (${this.questions.length} slides), game #${this.game.id}, PIN ${this.game.pin}`);
    }

    /**
     * Picks up a game that was still open (server restart mid-quiz) or starts a
     * fresh one in the lobby.
     */
    restoreOrCreateGame() {
        const open = this.db.getOpenGame();

        if (open) {
            this.db.closeStaleGames(open.id);
            Logger.info(`Resuming game #${open.id} at slide ${open.current_slide_index + 1}`);
            return open;
        }

        this.db.closeStaleGames();
        return this.db.createGame(this.quiz.id, this.quiz.name, { ownerId: this.quiz.owner_id });
    }

    // ------------------------------------------------------------ quiz / state

    get questions() {
        return this.quiz ? this.quiz.slides : [];
    }

    get currentSlideIndex() {
        return this.game.current_slide_index;
    }

    get quizInProgress() {
        return this.game.status === 'running';
    }

    get answerRevealed() {
        return this.game.answer_revealed === 1;
    }

    get questionStartedAt() {
        return this.game.question_started_at;
    }

    get pin() {
        return this.game.pin;
    }

    /** Who may host this game: the owner of the quiz being played (or an admin). */
    get gameOwnerId() {
        return this.game.owner_id;
    }

    /** Names that answered the slide on screen - read from the database, always. */
    get answeredClients() {
        return new Set(this.db.getAnsweredNames(this.game.id, this.currentSlideIndex));
    }

    patchGame(fields) {
        this.game = this.db.updateGame(this.game.id, fields);
    }

    /** Swaps the quiz that will be played. Only allowed outside a running game. */
    setActiveQuiz(quizId, { ownerId } = {}) {
        const quiz = this.db.getQuiz(quizId);
        if (!quiz) return { ok: false, reason: 'not_found' };

        this.db.setActiveQuiz(quiz.id);
        this.quiz = quiz;

        // A game always belongs to one quiz, so switching starts a new one. The PIN
        // is kept so links and QR codes already handed out keep working.
        this.archiveCurrentGame({
            keepPin: true,
            quizChanged: true,
            ownerId: ownerId !== undefined ? ownerId : quiz.owner_id
        });
        this.broadcastQuizSwitched();
        Logger.info(`Active quiz switched to #${quiz.id} "${quiz.name}", new game #${this.game.id}`);
        return { ok: true, quiz: { id: quiz.id, name: quiz.name, slideCount: quiz.slides.length } };
    }

    /** Reloads the active quiz from the database - used after the editor saves it. */
    reloadActiveQuiz() {
        const fresh = this.db.getQuiz(this.quiz.id);
        if (!fresh) return;
        this.quiz = fresh;
        // The quiz may have got shorter while a game is parked on a high index.
        if (this.currentSlideIndex >= this.questions.length) {
            this.patchGame({ current_slide_index: Math.max(0, this.questions.length - 1) });
        }
        this.broadcastStatus();
    }

    /**
     * Finishes the current game (so it stays in the history) and opens a new one.
     */
    archiveCurrentGame({ keepPin = true, quizChanged = false, ownerId } = {}) {
        const previous = this.game;
        const hadData = this.db.listAnswers(previous.id).length > 0 || this.db.listPlayers(previous.id).length > 0;

        if (hadData) {
            this.db.finishGame(previous.id);
        } else {
            // Nothing happened in it - no point keeping an empty row around.
            this.db.deleteGame(previous.id);
        }

        // Reset and "new game" keep the current host; only switching the active
        // quiz hands the game to the person who did it.
        this.game = this.db.createGame(this.quiz.id, this.quiz.name, {
            pin: keepPin ? previous.pin : null,
            ownerId: ownerId !== undefined ? ownerId : previous.owner_id
        });

        // Everyone who is still connected belongs to the new game.
        this.clients
            .filter(client => client.role !== 'host' && client.name)
            .forEach(client => this.db.addPlayer(this.game.id, client.name));

        if (quizChanged) Logger.info(`Game #${previous.id} archived (quiz changed)`);
        return this.game;
    }

    // -------------------------------------------------------------- game flow

    /**
     * Starts the quiz from slide 0. Refuses while a game is already running unless
     * forced, so a stray click after a refresh cannot wipe the scores.
     */
    startQuiz({ force = false } = {}) {
        if (this.quizInProgress && !force) {
            Logger.warn('startQuiz refused: game already running (use force to restart)');
            return { started: false, reason: 'quiz_in_progress' };
        }

        if (this.questions.length === 0) {
            return { started: false, reason: 'empty_quiz' };
        }

        if (force && this.quizInProgress) {
            // A real restart: keep the old run in the history, begin a clean one.
            this.archiveCurrentGame({ keepPin: true });
        }

        this.patchGame({
            status: 'running',
            current_slide_index: 0,
            answer_revealed: 0,
            question_started_at: null
        });
        this.db.clearAnswers(this.game.id);

        this.sendSlideToClients(this.questions[0]);
        return { started: true };
    }

    /** Re-sends whatever is on screen, without touching any state. */
    resumeQuiz() {
        if (!this.quizInProgress) return false;
        const payload = this.getCurrentSlidePayload();
        if (!payload) return false;

        this.broadcast({ type: 'slide', content: payload });
        this.broadcastStatus();
        return true;
    }

    nextSlide() {
        if (this.currentSlideIndex < this.questions.length - 1) {
            if (this.questions[this.currentSlideIndex].type === 'question') {
                this.addNoAnswers();
            }
            this.patchGame({ current_slide_index: this.currentSlideIndex + 1 });
            Logger.info(`Moving to slide ${this.currentSlideIndex + 1}/${this.questions.length}`);
            this.sendSlideToClients(this.questions[this.currentSlideIndex]);
            return true;
        }

        // End of the quiz: mark the run finished so it lands in the history.
        if (this.questions[this.currentSlideIndex].type === 'question') {
            this.addNoAnswers();
        }
        this.sendSlideToClients({ type: 'title', content: 'Quiz Finished!' });
        this.db.finishGame(this.game.id);
        this.game = this.db.getGame(this.game.id);
        this.broadcastStatus();
        return false;
    }

    previousSlide() {
        if (this.currentSlideIndex > 0) {
            this.patchGame({ current_slide_index: this.currentSlideIndex - 1 });
            this.sendSlideToClients(this.questions[this.currentSlideIndex]);
            Logger.info(`Went back to slide ${this.currentSlideIndex + 1}`);
        }
    }

    jumpToSlide(targetIndex) {
        if (targetIndex < 0 || targetIndex >= this.questions.length) return;
        this.patchGame({ status: 'running', current_slide_index: targetIndex });
        this.sendSlideToClients(this.questions[targetIndex]);
        Logger.info(`Jumped to slide ${targetIndex + 1}`);
    }

    /** Clears the answers for the slide on screen and asks it again. */
    repeatQuestion() {
        this.clearTimers();
        this.db.clearAnswersForSlide(this.game.id, this.currentSlideIndex);
        this.patchGame({ answer_revealed: 0, question_started_at: null });

        this.clients
            .filter(client => client.role !== 'host')
            .forEach(client => this.send(client, { type: 'new_question' }));

        this.sendSlideToClients(this.questions[this.currentSlideIndex]);
        Logger.info('Question repeated');
    }

    showCorrectAnswer() {
        const slide = this.questions[this.currentSlideIndex];
        if (!slide || slide.type !== 'question') return;
        if (this.answerRevealed) {
            Logger.info('Correct answer already revealed for this slide');
            return;
        }
        // Players who never sent anything are recorded now, so the breakdown adds up.
        this.addNoAnswers();
        this.sendSlideToClients({ ...slide, showCorrectAnswer: true });
        Logger.info(`Revealed correct answer: ${slide.correct_answer}`);
    }

    /**
     * Full reset: the current run is archived, answers go, back to the lobby. The
     * PIN stays the same so players do not have to rejoin.
     */
    resetQuiz() {
        this.clearTimers();
        this.archiveCurrentGame({ keepPin: true });
        this.patchGame({ status: 'lobby', current_slide_index: 0, answer_revealed: 0, question_started_at: null });

        this.broadcast({ type: 'quiz_reset' });
        this.broadcastStatus();
        Logger.info(`Quiz reset - new game #${this.game.id}, PIN ${this.game.pin}`);
    }

    /** New PIN and a clean game, for a completely separate run. */
    newGame() {
        this.clearTimers();
        this.archiveCurrentGame({ keepPin: false });
        this.patchGame({ status: 'lobby', current_slide_index: 0, answer_revealed: 0, question_started_at: null });
        this.broadcast({ type: 'quiz_reset' });
        this.broadcastStatus();
        Logger.info(`New game #${this.game.id}, PIN ${this.game.pin}`);
        return this.game;
    }

    clearTimers() {
        if (this.questionTimer) {
            clearTimeout(this.questionTimer);
            this.questionTimer = null;
        }
        if (this.correctAnswerTimer) {
            clearTimeout(this.correctAnswerTimer);
            this.correctAnswerTimer = null;
        }
    }

    // ----------------------------------------------------------------- answers

    /**
     * Compares an answer with the expected one. Multiple choice must match an
     * option exactly; typed answers are compared without case, diacritics or
     * stray whitespace, and may also match any `accepted_answers` entry.
     */
    isAnswerCorrect(slide, answer) {
        if (!slide || answer === null || answer === undefined) return false;
        if (answer === NO_ANSWER || answer === 'manual_incorrect') return false;

        const accepted = [slide.correct_answer, ...(Array.isArray(slide.accepted_answers) ? slide.accepted_answers : [])]
            .filter(value => value !== undefined && value !== null);

        if (accepted.some(value => String(value) === String(answer))) return true;

        // Picking an option has to match exactly; a typed answer is compared
        // leniently, because nobody types diacritics on a phone.
        if (!isTypedQuestion(slide)) return false;

        const given = this.normalizeAnswer(answer);
        return accepted.some(value => this.normalizeAnswer(value) === given) && given.length > 0;
    }

    normalizeAnswer(value) {
        return String(value)
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim();
    }

    saveAnswer(clientName, slideIndex, answer) {
        const slide = this.questions[slideIndex];
        if (!slide || slide.type !== 'question') return;

        this.db.addPlayer(this.game.id, clientName);
        this.db.saveAnswer(this.game.id, {
            playerName: clientName,
            slideIndex,
            question: slide.question,
            answer,
            correctAnswer: slide.correct_answer,
            isCorrect: this.isAnswerCorrect(slide, answer)
        });
        Logger.info(`Answer stored for ${clientName} on slide ${slideIndex + 1}: ${answer}`);
    }

    /** Host ticked / unticked an answer in "Check answers". */
    updateAnswer(clientName, slideIndex, isCorrect) {
        const existing = this.db.getAnswer(this.game.id, clientName, slideIndex);
        if (!existing) {
            Logger.warn(`updateAnswer: no answer for ${clientName} on slide ${slideIndex + 1}`);
            return;
        }
        this.db.setAnswerCorrectness(this.game.id, clientName, slideIndex, isCorrect);
        Logger.info(`${clientName} slide ${slideIndex + 1} marked ${isCorrect ? 'correct' : 'incorrect'}`);

        // Both host screens track the slide they are reviewing, which is not
        // necessarily the one on the projector.
        this.sendToHosts({
            type: 'slide_answers',
            slideIndex,
            answers: this.listSlideAnswers(slideIndex)
        });

        // A verdict on the question currently revealed changes the bars everyone
        // is looking at, so put the refreshed breakdown back on screen.
        if (slideIndex === this.currentSlideIndex && this.answerRevealed) {
            const payload = this.getCurrentSlidePayload();
            if (payload) {
                const stage = this.stagePayload(payload);
                this.clients.forEach(client => this.send(client, {
                    type: 'slide',
                    content: this.isControl(client) ? payload : stage
                }));
            }
        }

        this.broadcastStatus();
    }

    /** Records "No answer provided." for everyone still missing on this slide. */
    addNoAnswers() {
        const slide = this.questions[this.currentSlideIndex];
        if (!slide || slide.type !== 'question') return;

        const names = new Set([
            ...this.db.listPlayers(this.game.id),
            ...this.clients.filter(client => client.role !== 'host' && client.name).map(client => client.name)
        ]);

        // A full room means a few hundred writes at once; one transaction keeps
        // that to a single flush to disk.
        this.db.transaction(() => {
            names.forEach(name => {
                if (this.db.getAnswer(this.game.id, name, this.currentSlideIndex)) return;
                this.db.addPlayer(this.game.id, name);
                this.db.saveAnswer(this.game.id, {
                    playerName: name,
                    slideIndex: this.currentSlideIndex,
                    question: slide.question,
                    answer: NO_ANSWER,
                    correctAnswer: slide.correct_answer,
                    isCorrect: false
                });
            });
        });
    }

    /**
     * Answers in the old `{ name: [ per slide index ] }` shape, which the host's
     * "Check answers" screen and the player session restore both expect.
     */
    loadAnswers() {
        const result = {};
        this.db.listPlayers(this.game.id).forEach(name => {
            result[name] = [];
        });

        this.db.listAnswers(this.game.id).forEach(row => {
            if (!result[row.player_name]) result[row.player_name] = [];
            const list = result[row.player_name];
            while (list.length <= row.slide_index) list.push(null);
            list[row.slide_index] = {
                question: row.question,
                answer: row.answer,
                correct_answer: row.correct_answer,
                is_correct: row.is_correct === 1
            };
        });

        return result;
    }

    getAnswers() {
        return this.loadAnswers();
    }

    /**
     * Mentimeter-style breakdown for one question: how many players picked each
     * option (or typed each answer), plus which one is correct.
     */
    getAnswerDistribution(slideIndex = this.currentSlideIndex) {
        const slide = this.questions[slideIndex];
        if (!slide || slide.type !== 'question') return null;

        const rows = this.db.listAnswersForSlide(this.game.id, slideIndex);
        const real = rows.filter(row => row.answer && row.answer !== NO_ANSWER && row.answer !== 'manual_incorrect');
        const buckets = new Map();

        const bucketFor = (label, isCorrect) => {
            const key = this.normalizeAnswer(label);
            if (!buckets.has(key)) {
                buckets.set(key, { label, count: 0, isCorrect, names: [] });
            }
            return buckets.get(key);
        };

        // Multiple choice: every option gets a bar, even at zero.
        if (Array.isArray(slide.options) && slide.options.length > 0) {
            slide.options.forEach(option => bucketFor(option, this.isAnswerCorrect(slide, option)));
        }

        real.forEach(row => {
            const bucket = bucketFor(row.answer, row.is_correct === 1);
            bucket.count++;
            bucket.names.push(row.player_name);
            // A host override decides correctness for a typed answer.
            if (row.manual_override === 1 && row.is_correct === 1) bucket.isCorrect = true;
        });

        const total = real.length;
        const distribution = Array.from(buckets.values())
            .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label))
            .map(bucket => ({
                ...bucket,
                percentage: total > 0 ? Math.round((bucket.count / total) * 100) : 0
            }));

        return {
            slideIndex,
            question: slide.question,
            questionType: slide.question_type,
            correctAnswer: slide.correct_answer,
            totalAnswers: total,
            noAnswerCount: rows.length - total,
            correctCount: real.filter(row => row.is_correct === 1).length,
            distribution
        };
    }

    // -------------------------------------------------------- slide broadcasting

    /**
     * Turns a raw slide into the payload clients receive. Single source of truth so
     * a live broadcast and a state restore produce exactly the same data.
     */
    buildSlidePayload(slide) {
        if (!slide) return null;

        if (slide.type === 'check_answers') {
            const inScope = slide.scope === 'final'
                ? this.questions
                    .map((item, index) => item.type === 'question' ? { ...item, originalIndex: index } : null)
                    .filter(Boolean)
                : this.getCurrentRoundQuestions();

            // Picked options grade themselves, so a review of them is just noise.
            // Only answers the players typed can need a human verdict.
            const questionsToShow = inScope.filter(item => isTypedQuestion(item));

            return {
                type: 'check_answers',
                content: slide.content,
                scope: slide.scope === 'final' ? 'final' : 'round',
                answers: this.loadAnswers(),
                questions: questionsToShow,
                skippedCount: inScope.length - questionsToShow.length
            };
        }

        if (slide.type === 'results') {
            return {
                type: 'results',
                content: slide.content,
                results: this.getResults()
            };
        }

        const payload = { ...slide };
        if (slide.type === 'question') {
            payload.slideIndex = this.currentSlideIndex;
            try {
                payload.mediaInfo = this.mediaService.getMediaInfo(slide);
            } catch (error) {
                Logger.error('Error getting media info:', error.message);
            }
            if (payload.showCorrectAnswer) {
                payload.distribution = this.getAnswerDistribution(this.currentSlideIndex);
            }
        }
        return payload;
    }

    /**
     * What the projector and the phones may see of the slide on screen.
     *
     * With a control screen connected the answer review stays on the host's own
     * monitor: the room would otherwise read every typed answer off the wall
     * while the host is still deciding what counts.
     */
    stagePayload(payload) {
        if (!payload || payload.type !== 'check_answers' || !this.hasControlScreen()) return payload;
        return {
            type: 'check_answers',
            content: payload.content,
            scope: payload.scope,
            curtain: true,
            questionCount: (payload.questions || []).length
        };
    }

    /** The slide payload a single client should receive. */
    slidePayloadFor(client) {
        const payload = this.getCurrentSlidePayload();
        if (!payload) return null;
        return this.isControl(client) ? payload : this.stagePayload(payload);
    }

    /** Payload for whatever is on screen right now, including reveal + time left. */
    getCurrentSlidePayload() {
        const payload = this.buildSlidePayload(this.questions[this.currentSlideIndex]);
        if (!payload) return null;

        if (payload.type === 'question') {
            if (this.answerRevealed) {
                payload.showCorrectAnswer = true;
                payload.distribution = this.getAnswerDistribution(this.currentSlideIndex);
            }
            const remaining = this.getRemainingTime();
            if (remaining !== null) payload.remainingTime = remaining;
        }
        return payload;
    }

    getRemainingTime() {
        const slide = this.questions[this.currentSlideIndex];
        if (!slide || slide.type !== 'question' || !slide.time_limit) return null;
        if (this.answerRevealed || !this.questionStartedAt) return null;

        const elapsed = Math.floor((Date.now() - this.questionStartedAt) / 1000);
        return Math.max(0, slide.time_limit - elapsed);
    }

    sendSlideToClients(slide) {
        this.clearTimers();

        const payload = this.buildSlidePayload(slide);
        if (!payload) return;

        // Remember what is on screen so a reconnect can be restored exactly.
        if (payload.type === 'question') {
            if (payload.showCorrectAnswer) {
                this.patchGame({ answer_revealed: 1 });
            } else {
                this.patchGame({ answer_revealed: 0, question_started_at: Date.now() });
            }
        } else {
            this.patchGame({ answer_revealed: 0, question_started_at: null });
        }

        if (payload.type === 'question' && !payload.showCorrectAnswer) {
            // Players need this too: it is what clears the answer box from the
            // question before this one.
            this.broadcast({ type: 'new_question' });
        }

        // Everyone gets the same payload, the host included. The host used to be
        // skipped on a reveal and patch its own DOM instead, which is why a
        // refresh mid-reveal could show something different from the players.
        const stage = this.stagePayload(payload);
        this.clients.forEach(client => this.send(client, {
            type: 'slide',
            content: this.isControl(client) ? payload : stage
        }));

        this.broadcastStatus({ immediate: true });
    }

    getCurrentRoundQuestions() {
        // A round is opened by a title slide that names it. Both words are used in
        // practice - "1. KOLO" and "1. VLNA" - so accept either.
        const isRoundTitle = (slide) =>
            slide && slide.type === 'title' && slide.content && /\b(kolo|vlna)\b/i.test(slide.content);

        let roundStart = 0;
        for (let i = this.currentSlideIndex; i >= 0; i--) {
            if (isRoundTitle(this.questions[i])) {
                roundStart = i + 1;
                break;
            }
        }

        let roundEnd = this.questions.length;
        for (let i = this.currentSlideIndex + 1; i < this.questions.length; i++) {
            if (isRoundTitle(this.questions[i])) {
                roundEnd = i;
                break;
            }
        }

        const roundQuestions = [];
        for (let i = roundStart; i < roundEnd; i++) {
            if (this.questions[i] && this.questions[i].type === 'question') {
                roundQuestions.push({ ...this.questions[i], originalIndex: i });
            }
        }
        return roundQuestions;
    }

    /** Leaderboard for the current game, highest score first. */
    getResults() {
        return this.db.getScores(this.game.id);
    }

    // Kept for the old call sites.
    calculateCumulativeResults() {
        return this.getResults();
    }

    // ------------------------------------------------------- status / snapshots

    /**
     * Everything a host page needs to rebuild its UI from scratch. Also the single
     * snapshot that keeps the participant and answer counters correct.
     */
    getHostState({ view = 'stage' } = {}) {
        const players = this.db.listPlayers(this.game.id);
        const connected = new Set(
            this.clients
                .filter(client => client.role !== 'host' && client.name && client.readyState === 1)
                .map(client => client.name)
        );

        const slide = this.quizInProgress ? this.getCurrentSlidePayload() : null;

        return {
            quizId: this.quiz.id,
            quizName: this.quiz.name,
            quizOwner: this.quiz.owner_name || null,
            theme: this.quiz.theme || null,
            gameId: this.game.id,
            pin: this.game.pin,
            status: this.game.status,
            quizInProgress: this.quizInProgress,
            currentSlideIndex: this.currentSlideIndex,
            totalSlides: this.questions.length,
            answerRevealed: this.answerRevealed,
            remainingTime: this.getRemainingTime(),
            // Everyone who ever joined this game, flagged by whether they are online.
            participants: players.map(name => ({ name, online: connected.has(name) })),
            onlineCount: connected.size,
            answeredNames: this.db.getAnsweredNames(this.game.id, this.currentSlideIndex),
            scores: this.getResults(),
            joinOverlay: this.joinOverlay,
            slide: view === 'control' ? slide : this.stagePayload(slide)
        };
    }

    /** Short snapshot pushed after every change that moves a counter. */
    getStatusSnapshot() {
        const players = this.db.listPlayers(this.game.id);
        const connected = new Set(
            this.clients
                .filter(client => client.role !== 'host' && client.name && client.readyState === 1)
                .map(client => client.name)
        );
        const slide = this.questions[this.currentSlideIndex];

        const isQuestion = !!slide && slide.type === 'question';

        return {
            gameId: this.game.id,
            pin: this.game.pin,
            quizName: this.quiz.name,
            status: this.game.status,
            quizInProgress: this.quizInProgress,
            currentSlideIndex: this.currentSlideIndex,
            totalSlides: this.questions.length,
            answerRevealed: this.answerRevealed,
            isQuestion,
            slideType: slide ? slide.type : null,
            typedQuestion: isQuestion && isTypedQuestion(slide),
            participants: players.map(name => ({ name, online: connected.has(name) })),
            onlineCount: connected.size,
            answeredNames: this.db.getAnsweredNames(this.game.id, this.currentSlideIndex),
            // Lets the control screen grade typed answers while the question is
            // still live, without polling for them.
            currentAnswers: isQuestion ? this.listSlideAnswers(this.currentSlideIndex) : [],
            controlConnected: this.hasControlScreen(),
            hasHost: this.hostClients().length > 0
        };
    }

    /** Who answered a given slide and what with, for the host's review panels. */
    listSlideAnswers(slideIndex) {
        return this.db.listAnswersForSlide(this.game.id, slideIndex).map(row => ({
            name: row.player_name,
            answer: row.answer === NO_ANSWER ? null : row.answer,
            isCorrect: row.is_correct === 1,
            manual: row.manual_override === 1
        }));
    }

    /**
     * Status goes out to everyone, and with a hundred and fifty phones in the
     * room the answers arrive in a burst. Sending one snapshot per answer would
     * mean thousands of messages in a few seconds, so calls made close together
     * are collapsed into a single broadcast a moment later. Nothing is lost:
     * every snapshot is built fresh from the database when it is sent.
     */
    broadcastStatus({ immediate = false } = {}) {
        if (immediate) {
            if (this.statusTimer) {
                clearTimeout(this.statusTimer);
                this.statusTimer = null;
            }
            return this.flushStatus();
        }
        if (this.statusTimer) return;
        this.statusTimer = setTimeout(() => {
            this.statusTimer = null;
            this.flushStatus();
        }, 150);
    }

    flushStatus() {
        const snapshot = this.getStatusSnapshot();
        this.sendToHosts({ type: 'status', status: snapshot });
        // The lobby on every player's phone shows the same roster.
        this.clients
            .filter(client => client.role !== 'host')
            .forEach(client => this.send(client, {
                type: 'lobby',
                pin: snapshot.pin,
                status: snapshot.status,
                players: snapshot.participants.filter(player => player.online).map(player => player.name)
            }));

        this.statusListeners.forEach(listener => {
            try {
                listener(snapshot);
            } catch (error) {
                Logger.error('Status listener failed:', error.message);
            }
        });
    }

    broadcastQuizSwitched() {
        this.broadcast({
            type: 'quiz_switched',
            quizName: this.quiz.name,
            totalSlides: this.questions.length
        });
        this.broadcastStatus();
    }

    onStatus(listener) {
        this.statusListeners.add(listener);
        return () => this.statusListeners.delete(listener);
    }

    getStatus() {
        return this.getStatusSnapshot();
    }

    // ----------------------------------------------------------------- sockets

    send(ws, payload) {
        if (!ws || ws.readyState !== 1) return false;
        try {
            ws.send(JSON.stringify(payload));
            return true;
        } catch (error) {
            Logger.error('Error sending message:', error.message);
            return false;
        }
    }

    broadcast(payload) {
        this.clients.forEach(client => this.send(client, payload));
    }

    /**
     * A quiz night runs on two screens: the projector ("stage") and the host's
     * own control panel. Both join as the host role, so anything the host needs
     * goes to every host socket, not just the one that connected last.
     */
    hostClients() {
        return this.clients.filter(client => client.role === 'host' && client.readyState === 1);
    }

    /** Host screens that are the projector, i.e. everything the room can see. */
    stageHosts() {
        return this.hostClients().filter(client => !this.isControl(client));
    }

    /**
     * Puts the join code and QR over whatever is on the projector. The control
     * panel asks for this: the host wants the code on the wall, not on their own
     * monitor. The flag is remembered so a refresh of the projector keeps it up.
     */
    showJoinOnStage(show) {
        this.joinOverlay = !!show;
        this.stageHosts().forEach(client =>
            this.send(client, { type: 'join_overlay', show: this.joinOverlay }));
        this.sendToHosts({ type: 'join_overlay_state', show: this.joinOverlay });
    }

    isControl(client) {
        return !!client && client.role === 'host' && client.view === 'control';
    }

    hasControlScreen() {
        return this.hostClients().some(client => this.isControl(client));
    }

    sendToHosts(payload) {
        this.hostClients().forEach(client => this.send(client, payload));
    }

    addClient(ws) {
        this.clients.push(ws);
        if (ws.name && ws.role !== 'host') {
            this.db.addPlayer(this.game.id, ws.name);
        }
    }

    removeClient(ws) {
        this.clients = this.clients.filter(client => client !== ws);
        // With two host screens open, losing one must not leave the app hostless.
        if (ws === this.host) this.host = this.hostClients()[0] || null;
        // The player stays in the database: their answers and their place in the
        // roster survive a refresh or a dropped connection.
    }

    setHost(ws) {
        this.host = ws;
        Logger.info(`${ws.name} is the host (${ws.view || 'stage'})`);
    }

    // --------------------------------------------------------------- heartbeat

    startHeartbeat() {
        this.heartbeatInterval = setInterval(() => this.sendHeartbeat(), 30000);
        this.cleanupInterval = setInterval(() => this.cleanupDeadConnections(), 60000);
    }

    sendHeartbeat() {
        const now = Date.now();
        this.clients.forEach(client => {
            if (client.readyState !== 1) {
                client.isAlive = false;
                return;
            }
            try {
                client.ping();
                if (!client.lastPing || (now - client.lastPing) > 90000) {
                    client.isAlive = false;
                }
            } catch (error) {
                client.isAlive = false;
            }
        });
    }

    cleanupDeadConnections() {
        const dead = this.clients.filter(client => !client.isAlive || client.readyState !== 1);
        if (dead.length === 0) return;

        dead.forEach(client => {
            Logger.info(`Removing dead connection: ${client.name || 'unknown'}`);
            try {
                client.terminate();
            } catch (error) {
                // Already gone.
            }
            this.removeClient(client);
        });

        Logger.info(`Cleaned up ${dead.length} dead connections`);
        this.broadcastStatus();
    }

    stopHeartbeat() {
        if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
        if (this.cleanupInterval) clearInterval(this.cleanupInterval);
        if (this.statusTimer) clearTimeout(this.statusTimer);
        this.heartbeatInterval = null;
        this.cleanupInterval = null;
        this.statusTimer = null;
    }

    // ------------------------------------------------------------------- media

    getQuestions() {
        return this.questions;
    }

    getCurrentSlide() {
        return this.questions[this.currentSlideIndex];
    }

    getAvailableMedia() {
        return this.mediaService.getAvailableMedia();
    }

    validateQuestionMedia() {
        return this.mediaService.validateAllQuestionMedia(this.questions);
    }
}

module.exports = QuizService;
module.exports.NO_ANSWER = NO_ANSWER;
