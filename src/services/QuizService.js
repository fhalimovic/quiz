const fs = require('fs');
const config = require('../config/config');
const MediaService = require('./MediaService');

class QuizService {
    constructor() {
        this.clients = [];
        this.currentSlideIndex = 0;
        this.quizInProgress = false;
        this.host = null;
        this.answeredClients = new Set();
        this.questions = JSON.parse(fs.readFileSync(config.files.questions, 'utf8'));
        this.mediaService = new MediaService();
        this.questionTimer = null;
        this.correctAnswerTimer = null;
        this.heartbeatInterval = null;
        this.startHeartbeat();
    }

    // Admin Functions
    jumpToSlide(targetIndex) {
        if (targetIndex >= 0 && targetIndex < this.questions.length) {
            this.currentSlideIndex = targetIndex;
            this.sendSlideToClients(this.questions[this.currentSlideIndex]);
            console.log(`Jumped to slide ${targetIndex + 1}`);
        }
    }

    previousSlide() {
        if (this.currentSlideIndex > 0) {
            this.currentSlideIndex--;
            this.sendSlideToClients(this.questions[this.currentSlideIndex]);
            console.log(`Went back to slide ${this.currentSlideIndex + 1}`);
        }
    }

    repeatQuestion() {
        // Clear any existing timers
        if (this.questionTimer) {
            clearTimeout(this.questionTimer);
            this.questionTimer = null;
        }
        if (this.correctAnswerTimer) {
            clearTimeout(this.correctAnswerTimer);
            this.correctAnswerTimer = null;
        }
        
        // Reset answered clients for current question
        this.answeredClients.clear();
        
        // Send new_question event to reset client timers
        this.clients.filter(client => client.role !== 'host').forEach(client => {
            try {
                client.send(JSON.stringify({
                    type: 'new_question'
                }));
            } catch (error) {
                console.error('Error sending to client:', error);
            }
        });
        
        // Resend current slide
        this.sendSlideToClients(this.questions[this.currentSlideIndex]);
        console.log('Question repeated');
    }

    startHeartbeat() {
        // Send heartbeat every 30 seconds
        this.heartbeatInterval = setInterval(() => {
            this.sendHeartbeat();
        }, 30000);
        
        // Clean up dead connections every 60 seconds
        setInterval(() => {
            this.cleanupDeadConnections();
        }, 60000);
    }

    sendHeartbeat() {
        const now = Date.now();
        this.clients.forEach(client => {
            if (client.readyState === 1) { // WebSocket.OPEN
                try {
                    // Send ping to client
                    client.ping();
                    
                    // Mark as potentially dead if no recent activity
                    if (!client.lastPing || (now - client.lastPing) > 90000) { // 90 seconds
                        client.isAlive = false;
                    }
                } catch (error) {
                    console.error('Error sending heartbeat to client:', error);
                    client.isAlive = false;
                }
            } else {
                client.isAlive = false;
            }
        });
    }

    cleanupDeadConnections() {
        const deadClients = this.clients.filter(client => !client.isAlive || client.readyState !== 1);
        
        deadClients.forEach(client => {
            console.log(`Removing dead connection for: ${client.name || 'Unknown'}`);
            try {
                client.terminate();
            } catch (error) {
                // Client already closed, ignore error
            }
            this.removeClient(client);
        });

        if (deadClients.length > 0) {
            console.log(`Cleaned up ${deadClients.length} dead connections`);
        }
    }

    stopHeartbeat() {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
    }

    resetQuiz() {
        // Clear any existing timers
        if (this.questionTimer) {
            clearTimeout(this.questionTimer);
            this.questionTimer = null;
        }
        if (this.correctAnswerTimer) {
            clearTimeout(this.correctAnswerTimer);
            this.correctAnswerTimer = null;
        }
        
        // Reset all state
        this.currentSlideIndex = 0;
        this.quizInProgress = false;
        this.answeredClients.clear();
        
        // Clear answers file
        const fs = require('fs');
        fs.writeFileSync(config.files.answers, JSON.stringify({}, null, 2));
        
        // Send reset to all clients
        this.clients.forEach(client => {
            try {
                client.send(JSON.stringify({
                    type: 'quiz_reset'
                }));
            } catch (error) {
                console.error('Error sending to client:', error);
            }
        });
        
        console.log('Quiz completely reset');
    }

    exportResults() {
        const answers = this.loadAnswers();
        const results = this.calculateCumulativeResults(answers);
        
        // Save to file with timestamp
        const fs = require('fs');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `quiz_results_${timestamp}.json`;
        
        try {
            fs.writeFileSync(filename, JSON.stringify({
                timestamp: new Date().toISOString(),
                participants: results,
                detailed_answers: answers
            }, null, 2));
            console.log(`Results exported to ${filename}`);
            return { success: true, filename };
        } catch (error) {
            console.error('Export failed:', error);
            return { success: false, error: error.message };
        }
    }

