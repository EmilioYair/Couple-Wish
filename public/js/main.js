// Wishlist En Pareja (Couple Wish) - Interactividad cliente
document.addEventListener('DOMContentLoaded', () => {
  // Fallback limpio cuando una imagen externa falla (sin onerror inline)
  function applyImageFallback(img) {
    if (!img || !img.hasAttribute('data-img-fallback')) return;
    img.classList.add('hidden');
    const container = img.parentElement;
    const placeholder = container ? container.querySelector('[data-fallback-icon]') : null;
    if (placeholder) {
      placeholder.classList.remove('hidden');
      placeholder.classList.add('flex');
    }
  }

  document.addEventListener('error', (event) => {
    const target = event.target;
    if (target && target.tagName === 'IMG' && target.hasAttribute('data-img-fallback')) {
      applyImageFallback(target);
    }
  }, true);

  document.querySelectorAll('img[data-img-fallback]').forEach((img) => {
    if (img.complete && img.naturalWidth === 0) {
      applyImageFallback(img);
    }
  });

  // Efecto sombra en navbar al hacer scroll
  const topNav = document.getElementById('top-nav');
  if (topNav) {
    window.addEventListener('scroll', () => {
      topNav.classList.toggle('scrolled-nav', window.scrollY > 10);
    }, { passive: true });
  }

  // Menú móvil (si existe en alguna vista legacy)
  const mobileBtn = document.getElementById('mobileMenuBtn');
  const mobileMenu = document.getElementById('mobileMenu');
  if (mobileBtn && mobileMenu) {
    mobileBtn.addEventListener('click', () => {
      const isHidden = mobileMenu.classList.toggle('hidden');
      mobileBtn.setAttribute('aria-expanded', String(!isHidden));
    });
  }

  // Apertura y cierre de modales
  document.querySelectorAll('[data-open-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-open-modal');
      const modal = targetId ? document.getElementById(targetId) : null;
      if (modal) {
        modal.classList.remove('hidden');
        const input = modal.querySelector('input, textarea');
        if (input) input.focus();
      }
    });
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-close-modal');
      const modal = targetId ? document.getElementById(targetId) : null;
      if (modal) modal.classList.add('hidden');
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      document.querySelectorAll('[role="dialog"]').forEach((dialog) => {
        dialog.classList.add('hidden');
      });
    }
  });

  // Botón copiar enlace de invitación
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const inputId = btn.getAttribute('data-copy-target');
      const input = inputId ? document.getElementById(inputId) : null;
      if (!input) return;

      const originalLabel = btn.textContent;
      try {
        await navigator.clipboard.writeText(input.value);
        btn.textContent = '¡Copiado!';
      } catch {
        input.select();
        document.execCommand('copy');
        btn.textContent = '¡Copiado!';
      }
      setTimeout(() => {
        btn.textContent = originalLabel;
      }, 1800);
    });
  });

  // Fase 4: Subida directa de foto (JPEG/PNG/WebP, máx. 3 MB) a Supabase Storage
  const ALLOWED_UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

  document.querySelectorAll('input[type="file"][data-image-upload-url]').forEach((fileInput) => {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;

      const uploadUrl = fileInput.getAttribute('data-image-upload-url');
      const targetInputId = fileInput.getAttribute('data-target-input');
      const previewImgId = fileInput.getAttribute('data-preview-img');
      const statusElId = fileInput.getAttribute('data-status-el');
      const reloadOnSuccess = fileInput.getAttribute('data-reload-on-success') === 'true';

      const targetInput = targetInputId ? document.getElementById(targetInputId) : null;
      const previewImg = previewImgId ? document.getElementById(previewImgId) : null;
      const statusEl = statusElId ? document.getElementById(statusElId) : null;

      function setStatus(msg, isError) {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.className = 'text-[11px] font-medium ' + (
          isError ? 'text-accent-900' : 'text-surface-ink'
        );
      }

      if (!ALLOWED_UPLOAD_TYPES.includes(file.type)) {
        setStatus('Formato inválido. Usa JPEG, PNG o WebP.', true);
        fileInput.value = '';
        return;
      }

      if (file.size > MAX_UPLOAD_BYTES) {
        setStatus('La foto supera el máximo de 3 MB.', true);
        fileInput.value = '';
        return;
      }

      setStatus('Subiendo foto a Supabase Storage...', false);

      try {
        const res = await fetch(uploadUrl, {
          method: 'POST',
          headers: {
            'Content-Type': file.type,
            Accept: 'application/json'
          },
          body: file
        });
        const data = await res.json();

        if (!res.ok || !data?.ok || !data?.image_url) {
          setStatus(data?.error || 'No se pudo subir la imagen.', true);
          return;
        }

        if (targetInput) {
          targetInput.value = data.image_url;
        }
        if (previewImg) {
          previewImg.src = data.image_url;
          previewImg.classList.remove('hidden');
        }
        setStatus('Foto subida correctamente.', false);

        if (reloadOnSuccess) {
          setTimeout(() => window.location.reload(), 350);
        }
      } catch {
        setStatus('Error de red al subir la imagen.', true);
      } finally {
        fileInput.value = '';
      }
    });
  });

  // Fase 2 + Fase 4: Autocompletar enlace con OG/JSON-LD (incluye og:image / JSON-LD image)
  const extractBtn = document.getElementById('extractMetadataBtn');
  const urlInput = document.getElementById('purchaseLinkUrlInput');
  const priceInput = document.getElementById('purchaseLinkPriceInput');
  const currencyInput = document.getElementById('purchaseLinkCurrencyInput');
  const stockSelect = document.getElementById('purchaseLinkStockSelect');
  const statusBanner = document.getElementById('metadataStatusBanner');
  const metaImageBox = document.getElementById('metadataImagePreviewBox');
  const metaImagePreview = document.getElementById('metadataImagePreview');
  const metaImageInput = document.getElementById('purchaseLinkImageInput');

  function showMetaBanner(message, type) {
    if (!statusBanner) return;
    statusBanner.textContent = message;
    statusBanner.className = 'px-3 py-2 rounded-xl text-xs border ' + (
      type === 'ok'
        ? 'bg-surface-soft border-surface-border text-surface-ink'
        : 'bg-accent-100 border-accent-300 text-accent-900'
    );
  }

  if (extractBtn && urlInput) {
    extractBtn.addEventListener('click', async () => {
      const url = urlInput.value.trim();
      if (!url) {
        showMetaBanner('Primero pega una URL http:// o https://.', 'warn');
        urlInput.focus();
        return;
      }

      extractBtn.disabled = true;
      showMetaBanner('Consultando metadatos de la tienda...', 'ok');

      try {
        const response = await fetch('/api/metadata/extract', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify({ url })
        });
        const data = await response.json();

        if (!data || !data.ok) {
          if (metaImageBox) metaImageBox.classList.add('hidden');
          showMetaBanner(
            (data?.error || 'No se pudieron leer metadatos.') + ' Completa los campos manualmente.',
            'warn'
          );
          return;
        }

        if (priceInput && data.price_amount !== null && data.price_amount !== undefined) {
          priceInput.value = data.price_amount;
        }
        if (currencyInput && data.currency) {
          currencyInput.value = data.currency;
        }
        if (stockSelect && data.stock_status) {
          stockSelect.value = data.stock_status;
        }

        if (data.image && metaImageBox && metaImagePreview && metaImageInput) {
          metaImageInput.value = data.image;
          metaImagePreview.src = data.image;
          metaImagePreview.onerror = () => {
            metaImagePreview.classList.add('hidden');
          };
          metaImagePreview.classList.remove('hidden');
          metaImageBox.classList.remove('hidden');
        } else if (metaImageBox) {
          metaImageBox.classList.add('hidden');
          if (metaImageInput) metaImageInput.value = '';
        }

        const details = [
          data.title ? `"${data.title}"` : null,
          data.image ? '· imagen detectada' : null,
          data.cached ? '(caché)' : `(${data.source || 'auto'})`
        ].filter(Boolean).join(' ');

        showMetaBanner(`Metadatos detectados ${details}. Verifica antes de guardar.`, 'ok');
      } catch {
        showMetaBanner('Sin respuesta del servidor. Captura precio y stock manualmente.', 'warn');
      } finally {
        extractBtn.disabled = false;
      }
    });
  }
});
