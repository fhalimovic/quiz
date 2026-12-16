const Logger = require('../utils/Logger');

/**
 * Translates socket traffic into QuizService calls.
 *
 * The handler never counts anything itself: after any change it asks the service
 * to broadcast a fresh status snapshot, which is what the host screen renders.
 * That is what keeps "3/5 odpovedali" honest across refreshes and reconnects.
 */
class WebSocketHandler {
    constructor(quizService, tunnelService = null, auth = null) {
        this.quizService = quizService;
        this.tunnelService = tunnelService;
        this.auth = auth;
        // How long a disconnected player may take to come back before the host is
        // told they left - covers a page refresh or a short network blip.
        this.leaveGracePeriodMs = 4000;
    }

    handleConnection(ws) {
        ws.isAlive = true;
        ws.lastPing = Date.now();

        ws.on('message', (message) => this.handleMessage(ws, message));
        ws.on('close', () => this.handleDisconnection(ws));
        ws.on('pong', () => {
            ws.isAlive = true;
            ws.lastPing = Date.now();
        });
    }

    handleMessage(ws, message) {
        let data;
        try {
            data = JSON.parse(message);
        } catch (error) {
            Logger.error('Unparseable message:', error.message);
            return;
        }

        const handlers = {
            join: () => this.handleJoin(ws, data),
            answer: () => this.handleAnswer(ws, data),
            'update-answer': () => this.handleUpdateAnswer(ws, data),
            admin_jump_slide: () => this.hostOnly(ws, () => {
                if (data.targetIndex !== undefined) {
                    this.quizService.jumpToSlide(Number(data.targetIndex));
                } else {
                    this.quizService.nextSlide();
                }
            }),
            admin_previous_slide: () => this.hostOnly(ws, () => this.quizService.previousSlide()),
            admin_repeat_question: () => this.hostOnly(ws, () => this.quizService.repeatQuestion()),
            admin_reset_quiz: () => this.hostOnly(ws, () => this.quizService.resetQuiz()),
            admin_new_game: () => this.hostOnly(ws, () => this.quizService.newGame()),
            admin_show_correct_answer: () => this.hostOnly(ws, () => this.quizService.showCorrectAnswer()),
            admin_kick_player: () => this.hostOnly(ws, () => this.handleKickPlayer(data)),
            admin_show_join: () => this.hostOnly(ws, () => this.quizService.showJoinOnStage(data.show)),
            // The sound comes out of the machine driving the projector, so the
            // control panel asks that screen to play rather than playing itself.
            admin_media: () => this.hostOnly(ws, () => {
                this.quizService.stageHosts().forEach(client =>
                    this.quizService.send(client, { type: 'media_command', action: data.action }));
            }),
            media_state: () => this.hostOnly(ws, () => {
                this.quizService.hostClients()
                    .filter(client => this.quizService.isControl(client))
                    .forEach(client => this.quizService.send(client, {
                        type: 'media_state',
                        playing: !!data.playing,
                        position: data.position || 0,
                        duration: data.duration || 0
                    }));
            }),
            request_slide_answers: () => this.hostOnly(ws, () => {
                const slideIndex = Number(data.slideIndex);
                if (!Number.isInteger(slideIndex)) return;
                this.quizService.send(ws, {
                    type: 'slide_answers',
                    slideIndex,
                    answers: this.quizService.listSlideAnswers(slideIndex)
                });
            }),
            host_timer_update: () => this.hostOnly(ws, () => this.handleHostTimerUpdate(data)),
            request_state: () => this.handleRequestState(ws),
            ping: () => this.handlePing(ws)
        };

        const handler = handlers[data.type];
        if (handler) {
            handler();
        } else {
            Logger.warn(`Unknown message type: ${data.type}`);
        }
    }

    hostOnly(ws, action) {
        if (ws.role !== 'host') {
            Logger.warn(`Rejected host-only command from ${ws.name || 'unknown'}`);
            return;
        }
        action();
    }

    // -------------------------------------------------------------------- join