    validateAllQuestionMedia() {s = this.loadQuestions();
        this.mediaService = new MediaService();
        
        // Initialize empty answers file if doesn't exist
        this.initializeAnswersFile();
        
        // Create sample media files if they don't exist
        this.mediaService.createSampleFiles();
    }

    loadQuestions() {
        try {
            return JSON.parse(fs.readFileSync(config.files.questions, 'utf8'));
        } catch (error) {
            console.error('Error loading questions:', error);
            return [];
        }
    }

    initializeAnswersFile() {
        try {
            if (!fs.existsSync(config.files.answers)) {
                // Create empty answers file
                fs.writeFileSync(config.files.answers, JSON.stringify({}, null, 2));
                console.log('Created new empty answers file');
            }
        } catch (error) {
            console.error('Error initializing answers file:', error);
            fs.writeFileSync(config.files.answers, JSON.stringify({}, null, 2));
        }
    }

    addClient(ws) {
        this.clients.push(ws);
        
        // Only process if client has a name
        if (ws.name) {
            // Load current answers and ensure client exists
            const answers = this.loadAnswers();
            if (!answers[ws.name]) {
                answers[ws.name] = [];
                fs.writeFileSync(config.files.answers, JSON.stringify(answers, null, 2));
            }
        }
    }

    removeClient(ws) {
        this.clients = this.clients.filter(client => client !== ws);
        
        // Only process if client has a name
        if (ws.name) {
            // Keep answers in file for session persistence, just remove from active answered clients
            // const answers = this.loadAnswers();
            // delete answers[ws.name]; // Don't delete answers to preserve session
            // fs.writeFileSync(config.files.answers, JSON.stringify(answers, null, 2));
            
            this.answeredClients.delete(ws.name);
        }
        
        if (ws === this.host) {
            this.host = null;
        }
    }

    setHost(ws) {
        this.host = ws;
        console.log(`${ws.name} is the host.`);
        
        // Send list of already connected participants to the new host
        this.sendExistingParticipantsToHost();
    }

    sendExistingParticipantsToHost() {
        if (!this.host) return;
        
        // Get all non-host clients
        const participants = this.clients.filter(client => client.role !== 'host' && client.name);
        
        if (participants.length > 0) {
            const existingAnswers = this.loadAnswers();
            
            participants.forEach(participant => {
                const isReturning = existingAnswers[participant.name] && existingAnswers[participant.name].length > 0;
                
                this.host.send(JSON.stringify({
                    type: 'participant_joined',
                    name: participant.name,
                    isReturning: isReturning
                }));
            });
            
            console.log(`Sent ${participants.length} existing participants to new host`);
        }
    }

    startQuiz() {
        this.quizInProgress = true;
        this.answeredClients.clear();
        this.currentSlideIndex = 0; // Reset to first slide
        
        // Clear all previous answers when starting a new quiz
        fs.writeFileSync(config.files.answers, JSON.stringify({}, null, 2));
        console.log('Cleared all previous answers for new quiz');
        
        this.sendSlideToClients(this.questions[this.currentSlideIndex]);
    }

    nextSlide() {
        if (this.currentSlideIndex < this.questions.length - 1) {
            if (this.questions[this.currentSlideIndex].type === 'question') {
                this.addNoAnswers();
            }
            this.currentSlideIndex++;
            this.answeredClients.clear();
            console.log('Moving to slide at index', this.currentSlideIndex);

            const currentSlide = this.questions[this.currentSlideIndex];
            this.handleSpecialSlides(currentSlide);
            return true;
        } else {
            this.sendSlideToClients({ type: 'title', content: 'Quiz Finished!' });
            return false;
        }
    }

    showCorrectAnswer() {
        const currentSlide = this.questions[this.currentSlideIndex];
        if (currentSlide && currentSlide.type === 'question') {
            // Send enhanced slide with correct answer revealed
            let enhancedSlide = { ...currentSlide };
            
            // Add media information if it's a question with media
            try {
                const mediaInfo = this.mediaService.getMediaInfo(currentSlide);
                enhancedSlide.mediaInfo = mediaInfo;
            } catch (error) {
                console.error('Error getting media info:', error);
            }
            
            // Mark that correct answer should be shown
            enhancedSlide.showCorrectAnswer = true;
            
            this.sendSlideToClients(enhancedSlide);
            console.log(`Showing correct answer: ${currentSlide.correct_answer}`);
        }
    }

