const express = require('express');
const {
  requireAuth,
  redirectIfAuthenticated,
  sanitizeNextUrl
} = require('../middlewares/authMiddleware');
const wishlistController = require('../controllers/wishlistController');
const itemController = require('../controllers/itemController');
const inviteController = require('../controllers/inviteController');

const router = express.Router();

// Rutas públicas
router.get('/', (req, res) => {
  if (req.user) {
    return res.redirect('/home');
  }
  return res.render('Pages/guest/inicio', {
    title: 'Inicio - Wishlist En Pareja',
    activePage: 'home'
  });
});

router.get('/login', redirectIfAuthenticated, (req, res) => {
  return res.render('Pages/guest/login', {
    title: 'Iniciar sesión - Couple Wish',
    activePage: 'login',
    nextUrl: sanitizeNextUrl(req.query.next),
    flashOk: req.query.ok || null,
    flashError: req.query.error || null
  });
});

router.get('/registro', redirectIfAuthenticated, (req, res) => {
  return res.render('Pages/guest/registro', {
    title: 'Crear cuenta - Couple Wish',
    activePage: 'register',
    nextUrl: sanitizeNextUrl(req.query.next),
    flashError: req.query.error || null
  });
});

// Rutas autenticadas
router.get('/home', requireAuth, wishlistController.renderHome);
router.get('/wishlists/:id', requireAuth, wishlistController.renderWishlist);
router.get('/items/:id', requireAuth, itemController.renderItemDetail);
router.get('/invite/:token', requireAuth, inviteController.renderAcceptInvite);
router.get('/invite-accept', (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (/^[a-f0-9]{16,128}$/i.test(token)) {
    return res.redirect(`/invite/${encodeURIComponent(token)}`);
  }
  return res.redirect('/home?error=Token+de+invitaci%C3%B3n+inv%C3%A1lido');
});

module.exports = router;
