(async function () {
  const cfg = await chrome.storage.local.get(null);
  if (!cfg.enabled) return;

  console.log('[AutoCheckout] Tool đang hoạt động...', cfg);

  const path = window.location.pathname;

  // =========================================================================
  // PHẦN 1: CHƯA VÀO CHECKOUT -> QUÉT SẢN PHẨM & THÊM GIỎ HÀNG
  // =========================================================================
  if (!path.includes('/checkouts')) {
    if (!cfg.variantId && !cfg.keywords) {
      console.warn('[AutoCheckout] Chưa nhập Variant ID hoặc Từ khóa sản phẩm trong Popup!');
      return;
    }

    function getTodayFormatted() {
      const now = new Date();
      const dd = String(now.getDate()).padStart(2, '0');
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const yyyy = now.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    }

    async function addToCartAndGo(variantId, qty) {
      console.log(`[AutoCheckout] Đang thêm giỏ: variant=${variantId}, qty=${qty}`);
      const res = await fetch('/cart/add.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `id=${variantId}&quantity=${qty}`
      });
      if (res.ok) {
        if (cfg.checkTime) {
          const dateStr = cfg.checkDate || getTodayFormatted();
          const deliveryVal = `${dateStr} → ${cfg.checkTime}`;
          const params = new URLSearchParams();
          params.set('attributes[Thời gian giao hàng]', deliveryVal);
          await fetch('/cart/update.js', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: params.toString()
          });
          console.log(`[AutoCheckout] Đã đặt thời gian check đơn: ${deliveryVal}`);
        }
        console.log('[AutoCheckout] Thêm giỏ thành công -> chuyển sang /checkout');
        window.location.href = '/checkout';
        return true;
      }
      const errText = await res.text().catch(() => '');
      console.warn(`[AutoCheckout] Thêm giỏ thất bại (${res.status}):`, errText);
      return false;
    }

    let attempt = 0;
    async function monitorLoop() {
      attempt++;
      const qty = parseInt(cfg.quantity, 10) || 1;
      const delay = parseInt(cfg.pollDelay, 10) || 500;

      try {
        // Trường hợp 1: Đã có sẵn variantId -> bắn thẳng
        if (cfg.variantId) {
          const ok = await addToCartAndGo(cfg.variantId, qty);
          if (ok) return;
        } else if (cfg.keywords) {
          // Trường hợp 2: Quét sản phẩm mới lên kệ qua API
          const keywords = cfg.keywords.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
          const url = `/collections/all/products.json?sort_by=created-descending&limit=20&t=${Date.now()}`;
          const res = await fetch(url);

          if (res.ok) {
            const data = await res.json();
            const products = data.products || [];
            const matchedProducts = products.filter((p) => {
              const title = p.title.toLowerCase();
              return keywords.every((kw) => title.includes(kw));
            });

            if (matchedProducts.length > 0) {
              const targetOpt = (cfg.targetOption || '').toLowerCase();
              let pickedProduct = null;
              let pickedVariant = null;

              // Ưu tiên 1: khớp cả từ khóa lẫn phân loại còn hàng
              for (const p of matchedProducts) {
                const v = (p.variants || []).find(
                  (item) => item.available && (!targetOpt || item.title.toLowerCase().includes(targetOpt))
                );
                if (v) {
                  pickedProduct = p;
                  pickedVariant = v;
                  break;
                }
              }

              // Ưu tiên 2: fallback sang biến thể còn hàng đầu tiên trong các SP khớp từ khóa
              if (!pickedVariant) {
                for (const p of matchedProducts) {
                  const v = (p.variants || []).find((item) => item.available);
                  if (v) {
                    pickedProduct = p;
                    pickedVariant = v;
                    break;
                  }
                }
              }

              if (pickedVariant) {
                console.log(`[AutoCheckout] Bắt được: ${pickedProduct.title} - ${pickedVariant.title}`);
                const ok = await addToCartAndGo(pickedVariant.id, qty);
                if (ok) return;
              } else if (attempt === 1) {
                console.warn(
                  `[AutoCheckout] Thấy ${matchedProducts.length} SP khớp (${matchedProducts.map((p) => p.title).join(', ')}) nhưng đều hết hàng.`
                );
              }
            } else if (attempt === 1) {
              console.log(
                `[AutoCheckout] Chưa thấy SP khớp "${cfg.keywords}" trong ${products.length} SP mới nhất:`,
                products.map((p) => p.title)
              );
            }
          } else if (attempt === 1) {
            console.warn(`[AutoCheckout] API products.json trả về lỗi ${res.status}`);
          }
        }
      } catch (err) {
        console.warn('[AutoCheckout] Lỗi mạng, đang thử lại...', err.message);
      }

      setTimeout(monitorLoop, delay);
    }

    monitorLoop();
    return;
  }

  // =========================================================================
  // PHẦN 2: ĐANG Ở TRANG /checkouts -> TỰ ĐỘNG ĐIỀN FORM & CHỐT ĐƠN
  // =========================================================================
  function setNativeValue(el, value) {
    if (!el || !value) return;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function normalizeLoc(str, stripAccents = false) {
    if (!str) return '';
    let s = str
      .normalize('NFC')
      .toLowerCase()
      .trim()
      .replace(/^(thành phố|tp\.?|tỉnh|quận|huyện|thị xã|tx\.?|phường|xã|thị trấn|tt\.?)\s+/i, '')
      .replace(/\s+/g, ' ');
    if (/^0+\d+$/.test(s)) s = String(parseInt(s, 10));
    if (stripAccents) {
      s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
    }
    return s;
  }

  function findMatchingOption(selectEl, targetName, fallbackId) {
    const validOptions = Array.from(selectEl.options).filter(
      (o) => o.value && o.value !== 'null' && o.value !== '0'
    );
    if (validOptions.length === 0) return null;

    if (targetName) {
      const exactTarget = targetName.normalize('NFC').toLowerCase().trim();
      const byExact = validOptions.find(
        (o) => o.textContent.normalize('NFC').toLowerCase().trim() === exactTarget
      );
      if (byExact) return byExact;

      const normTarget = normalizeLoc(targetName, false);
      const byNorm = validOptions.find((o) => normalizeLoc(o.textContent, false) === normTarget);
      if (byNorm) return byNorm;

      const asciiTarget = normalizeLoc(targetName, true);
      const byAscii = validOptions.find((o) => normalizeLoc(o.textContent, true) === asciiTarget);
      if (byAscii) return byAscii;
    }

    if (fallbackId) {
      return validOptions.find((o) => o.value === String(fallbackId)) || null;
    }

    return null;
  }

  function waitForOptionAndSelect(selector, targetName, fallbackId, timeoutMs = 8000) {
    return new Promise((resolve) => {
      if (!targetName && !fallbackId) return resolve(false);

      let done = false;
      let observer = null;
      let timer = null;
      let interval = null;

      const finish = (ok) => {
        if (done) return;
        done = true;
        if (observer) observer.disconnect();
        if (timer) clearTimeout(timer);
        if (interval) clearInterval(interval);
        resolve(ok);
      };

      const trySelect = () => {
        const selectEl = document.querySelector(selector);
        if (!selectEl) return false;
        const opt = findMatchingOption(selectEl, targetName, fallbackId);
        if (opt) {
          // Nếu đã chọn sẵn đúng giá trị thì KHÔNG dispatch change (tránh Haravan AJAX reset ô con)
          if (selectEl.value !== opt.value) {
            setNativeValue(selectEl, opt.value);
            console.log(`[AutoCheckout] Đã chọn ${selector} = ${opt.textContent.trim()} (${opt.value})`);
          } else {
            console.log(`[AutoCheckout] ${selector} đã chọn sẵn ${opt.textContent.trim()} (${opt.value})`);
          }
          return true;
        }
        return false;
      };

      if (trySelect()) return finish(true);

      observer = new MutationObserver(() => {
        if (trySelect()) finish(true);
      });
      observer.observe(document.body, { childList: true, subtree: true });

      interval = setInterval(() => {
        if (trySelect()) finish(true);
      }, 100);

      timer = setTimeout(() => {
        console.warn(`[AutoCheckout] Quá thời gian chờ option cho ${selector}:`, targetName || fallbackId);
        finish(false);
      }, timeoutMs);
    });
  }

  // --- BƯỚC 2A: TRANG THÔNG TIN GIAO HÀNG ---
  const PROV_SEL = '#customer_shipping_province, select[name="customer_shipping_province"]';
  const DIST_SEL = '#customer_shipping_district, select[name="customer_shipping_district"]';
  const WARD_SEL = '#customer_shipping_ward, select[name="customer_shipping_ward"]';

  const nameInput = document.querySelector('#billing_address_full_name, input[name="billing_address[full_name]"]');
  const provinceEl = document.querySelector(PROV_SEL);
  const paymentRadios = document.querySelectorAll('input[name="payment_method_id"]');

  console.log('[AutoCheckout] Kiểm tra trang checkout:', {
    path,
    hasName: Boolean(nameInput),
    hasProvince: Boolean(provinceEl),
    paymentCount: paymentRadios.length
  });

  if (nameInput || provinceEl) {
    const emailInput = document.querySelector('#checkout_user_email, input[name="checkout_user[email]"]');
    const phoneInput = document.querySelector('#billing_address_phone, input[name="billing_address[phone]"]');
    const addressInput = document.querySelector('#billing_address_address1, input[name="billing_address[address1]"]');
    const districtEl = document.querySelector(DIST_SEL);
    const wardEl = document.querySelector(WARD_SEL);

    const isValidSelect = (el) => Boolean(el && el.value && el.value !== 'null' && el.value !== '0');

    // Kiểm tra xem địa chỉ đã được trình duyệt/tài khoản điền sẵn chưa
    const isAlreadyFilled =
      (!nameInput || nameInput.value.trim() !== '') &&
      (!emailInput || emailInput.value.trim() !== '') &&
      (!phoneInput || phoneInput.value.trim() !== '') &&
      (!addressInput || addressInput.value.trim() !== '') &&
      isValidSelect(provinceEl) &&
      isValidSelect(districtEl) &&
      isValidSelect(wardEl);

    if (!isAlreadyFilled) {
      // Chỉ điền các ô đang bị trống (giữ nguyên thông tin tài khoản đã điền sẵn)
      if (nameInput && !nameInput.value.trim()) setNativeValue(nameInput, cfg.fullName);
      if (emailInput && !emailInput.value.trim()) setNativeValue(emailInput, cfg.email);
      if (phoneInput && !phoneInput.value.trim()) setNativeValue(phoneInput, cfg.phone);
      if (addressInput && !addressInput.value.trim()) setNativeValue(addressInput, cfg.address);

      // Chọn chuỗi Dropdown Tỉnh -> Quận -> Phường (mặc định: Hà Nội [1] -> Quận Hà Đông [687] -> Phường Mộ Lao [9541])
      await waitForOptionAndSelect(PROV_SEL, cfg.provinceName, cfg.provinceId || '1');
      await waitForOptionAndSelect(DIST_SEL, cfg.districtName, cfg.districtId || '687');
      await waitForOptionAndSelect(WARD_SEL, cfg.wardName, cfg.wardId || '9541');
    } else {
      console.log('[AutoCheckout] Đã có sẵn địa chỉ -> bỏ qua bước điền form!');
    }

    // Bấm chuyển sang bước thanh toán
    const clickNext = () => {
      const nextBtn = document.querySelector('form#form_next_step button[type="submit"], button.step-footer-continue-btn');
      console.log('[AutoCheckout] Nút tiếp tục:', nextBtn);
      if (nextBtn) nextBtn.click();
    };
    if (isAlreadyFilled) clickNext();
    else setTimeout(clickNext, 250);
    return;
  }

  // --- BƯỚC 2B: TRANG PHƯƠNG THỨC THANH TOÁN ---
  if (paymentRadios.length > 0) {
    const codLimit = parseInt(cfg.codLimit, 10) || 500000;

    // Đọc tổng tiền đơn hàng
    const totalEl = document.querySelector('.payment-due-price');
    const totalAmount = totalEl ? parseInt(totalEl.textContent.replace(/[^\d]/g, ''), 10) : 0;

    // Tìm radio COD hoặc Chuyển khoản dựa trên nhãn text đi kèm
    const wantBank = totalAmount >= codLimit;
    for (const radio of paymentRadios) {
      const labelText = (radio.closest('.radio-wrapper')?.textContent || '').toLowerCase();
      if (wantBank && labelText.includes('chuyển khoản')) {
        radio.click();
        break;
      } else if (!wantBank && labelText.includes('cod')) {
        radio.click();
        break;
      }
    }

    // Bấm "Hoàn tất đơn hàng" nếu bật autoSubmit
    if (cfg.autoSubmit) {
      const submitBtn = document.querySelector('button.step-footer-continue-btn[type="submit"]');
      if (submitBtn && !submitBtn.disabled) {
        console.log('[AutoCheckout] Đang gửi đơn hàng...');
        setTimeout(() => submitBtn.click(), 200);
      }
    } else {
      console.log('[AutoCheckout] Đã chọn xong thanh toán (đang tắt Auto Submit để test).');
    }
  }
})();