    showAnswerForCurrentQuestion() {
        const currentSlide = this.questions[this.currentSlideIndex];
        if (currentSlide && currentSlide.type === 'question') {
            // Create answer slide
            const answerSlide = {
                type: 'show_answer',
                question: currentSlide.question,
                correct_answer: currentSlide.correct_answer,
                explanation: currentSlide.explanation || null
            };
            
            this.sendSlideToClients(answerSlide);
            console.log('Showing correct answer for current question');
            return true;
        }
        return false;
    }

    handleSpecialSlides(currentSlide) {
        if (currentSlide.type === 'check_answers') {
            const answers = this.loadAnswers();
            let questionsToShow;
            
            // Check scope to determine which questions to show
            if (currentSlide.scope === 'final') {
                // Show all questions for final check_answers
                questionsToShow = this.questions.filter(q => q.type === 'question');
            } else {
                // Show only current round questions (scope === 'round' or undefined)
                questionsToShow = this.getCurrentRoundQuestions();
            }
            
            this.sendSlideToClients({
                type: 'check_answers',
                content: currentSlide.content,
                answers: answers,
                questions: questionsToShow
            });
        } else if (currentSlide.type === 'results') {
            const answers = this.loadAnswers();
            
            // Always calculate cumulative results (total score from all rounds so far)
            const results = this.calculateCumulativeResults(answers);
            
            this.sendSlideToClients({
                type: 'results',
                content: currentSlide.content,
                results: results
            });
        } else {
            this.sendSlideToClients(currentSlide);
        }
    }
    
    getCurrentRoundQuestions() {
        // Find which round we're in based on current slide index
        let roundStart = 0;
        let roundEnd = this.questions.length;
        
        // Find the start of current round by looking backwards for round title
        for (let i = this.currentSlideIndex; i >= 0; i--) {
            if (this.questions[i] && this.questions[i].type === 'title' && 
                this.questions[i].content && 
                (this.questions[i].content.match(/KOLO\s+\d+/i) || this.questions[i].content.match(/^[IVX]+\./))) {
                roundStart = i + 1;
                break;
            }
        }
        
        // Find the end of current round by looking forwards for next round title or end
        for (let i = this.currentSlideIndex + 1; i < this.questions.length; i++) {
            if (this.questions[i] && this.questions[i].type === 'title' && 
                this.questions[i].content && 
                (this.questions[i].content.match(/KOLO\s+\d+/i) || this.questions[i].content.match(/^[IVX]+\./))) {
                roundEnd = i;
                break;
            }
        }
        
        // Return only questions from current round
        return this.questions.slice(roundStart, roundEnd).filter(q => q.type === 'question');
    }

    calculateCumulativeResults(answers) {
        // Calculate cumulative score from all answered questions so far
        const allQuestions = this.questions.filter(q => q.type === 'question');
        
        return Object.keys(answers)
            .filter(name => name !== 'Host')
            .map(name => {
                let score = 0;
                let questionIndex = 0;
                
                // Iterate through all slides to find question answers
                answers[name].forEach((answer, slideIndex) => {
                    if (answer && this.questions[slideIndex] && this.questions[slideIndex].type === 'question') {
                        const question = this.questions[slideIndex];
                        if (answer.answer === question.correct_answer) {
                            score++;
                        }
                    }
                });
                
                return { name, score };
            });
    }

    calculateResults(answers, questionsToCheck = null) {
        // If no specific questions provided, use all questions
        const questions = questionsToCheck || this.questions.filter(q => q.type === 'question');
        
        return Object.keys(answers)
            .filter(name => name !== 'Host')
            .map(name => {
                const score = answers[name].reduce((acc, answer, idx) => {
                    // Find the matching question in our questions array
                    const questionIndex = this.questions.findIndex((q, qIdx) => 
                        qIdx === idx && q.type === 'question'
                    );
                    
                    if (answer && questionIndex >= 0) {
                        const question = this.questions[questionIndex];
                        // Only count if this question is in our questionsToCheck list
                        if (!questionsToCheck || questionsToCheck.some(q => q.question === question.question)) {
                            return acc + (answer.answer === question.correct_answer ? 1 : 0);
                        }
                    }
                    return acc;
                }, 0);
                return { name, score };
            });
    }

