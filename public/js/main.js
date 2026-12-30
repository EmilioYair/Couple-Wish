// Wishlist En Pareja (Couple Wish) - Interactividad cliente
document.addEventListener('DOMContentLoaded', () => {
  // Toggle ver/ocultar contraseña accesible (sin onclick inline)
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;

      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-pressed', String(!showing));
      btn.setAttribute('aria-label', showing ? 'Mostrar contraseña' : 'Ocultar contraseña');

      const icon = btn.querySelector('.material-symbols-outlined');
      if (icon) {
        icon.textContent = showing ? 'visibility' : 'visibility_off';
      }
    });
  });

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

  // Fase 2 + Fase 4 + UX: Autocompletar enlace con OG/JSON-LD + storeName/slug fallback
  // Regla: SOLO llena campos vacíos para no sobrescribir lo escrito manualmente.
  function fillIfEmpty(inputEl, value) {
    if (!inputEl || value === null || value === undefined) return false;
    const str = String(value).trim();
    if (!str) return false;
    if (String(inputEl.value || '').trim().length > 0) return false;
    inputEl.value = str;
    return true;
  }

  function showMetaBanner(bannerEl, message, type) {
    if (!bannerEl) return;
    bannerEl.textContent = message;
    bannerEl.className = 'px-3 py-2 rounded-xl text-xs border ' + (
      type === 'ok'
        ? 'bg-surface-soft border-surface-border text-surface-ink'
        : 'bg-accent-100 border-accent-300 text-accent-900'
    );
  }

  function wireMetadataAutofill(cfg) {
    const btn = document.getElementById(cfg.btnId);
    const urlInput = document.getElementById(cfg.urlId);
    if (!btn || !urlInput) return;

    const titleInput = cfg.titleId ? document.getElementById(cfg.titleId) : null;
    const labelInput = cfg.labelId ? document.getElementById(cfg.labelId) : null;
    const priceInput = cfg.priceId ? document.getElementById(cfg.priceId) : null;
    const currencyInput = cfg.currencyId ? document.getElementById(cfg.currencyId) : null;
    const stockSelect = cfg.stockId ? document.getElementById(cfg.stockId) : null;
    const imageInput = cfg.imageInputId ? document.getElementById(cfg.imageInputId) : null;
    const imageBox = cfg.imageBoxId ? document.getElementById(cfg.imageBoxId) : null;
    const imagePreview = cfg.imagePreviewId ? document.getElementById(cfg.imagePreviewId) : null;
    const statusBanner = cfg.statusId ? document.getElementById(cfg.statusId) : null;
    const detectedInfo = cfg.detectedInfoId ? document.getElementById(cfg.detectedInfoId) : null;
    const storeText = cfg.storeTextId ? document.getElementById(cfg.storeTextId) : null;
    const titleText = cfg.titleTextId ? document.getElementById(cfg.titleTextId) : null;

    btn.addEventListener('click', async () => {
      const url = urlInput.value.trim();
      if (!url) {
        showMetaBanner(statusBanner, 'Primero pega una URL http:// o https://.', 'warn');
        urlInput.focus();
        return;
      }

      btn.disabled = true;
      showMetaBanner(statusBanner, 'Consultando tienda y producto...', 'ok');
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);

      try {
        const response = await fetch('/api/metadata/extract', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify({ url }),
          signal: controller.signal
        });
        const data = await response.json();

        const filled = [];
        if (fillIfEmpty(titleInput, data?.title)) filled.push('título');
        if (fillIfEmpty(labelInput, data?.storeName)) filled.push('tienda');
        if (fillIfEmpty(priceInput, data?.price_amount)) filled.push('precio');
        if (currencyInput && data?.currency && (!currencyInput.value.trim() || currencyInput.value === 'MXN')) {
          currencyInput.value = data.currency;
        }
        if (stockSelect && data?.stock_status && stockSelect.value === 'UNKNOWN') {
          stockSelect.value = data.stock_status;
        } else if (stockSelect && stockSelect.tagName === 'INPUT' && data?.stock_status) {
          stockSelect.value = data.stock_status;
        }

        if (detectedInfo) {
          if (data?.storeName || data?.title) {
            if (storeText) storeText.textContent = data.storeName || 'Tienda';
            if (titleText) titleText.textContent = data.title ? `· ${data.title}` : '';
            detectedInfo.classList.remove('hidden');
          } else {
            detectedInfo.classList.add('hidden');
          }
        }

        if (data?.image && imageInput && fillIfEmpty(imageInput, data.image)) {
          filled.push('imagen');
          if (imagePreview) {
            imagePreview.src = data.image;
            imagePreview.classList.remove('hidden');
          }
          if (imageBox) imageBox.classList.remove('hidden');
        } else if (data?.image && imageBox && imagePreview && imageInput) {
          // Ya tenía URL manual; solo mostramos preview si el campo coincide
          if (imageInput.value.trim() === data.image) {
            imagePreview.src = data.image;
            imagePreview.classList.remove('hidden');
            imageBox.classList.remove('hidden');
          }
        } else if (imageBox && (!imageInput || !imageInput.value.trim())) {
          imageBox.classList.add('hidden');
        }

        if (data?.blocked === true || data?.fallback === true || response.status === 403 || response.status === 429) {
          showMetaBanner(
            'La tienda bloqueó la lectura automática; se completó tienda y nombre desde el enlace. Agrega precio y foto manualmente o usa Subir foto.',
            'warn'
          );
          return;
        }

        if (!response.ok || !data?.ok) {
          const hint = filled.length > 0
            ? ` Se sugirió: ${filled.join(', ')}.`
            : '';
          showMetaBanner(
            (data?.error || 'No se pudieron leer todos los metadatos.') + hint + ' Completa precio y foto manualmente.',
            'warn'
          );
          return;
        }

        const missingFields = [];
        if (priceInput && !priceInput.value.trim()) missingFields.push('precio');
        if (imageInput && !imageInput.value.trim()) missingFields.push('imagen');
        if (missingFields.length > 0) {
          showMetaBanner(
            `Lectura automática completada, pero faltan ${missingFields.join(' e ')}. Completa esos campos manualmente o usa Subir foto.`,
            'warn'
          );
          return;
        }

        const labelSummary = [
          data.storeName ? data.storeName : null,
          data.title ? `"${data.title}"` : null,
          data.cached ? '(caché)' : `(${data.source || 'auto'})`
        ].filter(Boolean).join(' · ');

        const filledNote = filled.length > 0
          ? ` Campos llenados: ${filled.join(', ')}.`
          : ' Tus campos ya tenían texto y no se sobrescribieron.';

        showMetaBanner(`Detectado: ${labelSummary}.${filledNote}`, 'ok');
      } catch (error) {
        showMetaBanner(
          error.name === 'AbortError'
            ? 'La consulta agotó el tiempo de espera. Completa los campos manualmente.'
            : 'No se recibió una respuesta válida del servidor. Completa los campos manualmente.',
          'warn'
        );
      } finally {
        clearTimeout(timeoutId);
        btn.disabled = false;
        if (statusBanner?.textContent === 'Consultando tienda y producto...') {
          showMetaBanner('La consulta terminó sin resultados. Completa los campos manualmente.', 'warn');
        }
      }
    });
  }

  // Enlaces de compra (item-detalle.ejs)
  wireMetadataAutofill({
    btnId: 'extractMetadataBtn',
    urlId: 'purchaseLinkUrlInput',
    priceId: 'purchaseLinkPriceInput',
    currencyId: 'purchaseLinkCurrencyInput',
    stockId: 'purchaseLinkStockSelect',
    imageInputId: 'purchaseLinkImageInput',
    imageBoxId: 'metadataImagePreviewBox',
    imagePreviewId: 'metadataImagePreview',
    statusId: 'metadataStatusBanner',
    detectedInfoId: 'metadataDetectedInfo',
    storeTextId: 'metadataStoreNameText',
    titleTextId: 'metadataTitleText'
  });

  // Agregar ítem individual (wishlist.ejs)
  wireMetadataAutofill({
    btnId: 'newItemExtractBtn',
    urlId: 'newItemUrlInput',
    titleId: 'newItemTitleInput',
    labelId: 'newItemLabelInput',
    priceId: 'newItemPriceInput',
    currencyId: 'newItemCurrencyInput',
    stockId: 'newItemStockInput',
    imageInputId: 'newItemImageUrlInput',
    imagePreviewId: 'newItemImagePreview',
    statusId: 'newItemMetaStatus'
  });
});