    handleJoin(ws, data) {
        const name = typeof data.name === 'string' ? data.name.trim().slice(0, 40) : '';
        if (!name) {
            this.quizService.send(ws, { type: 'join_rejected', reason: 'name_required', message: 'Zadaj svoje meno.' });
            return;
        }

        ws.name = name;
        ws.role = data.role === 'host' ? 'host' : 'client';
        // Two host screens are supported: the projector and the host's own control
        // panel. The view decides what each one is allowed to see.
        ws.view = ws.role === 'host' && data.view === 'control' ? 'control' : 'stage';

        // Claiming the host role takes a session, read from the cookie at the
        // upgrade, and that account must own the live game (or be an admin).
        // Without this, anyone who can reach the server could drive the quiz.
        if (ws.role === 'host' && this.auth) {
            if (!ws.user) {
                return this.rejectHost(ws, 'auth_required', 'Obrazovka hostiteľa vyžaduje prihlásenie.', name);
            }
            if (!this.auth.canAccess(ws.user, this.quizService.gameOwnerId)) {
                return this.rejectHost(ws, 'not_your_game',
                    'Práve beží kvíz iného používateľa.', `${name} (${ws.user.username})`);
            }
            // The host is a real account, so show its name rather than "Host".
            ws.name = ws.user.username;
        }

        if (ws.role === 'client') {
            const rejection = this.validatePin(data.pin);
            if (rejection) {
                this.quizService.send(ws, rejection);
                return;
            }
        }

        // A refresh can leave the previous socket hanging for a few seconds. Drop it
        // now so it cannot emit a stale "left" event afterwards.
        this.closeStaleConnections(ws);
        this.quizService.addClient(ws);
        Logger.info(`${name} joined as ${ws.role} (${this.quizService.clients.length} sockets)`);

        if (ws.role === 'host') {
            this.quizService.setHost(ws);
            // Rebuilds the entire host UI, so an F5 never falls back to slide 1.
            this.quizService.send(ws, {
                type: 'host_state',
                state: this.quizService.getHostState({ view: ws.view })
            });
            if (this.tunnelService) {
                this.quizService.send(ws, { type: 'tunnel_status', tunnel: this.tunnelService.getStatus() });
            }
        } else {
            this.sendPlayerWelcome(ws, name);
        }

        // One authoritative snapshot for everyone, including the new arrival.
        this.quizService.broadcastStatus();
    }

    rejectHost(ws, reason, message, who) {
        Logger.warn(`Rejected host join (${reason}) from ${who}`);
        this.quizService.send(ws, { type: 'join_rejected', reason, message });
        try {
            ws.close(4003, reason);
        } catch (error) {
            // Already closing.
        }
    }

    validatePin(pin) {
        const expected = this.quizService.pin;
        const given = pin === undefined || pin === null ? '' : String(pin).trim();

        if (!given) {
            return { type: 'join_rejected', reason: 'pin_required', message: 'Zadaj kód hry z obrazovky.' };
        }
        if (given !== String(expected)) {
            return { type: 'join_rejected', reason: 'pin_invalid', message: 'Nesprávny kód hry.' };
        }
        return null;
    }

    sendPlayerWelcome(ws, name) {
        const answers = this.quizService.loadAnswers();
        const mine = answers[name] || [];
        const hasHistory = mine.some(entry => entry && entry.answer);

        this.quizService.send(ws, {
            type: 'joined',
            name,
            pin: this.quizService.pin,
            quizName: this.quizService.quiz.name
        });

        if (hasHistory) {
            Logger.info(`${name} is returning with existing answers`);
            this.quizService.send(ws, {
                type: 'restore_session',
                answers: mine,
                currentSlideIndex: this.quizService.currentSlideIndex,
                currentAnswer: mine[this.quizService.currentSlideIndex] || null,
                message: 'Vitaj späť! Tvoje predchádzajúce odpovede boli obnovené.'
            });
        }

        if (!this.quizService.quizInProgress) {
            this.quizService.send(ws, {
                type: 'slide',
                content: { type: 'title', content: 'Čakáme na hostiteľa...', lobby: true }
            });
        } else {
            this.quizService.send(ws, {
                type: 'slide',
                content: this.quizService.getCurrentSlidePayload()
            });
        }
    }

    /**
     * Closes any older socket for the same name, role and view. The view matters:
     * the projector and the control panel both join as the same host account, and
     * neither may kick the other off.
     */
    closeStaleConnections(ws) {
        this.quizService.clients
            .filter(client => client !== ws && client.name === ws.name
                && client.role === ws.role && client.view === ws.view)
            .forEach(stale => {
                Logger.info(`Closing stale connection for ${stale.name} (${stale.role})`);
                stale.isStale = true;
                this.quizService.removeClient(stale);
                try {
                    stale.close(4000, 'Replaced by a newer connection');
                } catch (error) {
                    try {
                        stale.terminate();
                    } catch (terminateError) {
                        // Socket is already gone.
                    }
                }
            });
    }

