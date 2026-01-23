class QuizController {
    constructor(quizService) {
        this.quizService = quizService;
    }

    startQuiz(req, res) {
        console.log('startQuiz called');
        try {
            console.log('Calling quizService.startQuiz()');
            this.quizService.startQuiz();
            console.log('Quiz started successfully');
            res.json({ message: 'Quiz Started', success: true });
        } catch (error) {
            console.error('Error starting quiz:', error);
            res.status(500).json({ error: 'Failed to start quiz', details: error.message });
        }
    }

    nextSlide(req, res) {
        try {
            const hasNext = this.quizService.nextSlide();
            if (hasNext) {
                res.json({ message: 'Next slide', success: true });
            } else {
                res.json({ message: 'Quiz over', success: true, finished: true });
            }
        } catch (error) {
            console.error('Error moving to next slide:', error);
            res.status(500).json({ error: 'Failed to move to next slide' });
        }
    }

    getAnswers(req, res) {
        try {
            const answers = this.quizService.getAnswers();
            res.json(answers);
        } catch (error) {
            console.error('Error getting answers:', error);
            res.status(500).json({ error: 'Failed to load answers' });
        }
    }

    getQuestions(req, res) {
        try {
            const questions = this.quizService.getQuestions();
            res.json(questions);
        } catch (error) {
            console.error('Error getting questions:', error);
            res.status(500).json({ error: 'Failed to load questions' });
        }
    }

    getStatus(req, res) {
        try {
            res.json({
                quizInProgress: this.quizService.quizInProgress,
                currentSlideIndex: this.quizService.currentSlideIndex,
                totalSlides: this.quizService.questions.length,
                connectedClients: this.quizService.clients.length,
                hasHost: !!this.quizService.host
            });
        } catch (error) {
            console.error('Error getting status:', error);
            res.status(500).json({ error: 'Failed to get status' });
        }
    }

    resetQuiz(req, res) {
        try {
            this.quizService.currentSlideIndex = 0;
            this.quizService.quizInProgress = false;
            this.quizService.answeredClients.clear();
            
            // Clear answers file completely
            const fs = require('fs');
            const config = require('../config/config');
            fs.writeFileSync(config.files.answers, JSON.stringify({}, null, 2));
            
            res.json({ message: 'Quiz reset successfully', success: true });
        } catch (error) {
            console.error('Error resetting quiz:', error);
            res.status(500).json({ error: 'Failed to reset quiz' });
        }
    }

    clearAnswers(req, res) {
        try {
            const fs = require('fs');
            const config = require('../config/config');
            fs.writeFileSync(config.files.answers, JSON.stringify({}, null, 2));
            res.json({ message: 'All answers cleared', success: true });
        } catch (error) {
            console.error('Error clearing answers:', error);
            res.status(500).json({ error: 'Failed to clear answers' });
        }
    }

    getAvailableMedia(req, res) {
        try {
            const media = this.quizService.getAvailableMedia();
            res.json(media);
        } catch (error) {
            console.error('Error getting available media:', error);
            res.status(500).json({ error: 'Failed to get available media' });
        }
    }

    validateMedia(req, res) {
        try {
            const validation = this.quizService.validateQuestionMedia();
            res.json(validation);
        } catch (error) {
            console.error('Error validating media:', error);
            res.status(500).json({ error: 'Failed to validate media' });
        }
    }

    // Admin Functions
    jumpToSlide(req, res) {
        try {
            const { slideIndex } = req.body;
            this.quizService.jumpToSlide(slideIndex);
            res.json({ message: 'Jumped to slide', success: true });
        } catch (error) {
            console.error('Error jumping to slide:', error);
            res.status(500).json({ error: 'Failed to jump to slide' });
        }
    }

    previousSlide(req, res) {
        try {
            this.quizService.previousSlide();
            res.json({ message: 'Went to previous slide', success: true });
        } catch (error) {
            console.error('Error going to previous slide:', error);
            res.status(500).json({ error: 'Failed to go to previous slide' });
        }
    }

    repeatQuestion(req, res) {
        try {
            this.quizService.repeatQuestion();
            res.json({ message: 'Question repeated', success: true });
        } catch (error) {
            console.error('Error repeating question:', error);
            res.status(500).json({ error: 'Failed to repeat question' });
        }
    }
}

module.exports = QuizController;