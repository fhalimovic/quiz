const fs = require('fs');
const path = require('path');
const config = require('../config/config');
const Logger = require('../utils/Logger');

class MediaService {
    constructor() {
        this.mediaBaseUrl = '/media';
        this.supportedImageFormats = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.avif'];
        this.supportedAudioFormats = ['.mp3', '.wav', '.ogg', '.m4a'];
    }

    /**
     * Validates if a media file exists
     * @param {string} mediaPath - Path to media file relative to frontend
     * @returns {boolean}
     */
    validateMediaFile(mediaPath) {
        if (!mediaPath) return false;

        // Remote assets are validated by the browser at request time.
        if (/^https?:\/\//i.test(mediaPath)) {
            return true;
        }

        const normalizedPath = mediaPath.replace(/\\/g, '/').replace(/^\//, '');
        const candidates = [
            path.resolve(config.files.frontend, normalizedPath),
            path.resolve(normalizedPath)
        ];

        // Anything added from the editor lives in the data directory, which is
        // somewhere else entirely on a server.
        if (normalizedPath.startsWith('uploads/')) {
            candidates.push(path.resolve(config.files.uploads, normalizedPath.slice('uploads/'.length)));
        }

        return candidates.some(candidate => fs.existsSync(candidate));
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
     * Everything the editor can offer: the pictures and sounds shipped with the
     * project, plus whatever has been uploaded into the data directory.
     */
    getAvailableMedia() {
        const mediaFiles = {
            images: [],
            audio: []
        };

        const collect = (dir, urlPrefix, extensions, target) => {
            if (!fs.existsSync(dir)) return;
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const urlPath = urlPrefix ? `${urlPrefix}/${entry.name}` : entry.name;
                if (entry.isDirectory()) {
                    collect(path.join(dir, entry.name), urlPath, extensions, target);
                } else if (extensions.includes(path.extname(entry.name).toLowerCase())) {
                    target.push(urlPath);
                }
            }
        };

        try {
            collect(path.join(config.files.frontend, 'media', 'images'), 'media/images',
                this.supportedImageFormats, mediaFiles.images);
            collect(path.join(config.files.frontend, 'media', 'audio'), 'media/audio',
                this.supportedAudioFormats, mediaFiles.audio);
            collect('img', 'img', this.supportedImageFormats, mediaFiles.images);
            collect(config.files.uploads, 'uploads', this.supportedImageFormats, mediaFiles.images);
            collect(config.files.uploads, 'uploads', this.supportedAudioFormats, mediaFiles.audio);

            mediaFiles.images.sort();
            mediaFiles.audio.sort();
        } catch (error) {
            Logger.error('Error reading media directories:', error.message);
        }

        return mediaFiles;
    }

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