    // ----------------------------------------------------------------- answers

    handleAnswer(ws, data) {
        if (ws.role === 'host' || ws === this.quizService.host) {
            Logger.warn('Answer from the host rejected');
            return;
        }
        if (!this.quizService.quizInProgress) return;
        if (this.quizService.answerRevealed) {
            this.quizService.send(ws, { type: 'answer_rejected', reason: 'revealed' });
            return;
        }

        const slideIndex = this.quizService.currentSlideIndex;
        this.quizService.saveAnswer(ws.name, slideIndex, data.answer);
        this.quizService.send(ws, { type: 'answer_ack', slideIndex, answer: data.answer });
        this.quizService.broadcastStatus();
    }

    handleUpdateAnswer(ws, data) {
        this.hostOnly(ws, () => {
            const { clientName, questionIndex, isCorrect } = data;
            this.quizService.updateAnswer(clientName, Number(questionIndex), !!isCorrect);
        });
    }

    handleKickPlayer(data) {
        const name = data.name;
        if (!name) return;

        this.quizService.clients
            .filter(client => client.role !== 'host' && client.name === name)
            .forEach(client => {
                client.isStale = true;
                this.quizService.send(client, { type: 'kicked', message: 'Hostiteľ ťa odpojil z hry.' });
                this.quizService.removeClient(client);
                try {
                    client.close(4001, 'Removed by host');
                } catch (error) {
                    // Already gone.
                }
            });

        this.quizService.db.removePlayer(this.quizService.game.id, name);
        Logger.info(`Host removed player ${name}`);
        this.quizService.broadcastStatus();
    }

    // ------------------------------------------------------------------ timers

    /**
     * The projector owns the countdown and pushes it out, so the phones and the
     * host's control panel all show the same number. Only the stage screen runs a
     * clock; mirroring it everywhere else keeps the two monitors in step.
     */
    handleHostTimerUpdate(data) {
        this.quizService.clients
            .filter(client => client.role !== 'host' || this.quizService.isControl(client))
            .forEach(client => this.quizService.send(client, {
                type: 'timer_update',
                timeLeft: data.timeLeft
            }));
    }

    handlePing(ws) {
        ws.isAlive = true;
        ws.lastPing = Date.now();
        this.quizService.send(ws, { type: 'pong', timestamp: Date.now() });
    }

    // ------------------------------------------------------------------- state

    handleRequestState(ws) {
        if (ws.role === 'host') {
            this.quizService.send(ws, {
                type: 'host_state',
                state: this.quizService.getHostState({ view: ws.view })
            });
            if (this.tunnelService) {
                this.quizService.send(ws, { type: 'tunnel_status', tunnel: this.tunnelService.getStatus() });
            }
            return;
        }

        this.quizService.send(ws, {
            type: 'slide',
            content: this.quizService.quizInProgress
                ? this.quizService.slidePayloadFor(ws)
                : { type: 'title', content: 'Čakáme na hostiteľa...', lobby: true }
        });
    }

    handleDisconnection(ws) {
        if (ws.isStale) {
            // Already replaced by a newer connection during a refresh.
            return;
        }

        const wasHost = ws.role === 'host';
        this.quizService.removeClient(ws);
        Logger.info(`${ws.name || 'unknown'} disconnected`);

        if (wasHost || !ws.name) {
            this.quizService.broadcastStatus();
            return;
        }

        // Give a refreshing browser a moment to come back, otherwise every F5 looks
        // like a player dropping out.
        setTimeout(() => {
            const reconnected = this.quizService.clients.some(
                client => client.name === ws.name && client.role === ws.role && client.readyState === 1
            );
            if (reconnected) {
                Logger.info(`${ws.name} reconnected - not reporting as left`);
                return;
            }
            this.quizService.broadcastStatus();
        }, this.leaveGracePeriodMs);

        // Mark them offline straight away; the snapshot carries the online flag.
        this.quizService.broadcastStatus();
    }
}

module.exports = WebSocketHandler;