    sendSlideToClients(slide) {
        console.log('sendSlideToClients called with slide:', slide?.type);
        console.log('Number of clients:', this.clients.length);
        
        // Clear any existing timers
        if (this.questionTimer) {
            clearTimeout(this.questionTimer);
            this.questionTimer = null;
        }
        if (this.correctAnswerTimer) {
            clearTimeout(this.correctAnswerTimer);
            this.correctAnswerTimer = null;
        }
        
        let enhancedSlide = { ...slide };
        
        // Add media information if it's a question with media
        if (slide && slide.type === 'question') {
            try {
                const mediaInfo = this.mediaService.getMediaInfo(slide);
                enhancedSlide.mediaInfo = mediaInfo;
            } catch (error) {
                console.error('Error getting media info:', error);
            }
            
            // Timer management is now handled client-side only
            // Server does not automatically show correct answers
            
            // Notify host about new question for status tracking
            if (this.host) {
                this.host.send(JSON.stringify({
                    type: 'new_question'
                }));
            }
        }

        this.clients.forEach((client, index) => {
            try {
                console.log(`Sending to client ${index}, readyState:`, client.readyState);
                if (client.readyState === 1) { // WebSocket.OPEN = 1
                    // If this is showing correct answer, only send to non-host clients
                    if (enhancedSlide.showCorrectAnswer && client.role === 'host') {
                        console.log('Skipping host for showCorrectAnswer slide');
                        return;
                    }
                    client.send(JSON.stringify({ type: 'slide', content: enhancedSlide }));
                    console.log('Slide sent successfully to client', index);
                }
            } catch (error) {
                console.error(`Error sending slide to client ${index}:`, error);
            }
        });
    }

    saveAnswer(clientName, questionIndex, answer) {
        if (questionIndex !== undefined && this.questions[questionIndex].type === 'question') {
            const currentQuestion = this.questions[questionIndex];
            const correctAnswer = currentQuestion.correct_answer;

            // Always load current answers from file
            const answers = this.loadAnswers();
            if (!answers[clientName]) answers[clientName] = [];
            
            // Ensure array is long enough
            while (answers[clientName].length <= questionIndex) {
                answers[clientName].push(null);
            }

            answers[clientName][questionIndex] = {
                question: currentQuestion.question,
                answer: answer,
                correct_answer: correctAnswer
            };

            // Save directly to file - no memory cache
            fs.writeFileSync(config.files.answers, JSON.stringify(answers, null, 2));
            console.log(`Answer saved to file for ${clientName}: ${answer}`);
        }
    }

    updateAnswer(clientName, questionIndex, isCorrect) {
        const answers = this.loadAnswers();
        console.log(`UpdateAnswer called: client=${clientName}, questionIndex=${questionIndex}, isCorrect=${isCorrect}`);
        console.log(`Question at index ${questionIndex}:`, this.questions[questionIndex]);
        
        if (answers[clientName] && this.questions[questionIndex]) {
            const oldAnswer = answers[clientName][questionIndex]?.answer;
            answers[clientName][questionIndex].answer = isCorrect
                ? this.questions[questionIndex].correct_answer
                : "manual_incorrect";
            
            console.log(`Changed answer from "${oldAnswer}" to "${answers[clientName][questionIndex].answer}"`);
            
            fs.writeFileSync(config.files.answers, JSON.stringify(answers, null, 2));
            console.log(`Updated answer for ${clientName} at question ${questionIndex}`);
        } else {
            console.log(`Update failed - client answers:`, answers[clientName]);
            console.log(`Question exists:`, !!this.questions[questionIndex]);
        }
    }

    addNoAnswers() {
        const currentQuestion = this.questions[this.currentSlideIndex];
        if (currentQuestion.type !== 'question') return;

        const answers = this.loadAnswers();

        this.clients.forEach(ws => {
            if (ws !== this.host) {
                if (!answers[ws.name]) answers[ws.name] = [];
                while (answers[ws.name].length <= this.currentSlideIndex) {
                    answers[ws.name].push(null);
                }
                if (!this.answeredClients.has(ws.name) && 
                    (!answers[ws.name][this.currentSlideIndex] || 
                     !answers[ws.name][this.currentSlideIndex].answer)) {
                    answers[ws.name][this.currentSlideIndex] = {
                        question: currentQuestion.question,
                        answer: "No answer provided.",
                        correct_answer: currentQuestion.correct_answer
                    };
                }
            }
        });

        fs.writeFileSync(config.files.answers, JSON.stringify(answers, null, 2));
    }

    loadAnswers() {
        try {
            return JSON.parse(fs.readFileSync(config.files.answers, 'utf8')) || {};
        } catch (error) {
            return {};
        }
    }

    getCurrentSlide() {
        return this.questions[this.currentSlideIndex];
    }

    getQuestions() {
        return this.questions;
    }

    getAnswers() {
        return this.loadAnswers();
    }

    getAvailableMedia() {
        return this.mediaService.getAvailableMedia();
    }

    validateQuestionMedia() {
        return this.mediaService.validateAllQuestionMedia(this.questions);
    }
}

module.exports = QuizService;