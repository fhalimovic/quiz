class WebSocketHandler {
    constructor(quizService) {
        this.quizService = quizService;
    }

    handleConnection(ws) {
        console.log('Participant connected');
        
        // Initialize connection properties
        ws.isAlive = true;
        ws.lastPing = Date.now();

        ws.on('message', (message) => {
            this.handleMessage(ws, message);
        });

        ws.on('close', () => {
            this.handleDisconnection(ws);
        });

        // Handle pong responses to keep connection alive
        ws.on('pong', () => {
            ws.isAlive = true;
            ws.lastPing = Date.now();
        });
    }

    handleMessage(ws, message) {
        try {
            const data = JSON.parse(message);

            switch (data.type) {
                case 'join':
                    this.handleJoin(ws, data);
                    break;
                case 'answer':
                    this.handleAnswer(ws, data);
                    break;
                case 'update-answer':
                    this.handleUpdateAnswer(ws, data);
                    break;
                case 'admin_jump_slide':
                    this.handleNextSlide(ws, data);
                    break;
                case 'admin_previous_slide':
                    this.handlePreviousSlide(ws, data);
                    break;
                case 'admin_repeat_question':
                    this.handleRepeatQuestion(ws, data);
                    break;
                case 'admin_reset_quiz':
                    this.handleResetQuiz(ws, data);
                    break;
                case 'admin_export_results':
                    this.handleExportResults(ws, data);
                    break;
                case 'admin_show_correct_answer':
                    this.handleShowCorrectAnswer(ws, data);
                    break;
                case 'client_timeout_show_answer':
                    this.handleClientTimeoutShowAnswer(ws, data);
                    break;
                case 'host_timer_update':
                    this.handleHostTimerUpdate(ws, data);
                    break;

                case 'ping':
                    this.handlePing(ws, data);
                    break;
                default:
                    console.log('Unknown message type:', data.type);
            }
        } catch (error) {
            console.error('Error parsing message:', error);
        }
    }

    handleJoin(ws, data) {
        console.log(`${data.name} has joined with role: ${data.role}`);
        ws.name = data.name;
        ws.role = data.role;

        if (data.role === 'host') {
            this.quizService.setHost(ws);
        } else {
            // Check if this participant is returning with existing answers
            const existingAnswers = this.quizService.loadAnswers();
            const isReturningParticipant = existingAnswers[data.name] && existingAnswers[data.name].length > 0;
            
            // Notify host about participant joining (with status if returning)
            if (this.quizService.host) {
                this.quizService.host.send(JSON.stringify({
                    type: 'participant_joined',
                    name: data.name,
                    isReturning: isReturningParticipant
                }));
            }
            
            if (isReturningParticipant) {
                console.log(`${data.name} is returning with existing answers`);
                // Send existing answers to the returning participant
                ws.send(JSON.stringify({
                    type: 'restore_session',
                    answers: existingAnswers[data.name],
                    message: 'Vitaj späť! Tvoje predchádzajúce odpovede boli obnovené.'
                }));
            }
            
            if (!this.quizService.quizInProgress) {
                ws.send(JSON.stringify({
                    type: 'slide',
                    content: { type: 'title', content: 'Waiting for host to start...' }
                }));
            } else {
                ws.send(JSON.stringify({
                    type: 'slide',
                    content: this.quizService.getCurrentSlide()
                }));
            }
        }

        this.quizService.addClient(ws);
        console.log(`Total clients connected: ${this.quizService.clients.length}`);
    }

    handleAnswer(ws, data) {
        if (ws !== this.quizService.host && ws.role !== 'host') {
            console.log(`${ws.name} answered: ${data.answer} at index ${this.quizService.currentSlideIndex}`);
            this.quizService.saveAnswer(ws.name, this.quizService.currentSlideIndex, data.answer);
            this.quizService.answeredClients.add(ws.name); // Track that this client answered
            console.log(`Answer saved for ${ws.name}: ${data.answer}`);
            
            // Notify host about answer received
            if (this.quizService.host) {
                this.quizService.host.send(JSON.stringify({
                    type: 'answer_received',
                    name: ws.name,
                    answer: data.answer
                }));
            }
        } else {
            console.log(`Answer rejected for ${ws.name} - is host`);
        }
    }

    handleUpdateAnswer(ws, data) {
        if (ws === this.quizService.host) {
            const { clientName, questionIndex, isCorrect } = data;
            this.quizService.updateAnswer(clientName, questionIndex, isCorrect);
        }
    }

    // Admin Functions
    handleNextSlide(ws, data) {
        if (ws.role === 'host') {
            if (data.targetIndex !== undefined) {
                // Jump to specific slide
                this.quizService.jumpToSlide(data.targetIndex);
            } else {
                // Regular next slide
                this.quizService.nextSlide();
            }
            console.log('Admin: Next slide command executed');
        }
    }

    handlePreviousSlide(ws, data) {
        if (ws.role === 'host') {
            this.quizService.previousSlide();
            console.log('Admin: Previous slide command executed');
        }
    }

    handleRepeatQuestion(ws, data) {
        if (ws.role === 'host') {
            this.quizService.repeatQuestion();
            console.log('Admin: Question repeated');
        }
    }

    handleResetQuiz(ws, data) {
        if (ws.role === 'host') {
            this.quizService.resetQuiz();
            console.log('Admin: Quiz reset');
        }
    }

    handleExportResults(ws, data) {
        if (ws.role === 'host') {
            const results = this.quizService.exportResults();
            console.log('Admin: Results exported:', results);
        }
    }

    handleShowCorrectAnswer(ws, data) {
        if (ws.role === 'host') {
            this.quizService.showCorrectAnswer();
            console.log('Admin: Show correct answer command executed');
        }
    }

    handleClientTimeoutShowAnswer(ws, data) {
        if (ws.role !== 'host' && this.quizService.host) {
            // Forward to host so they can show correct answer too
            try {
                this.quizService.host.send(JSON.stringify({
                    type: 'show_correct_answer_on_host',
                    slideData: data.slideData
                }));
                console.log('Forwarded show correct answer to host');
            } catch (error) {
                console.error('Error forwarding to host:', error);
            }
        }
    }

    handleHostTimerUpdate(ws, data) {
        if (ws.role === 'host') {
            // Send timer update to all clients (not host)
            this.quizService.clients.forEach(client => {
                if (client.role !== 'host') {
                    try {
                        client.send(JSON.stringify({
                            type: 'timer_update',
                            timeLeft: data.timeLeft
                        }));
                    } catch (error) {
                        console.error('Error sending timer update to client:', error);
                    }
                }
            });
        }
    }



    handlePing(ws, data) {
        // Respond to ping with pong
        try {
            ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
            ws.isAlive = true;
            ws.lastPing = Date.now();
        } catch (error) {
            console.error('Error sending pong:', error);
        }
    }

    handleDisconnection(ws) {
        const wasHost = ws.role === 'host';
        const name = ws.name || 'Unknown';
        
        this.quizService.removeClient(ws);
        console.log(`${name} disconnected`);
        
        // Notify host about participant leaving (if the disconnecting user is not the host)
        if (!wasHost && this.quizService.host && ws.name) {
            this.quizService.host.send(JSON.stringify({
                type: 'participant_left',
                name: ws.name
            }));
        }
    }
}

module.exports = WebSocketHandler;