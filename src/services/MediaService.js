const fs = require('fs');
const path = require('path');
const config = require('../config/config');

class MediaService {
    constructor() {
        this.mediaBaseUrl = '/media';
        this.supportedImageFormats = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
        this.supportedAudioFormats = ['.mp3', '.wav', '.ogg', '.m4a'];
    }

    /**
     * Validates if a media file exists
     * @param {string} mediaPath - Path to media file relative to frontend
     * @returns {boolean}
     */
    validateMediaFile(mediaPath) {
        const fullPath = path.join(config.files.frontend, mediaPath);
        return fs.existsSync(fullPath);
    }

    /**
     * Gets media information for a question
     * @param {Object} question - Question object
     * @returns {Object} - Media info with validation status
     */
    getMediaInfo(question) {
        const mediaInfo = {
            hasImage: false,
            hasAudio: false,
            imageValid: false,
            audioValid: false,
            imagePath: null,
            audioPath: null,
            audioDuration: null
        };

        // Check for image
        if (question.image) {
            mediaInfo.hasImage = true;
            mediaInfo.imagePath = question.image;
            mediaInfo.imageValid = this.validateMediaFile(question.image);
            
            if (!mediaInfo.imageValid) {
                console.warn(`Image not found: ${question.image}`);
            }
        }

        // Check for audio
        if (question.audio) {
            mediaInfo.hasAudio = true;
            mediaInfo.audioPath = question.audio;
            mediaInfo.audioValid = this.validateMediaFile(question.audio);
            mediaInfo.audioDuration = question.audio_duration || 30; // default 30 seconds
            
            if (!mediaInfo.audioValid) {
                console.warn(`Audio file not found: ${question.audio}`);
            }
        }

        return mediaInfo;
    }

    /**
     * Creates sample media files for testing
     */
    createSampleFiles() {
        // Create sample image placeholder
        const sampleImagePath = path.join(config.files.frontend, 'media', 'images', 'sample-animal.jpg');
        const sampleScenePath = path.join(config.files.frontend, 'media', 'images', 'sample-scene.jpg');
        
        if (!fs.existsSync(sampleImagePath)) {
            // Create a simple SVG as placeholder
            const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
                <rect width="400" height="300" fill="#f0f0f0" stroke="#ccc" stroke-width="2"/>
                <text x="200" y="150" text-anchor="middle" font-family="Arial" font-size="24" fill="#666">
                    Sample Animal Image
                </text>
                <text x="200" y="180" text-anchor="middle" font-family="Arial" font-size="16" fill="#999">
                    Replace with actual image
                </text>
            </svg>`;
            
            fs.writeFileSync(sampleImagePath.replace('.jpg', '.svg'), svgContent);
        }

        if (!fs.existsSync(sampleScenePath)) {
            const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
                <rect width="400" height="300" fill="#ff7f00" stroke="#ccc" stroke-width="2"/>
                <circle cx="80" cy="80" r="50" fill="#ffff00"/>
                <rect x="0" y="200" width="400" height="100" fill="#4169e1"/>
                <text x="200" y="250" text-anchor="middle" font-family="Arial" font-size="18" fill="white">
                    Sample Scene (Sunset)
                </text>
            </svg>`;
            
            fs.writeFileSync(sampleScenePath.replace('.jpg', '.svg'), svgContent);
        }

        // Create audio placeholder info
        const audioInfoPath = path.join(config.files.frontend, 'media', 'audio', 'README.txt');
        if (!fs.existsSync(audioInfoPath)) {
            fs.writeFileSync(audioInfoPath, `Audio Files Folder
===================

Place your audio files here:
- sample-song.mp3
- other-audio-files.mp3

Supported formats: ${this.supportedAudioFormats.join(', ')}

For testing, you can use online audio samples or create your own.
`);
        }
    }

    /**
     * Gets all available media files
     * @returns {Object} - Object with images and audio arrays
     */
    getAvailableMedia() {
        const mediaFiles = {
            images: [],
            audio: []
        };

        try {
            const imagesDir = path.join(config.files.frontend, 'media', 'images');
            const audioDir = path.join(config.files.frontend, 'media', 'audio');

            if (fs.existsSync(imagesDir)) {
                mediaFiles.images = fs.readdirSync(imagesDir)
                    .filter(file => this.supportedImageFormats.includes(path.extname(file).toLowerCase()))
                    .map(file => `media/images/${file}`);
            }

            if (fs.existsSync(audioDir)) {
                mediaFiles.audio = fs.readdirSync(audioDir)
                    .filter(file => this.supportedAudioFormats.includes(path.extname(file).toLowerCase()))
                    .map(file => `media/audio/${file}`);
            }
        } catch (error) {
            console.error('Error reading media directories:', error);
        }

        return mediaFiles;
    }

    /**
     * Validates all media files in questions
     * @param {Array} questions - Array of question objects
     * @returns {Array} - Array of validation results
     */
    validateAllQuestionMedia(questions) {
        return questions
            .filter(q => q.type === 'question')
            .map(question => ({
                question: question.question,
                questionType: question.question_type,
                mediaInfo: this.getMediaInfo(question),
                isValid: this.getMediaInfo(question).imageValid !== false && 
                        this.getMediaInfo(question).audioValid !== false
            }));
    }
}

module.exports = MediaService;