const FIELDS = [
  'variantId', 'keywords', 'targetOption', 'quantity',
  'fullName', 'email', 'phone', 'address',
  'checkDate', 'checkTime',
  'codLimit', 'pollDelay', 'enabled', 'blockAssets', 'autoSubmit'
];

const API_BASE = 'https://provinces.open-api.vn/api/v1';

const headerBar = document.getElementById('headerBar');
const toggleLabel = document.getElementById('toggleLabel');
const enabledEl = document.getElementById('enabled');
const blockAssetsEl = document.getElementById('blockAssets');
const statusEl = document.getElementById('status');

const provinceSelect = document.getElementById('provinceSelect');
const districtSelect = document.getElementById('districtSelect');
const wardSelect = document.getElementById('wardSelect');

function updateToggleUI(isEnabled) {
  headerBar.classList.toggle('active', isEnabled);
  toggleLabel.textContent = isEnabled ? 'BẬT' : 'TẮT';
  chrome.action.setBadgeText({ text: isEnabled ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
}

function syncRuleset(isEnabled, blockAssets) {
  const shouldBlock = Boolean(isEnabled && blockAssets);
  chrome.declarativeNetRequest.updateEnabledRulesets({
    enableRulesetIds: shouldBlock ? ['block_heavy_assets'] : [],
    disableRulesetIds: shouldBlock ? [] : ['block_heavy_assets']
  });
}

function showStatus(msg) {
  statusEl.textContent = msg;
  setTimeout(() => (statusEl.textContent = ''), 1500);
}

function populateSelect(selectEl, items, placeholder, selectedCode = '') {
  selectEl.innerHTML = '';
  const def = document.createElement('option');
  def.value = '';
  def.textContent = placeholder;
  selectEl.appendChild(def);

  items.forEach((item) => {
    const opt = document.createElement('option');
    opt.value = String(item.code);
    opt.textContent = item.name;
    if (String(item.code) === String(selectedCode)) opt.selected = true;
    selectEl.appendChild(opt);
  });
  selectEl.disabled = items.length === 0;
}

async function fetchProvinces() {
  const cached = await chrome.storage.local.get(['_provincesCache']);
  if (Array.isArray(cached._provincesCache) && cached._provincesCache.length > 0) {
    return cached._provincesCache;
  }
  const res = await fetch(`${API_BASE}/p/`);
  if (!res.ok) throw new Error('Không tải được danh sách Tỉnh/Thành');
  const list = await res.json();
  const minimal = list.map((p) => ({ code: p.code, name: p.name }));
  chrome.storage.local.set({ _provincesCache: minimal });
  return minimal;
}

async function loadDistricts(provinceCode, selectedDistrictCode = '') {
  if (!provinceCode) {
    populateSelect(districtSelect, [], '-- Chọn Quận/Huyện --');
    populateSelect(wardSelect, [], '-- Chọn Phường/Xã --');
    return;
  }
  districtSelect.disabled = true;
  districtSelect.innerHTML = '<option value="">Đang tải...</option>';
  populateSelect(wardSelect, [], '-- Chọn Phường/Xã --');

  try {
    const res = await fetch(`${API_BASE}/p/${provinceCode}?depth=2`);
    const data = await res.json();
    populateSelect(districtSelect, data.districts || [], '-- Chọn Quận/Huyện --', selectedDistrictCode);
  } catch {
    populateSelect(districtSelect, [], '-- Lỗi tải Quận/Huyện --');
  }
}

async function loadWards(districtCode, selectedWardCode = '') {
  if (!districtCode) {
    populateSelect(wardSelect, [], '-- Chọn Phường/Xã --');
    return;
  }
  wardSelect.disabled = true;
  wardSelect.innerHTML = '<option value="">Đang tải...</option>';

  try {
    const res = await fetch(`${API_BASE}/d/${districtCode}?depth=2`);
    const data = await res.json();
    populateSelect(wardSelect, data.wards || [], '-- Chọn Phường/Xã --', selectedWardCode);
  } catch {
    populateSelect(wardSelect, [], '-- Lỗi tải Phường/Xã --');
  }
}

provinceSelect.addEventListener('change', () => {
  loadDistricts(provinceSelect.value);
});

districtSelect.addEventListener('change', () => {
  loadWards(districtSelect.value);
});

// Nạp cấu hình đã lưu khi mở popup
chrome.storage.local.get(
  [...FIELDS, 'provinceCode', 'provinceName', 'districtCode', 'districtName', 'wardCode', 'wardName'],
  async (data) => {
    FIELDS.forEach((id) => {
      const el = document.getElementById(id);
      if (!el || data[id] === undefined) return;
      if (el.type === 'checkbox') el.checked = Boolean(data[id]);
      else el.value = data[id];
    });

    if (data.blockAssets === undefined) blockAssetsEl.checked = true;

    updateToggleUI(enabledEl.checked);
    syncRuleset(enabledEl.checked, blockAssetsEl.checked);

    try {
      const provinces = await fetchProvinces();
      const defaultProvince = provinces.find((p) => p.name.toLowerCase().includes('hà nội'));
      const targetProvCode = data.provinceCode || (defaultProvince ? String(defaultProvince.code) : '');
      populateSelect(provinceSelect, provinces, '-- Chọn Tỉnh/Thành --', targetProvCode);

      if (targetProvCode) {
        const resDist = await fetch(`${API_BASE}/p/${targetProvCode}?depth=2`);
        const distData = await resDist.json();
        const districts = distData.districts || [];
        const defaultDist = !data.provinceCode
          ? districts.find((d) => d.name.toLowerCase().includes('hà đông'))
          : null;
        const targetDistCode = data.districtCode || (defaultDist ? String(defaultDist.code) : '');
        populateSelect(districtSelect, districts, '-- Chọn Quận/Huyện --', targetDistCode);

        if (targetDistCode) {
          const resWard = await fetch(`${API_BASE}/d/${targetDistCode}?depth=2`);
          const wardData = await resWard.json();
          const wards = wardData.wards || [];
          const defaultWard = !data.districtCode
            ? wards.find((w) => w.name.toLowerCase().includes('mộ lao'))
            : null;
          const targetWardCode = data.wardCode || (defaultWard ? String(defaultWard.code) : '');
          populateSelect(wardSelect, wards, '-- Chọn Phường/Xã --', targetWardCode);
        }
      }
    } catch {
      populateSelect(provinceSelect, [], '-- Lỗi tải Tỉnh/Thành --');
    }
  }
);

// Bật/Tắt nhanh ngay lập tức trên thanh tiêu đề
enabledEl.addEventListener('change', () => {
  const isEnabled = enabledEl.checked;
  updateToggleUI(isEnabled);
  syncRuleset(isEnabled, blockAssetsEl.checked);
  chrome.storage.local.set({ enabled: isEnabled }, () => {
    showStatus(isEnabled ? 'Đã BẬT tool!' : 'Đã TẮT tool (web tải ảnh bình thường)!');
  });
});

// Cập nhật ngay khi đổi tùy chọn chặn ảnh
blockAssetsEl.addEventListener('change', () => {
  syncRuleset(enabledEl.checked, blockAssetsEl.checked);
  chrome.storage.local.set({ blockAssets: blockAssetsEl.checked });
});

function getSelectedText(selectEl) {
  if (!selectEl || !selectEl.value) return '';
  return selectEl.options[selectEl.selectedIndex]?.textContent?.trim() || '';
}

// Lưu toàn bộ cấu hình
document.getElementById('saveBtn').addEventListener('click', () => {
  const config = {};
  FIELDS.forEach((id) => {
    const el = document.getElementById(id);
    config[id] = el.type === 'checkbox' ? el.checked : el.value.trim();
  });

  config.provinceCode = provinceSelect.value;
  config.provinceName = getSelectedText(provinceSelect);
  config.districtCode = districtSelect.value;
  config.districtName = getSelectedText(districtSelect);
  config.wardCode = wardSelect.value;
  config.wardName = getSelectedText(wardSelect);

  chrome.storage.local.set(config, () => {
    updateToggleUI(config.enabled);
    syncRuleset(config.enabled, config.blockAssets);
    showStatus('Đã lưu cấu hình!');
  });
});
