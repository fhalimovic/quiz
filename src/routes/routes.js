const express = require('express');
const QuizController = require('../controllers/QuizController');

function createRoutes(quizService) {
    const router = express.Router();
    const quizController = new QuizController(quizService);

    // Quiz control routes
    router.get('/start-quiz', (req, res) => quizController.startQuiz(req, res));
    router.get('/next-slide', (req, res) => quizController.nextSlide(req, res));
    router.get('/reset-quiz', (req, res) => quizController.resetQuiz(req, res));
    router.get('/clear-answers', (req, res) => quizController.clearAnswers(req, res));

    // Admin API routes
    router.post('/api/jump-slide', (req, res) => quizController.jumpToSlide(req, res));
    router.post('/api/previous-slide', (req, res) => quizController.previousSlide(req, res));
    router.post('/api/repeat-question', (req, res) => quizController.repeatQuestion(req, res));
    router.post('/api/reset-quiz', (req, res) => quizController.resetQuiz(req, res));

    // Data routes
    router.get('/answers', (req, res) => quizController.getAnswers(req, res));
    router.get('/questions', (req, res) => quizController.getQuestions(req, res));
    router.get('/status', (req, res) => quizController.getStatus(req, res));
    
    // Debug route
    router.get('/debug', (req, res) => {
        res.json({
            status: 'OK',
            timestamp: new Date().toISOString(),
            quizStatus: quizService.getStatus(),
            connections: 'WebSocket status will be added',
            headers: req.headers,
            url: req.url
        });
    });

    // Media routes
    router.get('/media/available', (req, res) => quizController.getAvailableMedia(req, res));
    router.get('/media/validate', (req, res) => quizController.validateMedia(req, res));

    return router;
}

module.exports = createRoutes;