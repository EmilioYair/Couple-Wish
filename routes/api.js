const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middlewares/authMiddleware');
const wishlistController = require('../controllers/wishlistController');
const itemController = require('../controllers/itemController');
const inviteController = require('../controllers/inviteController');
const batchController = require('../controllers/batchController');

const router = express.Router();

const metadataLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    fallback: true,
    error: 'Alcanzaste el límite temporal de lectura de metadatos. Captura los datos manualmente.'
  }
});

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: 'Demasiadas subidas de imagen seguidas. Espera unos minutos.'
  }
});

const rawImageParser = express.raw({
  type: ['image/jpeg', 'image/png', 'image/webp'],
  limit: '3mb'
});

router.use(requireAuth);

// Wishlists
router.get('/wishlists', wishlistController.getWishlistsApi);
router.post('/wishlists', wishlistController.createWishlist);
router.get('/wishlists/:id', wishlistController.getWishlistByIdApi);
router.patch('/wishlists/:id/visibility', wishlistController.updateMemberHomeVisibility);
router.post('/wishlists/:id/visibility', wishlistController.updateMemberHomeVisibility);

// Fase 2: Invitaciones por token (sin exponer public.users)
router.post('/wishlists/:id/invites', inviteController.createInvite);
router.delete('/wishlists/:id/invites/:inviteId', inviteController.revokeInvite);
router.post('/wishlists/:id/invites/:inviteId/delete', inviteController.revokeInvite);
router.post('/invites/:token/accept', inviteController.acceptInvite);

// Fase 2: Curaduría en lotes de 3 ítems
router.post('/wishlists/:wishlistId/batches', batchController.proposeBatch);
router.post('/batches/:batchId/review', batchController.reviewBatch);

// Items e imágenes (URL directa o subida a Supabase Storage <= 3 MB)
router.post('/wishlists/:wishlistId/items', itemController.createItem);
router.post(
  '/wishlists/:wishlistId/images/upload',
  uploadLimiter,
  rawImageParser,
  itemController.uploadWishlistImageApi
);
router.get('/items/:id', itemController.getItemApi);
router.patch('/items/:id', itemController.updateItem);
router.post('/items/:id', itemController.updateItem);
router.delete('/items/:id', itemController.deleteItem);
router.post('/items/:id/delete', itemController.deleteItem);
router.patch('/items/:id/status', itemController.updateItemStatus);
router.post('/items/:id/status', itemController.updateItemStatus);
router.post('/items/:id/surprise-state', itemController.updateSurpriseState);
router.post('/items/:id/image', itemController.updateItemImage);
router.post(
  '/items/:id/image/upload',
  uploadLimiter,
  rawImageParser,
  itemController.uploadItemImageApi
);

// Purchase links + extracción OG/JSON-LD con fallback manual (Fase 2)
router.post('/items/:id/links', itemController.addPurchaseLink);
router.patch('/links/:linkId', itemController.updatePurchaseLink);
router.post('/links/:linkId', itemController.updatePurchaseLink);
router.delete('/links/:linkId', itemController.deletePurchaseLink);
router.post('/links/:linkId/delete', itemController.deletePurchaseLink);
router.post('/metadata/extract', metadataLimiter, itemController.extractLinkMetadataApi);
router.post('/links/:linkId/refresh', metadataLimiter, itemController.refreshPurchaseLink);

// Comments (con bandera opcional is_surprise_hidden)
router.post('/items/:id/comments', itemController.addComment);

module.exports = router;
