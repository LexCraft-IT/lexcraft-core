import { Router } from 'express';
import * as annotationController from '../controllers/annotationController';
import { searchNotes } from '../controllers/ownNotesController';
import { authenticate } from '../middleware/auth';
import { NOTE_SEARCHES_PER_MINUTE, perUserLimit } from '../middleware/rateLimiter';

const router = Router();

// All annotation routes require authentication
router.use(authenticate);

// The caller's own notes and highlights, by words or all of them, a page at a time.
router.post('/annotations/search', perUserLimit('rl:note-search', NOTE_SEARCHES_PER_MINUTE, 60), searchNotes);
router.post('/annotations', annotationController.createAnnotation);
router.get('/annotations', annotationController.getAnnotations); // ?normaKey=...&type=...
router.put('/annotations/:id', annotationController.updateAnnotation);
router.delete('/annotations/:id', annotationController.deleteAnnotation);

export default router;
