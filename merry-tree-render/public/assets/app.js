"use strict";

(() => {
  const app = document.getElementById("app");
  const modalRoot = document.getElementById("modal-root");
  const toastRoot = document.getElementById("toast-root");

  const OWNER_STORE = "merrytree.owners.v1";
  const TREE_STORE = "merrytree.trees.v1";
  const NAME_STORE = "merrytree.senderName.v1";
  const MAX_ORNAMENTS = 27;

  const THEMES = {
    berry: { label: "浆果红" },
    pine: { label: "松枝绿" },
    gold: { label: "暖金色" },
    frost: { label: "霜蓝色" },
  };

  const state = {
    code: null,
    tree: null,
    cards: [],
    stats: null,
    isOwner: false,
    filter: "all",
    loading: false,
  };

  let activeModal = null;
  let lastFocused = null;

  /* ------------------------------------------------------------------ */
  /* Utilities                                                           */
  /* ------------------------------------------------------------------ */

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[ch]);

  const pad = (n) => String(n).padStart(2, "0");

  function fmtDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const year = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}年`;
    return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function fmtShortDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getMonth() + 1}.${pad(date.getDate())}`;
  }

  function normalizeCode(value) {
    return String(value || "")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 8);
  }

  function isNew(isoValue) {
    const time = new Date(isoValue).getTime();
    return Number.isFinite(time) && Date.now() - time < 12 * 60 * 1000;
  }

  function senderLabel(card) {
    return card.anonymous ? "匿名" : card.senderName || "匿名";
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* Storage can be unavailable in private modes. */
    }
  }

  function getOwnerMap() {
    const value = readJSON(OWNER_STORE, {});
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function getOwnerKey(code) {
    return getOwnerMap()[code] || "";
  }

  function saveOwnerKey(code, key) {
    if (!code || !key) return;
    const map = getOwnerMap();
    map[code] = key;
    writeJSON(OWNER_STORE, map);
  }

  function getMyTrees() {
    const value = readJSON(TREE_STORE, []);
    return Array.isArray(value) ? value.filter((t) => t && t.code) : [];
  }

  function rememberTree(tree) {
    const trees = getMyTrees().filter((t) => t.code !== tree.code);
    trees.unshift({
      code: tree.code,
      name: tree.name,
      ownerName: tree.ownerName,
      createdAt: tree.createdAt || new Date().toISOString(),
    });
    writeJSON(TREE_STORE, trees.slice(0, 12));
  }

  function publicUrl(code) {
    return `${location.origin}/t/${encodeURIComponent(code)}`;
  }

  function manageUrl(code, key) {
    return `${publicUrl(code)}#owner=${encodeURIComponent(key)}`;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* fall through */
    }
    try {
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.position = "fixed";
      field.style.top = "-1000px";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      const ok = document.execCommand("copy");
      field.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function copyWithToast(text, message = "链接已复制") {
    const ok = await copyText(text);
    toast(ok ? message : "复制失败，请手动选择文本复制", ok ? "success" : "error");
    return ok;
  }

  function toast(message, type = "") {
    if (!toastRoot) return;
    while (toastRoot.children.length >= 3) toastRoot.firstElementChild.remove();
    const node = document.createElement("div");
    node.className = `toast ${type ? `toast--${type}` : ""}`;
    node.innerHTML = `<span class="toast__icon">${type === "error" ? ICON.alert : ICON.spark}</span><span>${esc(message)}</span>`;
    toastRoot.appendChild(node);
    requestAnimationFrame(() => node.classList.add("is-visible"));
    setTimeout(() => {
      node.classList.remove("is-visible");
      setTimeout(() => node.remove(), 300);
    }, 3200);
  }

  function setBusy(button, busy, label = "请稍候…") {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.classList.add("is-busy");
      button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${esc(label)}</span>`;
    } else {
      button.disabled = false;
      button.classList.remove("is-busy");
      if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
    }
  }

  function fieldError(node, message) {
    if (!node) return;
    node.textContent = message || "";
    node.hidden = !message;
  }

  /* ------------------------------------------------------------------ */
  /* Icons                                                               */
  /* ------------------------------------------------------------------ */

  const rawIcons = {
    arrow: '<path d="M4.5 12h15M13 5.5l6.5 6.5L13 18.5"/>',
    arrowUp: '<path d="M7 17 17 7M8 7h9v9"/>',
    star: '<path d="m12 3 2.6 5.6 6.1.8-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.4l6.1-.8L12 3Z"/>',
    spark: '<path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5M5.3 5.3l3.5 3.5M15.2 15.2l3.5 3.5M18.7 5.3l-3.5 3.5M8.8 15.2l-3.5 3.5"/>',
    snow: '<path d="M12 2v20M3.3 7l17.4 10M20.7 7 3.3 17M8.5 4.2 12 6.5l3.5-2.3M8.5 19.8 12 17.5l3.5 2.3M3.9 10.3l3.9.3.6-3.8M20.1 13.7l-3.9-.3-.6 3.8M20.1 10.3l-3.9.3-.6-3.8M3.9 13.7l3.9-.3.6 3.8"/>',
    heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1L12 21l7.7-7.6 1.1-1a5.5 5.5 0 0 0 0-7.8Z"/>',
    pine: '<path d="M12 2.8 17 10h-3l4.8 6.8H14V21h-4v-4.2H5.2L10 10H7l5-7.2Z"/>',
    lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.5"/><path d="M8 10V7.2a4 4 0 0 1 8 0V10M12 14v3"/>',
    eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.7"/>',
    pen: '<path d="m14.5 5.5 4 4M4 20l1.2-5.6L16.8 2.8a2.1 2.1 0 0 1 3 3L8.2 17.4 4 20Z"/>',
    link: '<path d="M9.5 14.5 14.5 9.5M7.2 17.7l-1.4 1.4a3.8 3.8 0 0 1-5.4-5.4l3.4-3.4a3.8 3.8 0 0 1 5.4 0M16.8 6.3l1.4-1.4a3.8 3.8 0 0 1 5.4 5.4l-3.4 3.4a3.8 3.8 0 0 1-5.4 0"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="12" rx="2.2"/><path d="M15.5 8.5V6a2.2 2.2 0 0 0-2.2-2.2H6A2.2 2.2 0 0 0 3.8 6v8.7A2.2 2.2 0 0 0 6 16.9h2.5"/>',
    code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
    key: '<circle cx="8" cy="15.5" r="4.5"/><path d="m11.5 12.5 8-8M16 8l2.5 2.5M18.5 5.5 21 8"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 6.5"/>',
    alert: '<path d="M12 3 2.8 20h18.4L12 3Z"/><path d="M12 9v5M12 17.2v.1"/>',
    envelope: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
    home: '<path d="m3 11 9-7.5L21 11v9H3v-9Z"/><path d="M9 20v-6h6v6"/>',
  };

  function icon(name, size = 18) {
    const path = rawIcons[name] || rawIcons.spark;
    return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  }

  function themeGlyph(theme, size = 14) {
    const map = { berry: "heart", pine: "pine", gold: "star", frost: "snow" };
    return icon(map[theme] || "star", size);
  }

  function brand() {
    return `<a class="brand" href="/" aria-label="圣诞树邮局首页">
      <span class="brand__mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <path d="M16 3.5 20 11h-2.4l3.3 4.8h-2.7V21h-4.4v-5.2H11l3.3-4.8H12L16 3.5Z" fill="currentColor"/>
          <path d="M8 23.5c2.4-1.5 5-1.5 8 0s5.6 1.5 8 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".55"/>
          <path d="M16 2v2M25 7l-1.5 1.5M7 7l1.5 1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
        </svg>
      </span>
      <span class="brand__text"><strong>圣诞树邮局</strong><small>MERRY TREE</small></span>
    </a>`;
  }

  /* ------------------------------------------------------------------ */
  /* API                                                                 */
  /* ------------------------------------------------------------------ */

  async function api(path, options = {}) {
    const headers = {};
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.ownerKey) headers["X-Owner-Key"] = options.ownerKey;
    let response;
    try {
      response = await fetch(path, {
        method: options.method || "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        cache: "no-store",
      });
    } catch {
      const err = new Error("网络好像断开了，检查一下连接再试试");
      err.code = "network";
      throw err;
    }
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const err = new Error(payload?.error?.message || "出了点小状况，请稍后再试");
      err.code = payload?.error?.code || "http_error";
      err.status = response.status;
      throw err;
    }
    return payload;
  }

  async function fetchTree(code) {
    return api(`/api/trees/${encodeURIComponent(code)}`, {
      ownerKey: getOwnerKey(code),
    });
  }

  /* ------------------------------------------------------------------ */
  /* Modal                                                               */
  /* ------------------------------------------------------------------ */

  function openModal(content, options = {}) {
    closeModal(true);
    lastFocused = document.activeElement;
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal ${options.wide ? "modal--wide" : ""} ${options.className || ""}" role="dialog" aria-modal="true" aria-label="${esc(options.label || "对话框")}">
        <button class="modal__close" type="button" aria-label="关闭">${icon("close", 20)}</button>
        <div class="modal__scroll">${content}</div>
      </div>`;
    modalRoot.appendChild(overlay);
    document.body.classList.add("modal-open");
    activeModal = overlay;

    const closeBtn = overlay.querySelector(".modal__close");
    closeBtn.addEventListener("click", () => closeModal());
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay && options.dismissible !== false) closeModal();
    });

    requestAnimationFrame(() => {
      overlay.classList.add("is-open");
      const first = overlay.querySelector(
        "textarea, input:not([type=hidden]), button:not(.modal__close), a[href]"
      );
      if (first) first.focus({ preventScroll: true });
    });
    return overlay;
  }

  function closeModal(immediate = false) {
    if (!activeModal) return;
    const overlay = activeModal;
    activeModal = null;
    overlay.classList.remove("is-open");
    document.body.classList.remove("modal-open");
    const remove = () => overlay.remove();
    if (immediate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      remove();
    } else {
      setTimeout(remove, 220);
    }
    if (lastFocused && document.contains(lastFocused)) {
      setTimeout(() => {
        if (activeModal) return;
        lastFocused.focus({ preventScroll: true });
      }, 30);
    }
  }

  document.addEventListener("keydown", (event) => {
    if (!activeModal) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = Array.from(
      activeModal.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((node) => node.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  /* ------------------------------------------------------------------ */
  /* Tree illustration                                                   */
  /* ------------------------------------------------------------------ */

  function treeSVG(uid = "tree") {
    const u = `mt-${uid}`;
    return `
<svg class="tree-svg" viewBox="0 0 520 680" role="img" aria-label="一棵挂满灯饰的圣诞树" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="${u}-aura" cx="50%" cy="48%" r="50%">
      <stop offset="0%" stop-color="#f7d58d" stop-opacity=".20"/>
      <stop offset="45%" stop-color="#6fb28a" stop-opacity=".10"/>
      <stop offset="100%" stop-color="#06130f" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${u}-foliage" x1="0" y1="0" x2="1" y2=".35">
      <stop offset="0%" stop-color="#2f8d64"/>
      <stop offset="42%" stop-color="#1c6649"/>
      <stop offset="100%" stop-color="#0c3b2b"/>
    </linearGradient>
    <linearGradient id="${u}-trunk" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#754a31"/>
      <stop offset="52%" stop-color="#98643f"/>
      <stop offset="100%" stop-color="#5c3928"/>
    </linearGradient>
    <linearGradient id="${u}-snow" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#eaf6ee" stop-opacity=".82"/>
      <stop offset="100%" stop-color="#a7c6ba" stop-opacity=".28"/>
    </linearGradient>
    <linearGradient id="${u}-ribbon" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffe8aa"/>
      <stop offset="100%" stop-color="#d9a847"/>
    </linearGradient>
    <filter id="${u}-glow" x="-100%" y="-100%" width="300%" height="300%">
      <feGaussianBlur stdDeviation="8" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="${u}-soft" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="10"/>
    </filter>
  </defs>

  <ellipse cx="260" cy="627" rx="212" ry="38" fill="#020d09" opacity=".5" filter="url(#${u}-soft)"/>
  <circle cx="260" cy="335" r="258" fill="url(#${u}-aura)"/>

  <g class="tree-trunk">
    <path d="M242 548h36l-4 86c-4 10-24 10-28 0l-4-86Z" fill="url(#${u}-trunk)"/>
    <path d="M250 564h6l-1 66h-5l-1-66Z" fill="#c08a5b" opacity=".28"/>
  </g>

  <g class="tree-foliage">
    <g class="tree-tier">
      <path d="M260 56C277 99 296 136 326 174c-26 7-46 11-66 15-20-4-40-8-66-15 30-38 49-75 66-118Z" fill="url(#${u}-foliage)"/>
      <path d="M260 56c-17 43-36 80-66 118" fill="none" stroke="#9ad3b0" stroke-width="2" stroke-linecap="round" opacity=".32"/>
      <path d="M194 174c26 7 46 11 66 15 20-4 40-8 66-15" fill="none" stroke="#e4f3e6" stroke-width="3" stroke-linecap="round" opacity=".32"/>
      <circle cx="194" cy="175" r="4.5" fill="#eff9ef" opacity=".55"/>
      <circle cx="326" cy="175" r="4.5" fill="#eff9ef" opacity=".55"/>
    </g>
    <g class="tree-tier">
      <path d="M260 132c23 56 53 107 93 153-41 9-68 14-93 18-25-4-52-9-93-18 40-46 70-97 93-153Z" fill="url(#${u}-foliage)"/>
      <path d="M260 132c-23 56-53 107-93 153" fill="none" stroke="#9ad3b0" stroke-width="2" stroke-linecap="round" opacity=".26"/>
      <path d="M167 285c41 9 68 14 93 18 25-4 52-9 93-18" fill="none" stroke="#e4f3e6" stroke-width="3" stroke-linecap="round" opacity=".26"/>
      <circle cx="167" cy="286" r="5" fill="#eff9ef" opacity=".5"/>
      <circle cx="353" cy="286" r="5" fill="#eff9ef" opacity=".5"/>
    </g>
    <g class="tree-tier">
      <path d="M260 226c29 69 69 132 123 192-52 12-88 18-123 23-35-5-71-11-123-23 54-60 94-123 123-192Z" fill="url(#${u}-foliage)"/>
      <path d="M260 226c-29 69-69 132-123 192" fill="none" stroke="#9ad3b0" stroke-width="2" stroke-linecap="round" opacity=".22"/>
      <path d="M137 418c52 12 88 18 123 23 35-5 71-11 123-23" fill="none" stroke="#e4f3e6" stroke-width="3" stroke-linecap="round" opacity=".22"/>
      <circle cx="137" cy="419" r="5.5" fill="#eff9ef" opacity=".45"/>
      <circle cx="383" cy="419" r="5.5" fill="#eff9ef" opacity=".45"/>
    </g>
    <g class="tree-tier">
      <path d="M260 332c35 84 92 168 179 233-77 16-130 24-179 29-49-5-102-13-179-29 87-65 144-149 179-233Z" fill="url(#${u}-foliage)"/>
      <path d="M260 332c-35 84-92 168-179 233" fill="none" stroke="#9ad3b0" stroke-width="2" stroke-linecap="round" opacity=".18"/>
      <path d="M81 565c77 16 130 24 179 29 49-5 102-13 179-29" fill="none" stroke="#e4f3e6" stroke-width="3.5" stroke-linecap="round" opacity=".18"/>
      <circle cx="81" cy="566" r="6" fill="#eff9ef" opacity=".4"/>
      <circle cx="439" cy="566" r="6" fill="#eff9ef" opacity=".4"/>
    </g>
    <g class="tree-shade" fill="none" stroke="#08271c" stroke-width="2" stroke-linecap="round" opacity=".2">
      <path d="M260 162c-16 22-31 44-48 64M260 205c24 31 43 57 60 82M260 274c-24 33-49 69-72 104M260 330c31 43 63 84 96 122M260 410c-29 53-63 99-98 139M260 470c38 43 74 80 111 109"/>
    </g>
  </g>

  <g class="tree-star">
    <circle cx="260" cy="46" r="47" fill="#ffe7a8" opacity=".18" filter="url(#${u}-soft)"/>
    <path d="M260 13l8.5 24.5L293 46l-24.5 8.5L260 79l-8.5-24.5L227 46l24.5-8.5L260 13Z" fill="#ffe7a4" filter="url(#${u}-glow)"/>
    <circle cx="260" cy="46" r="6.5" fill="#fffbea"/>
    <path d="M260 0v10M260 82v10M214 46h10M296 46h10M228 14l7 7M285 71l7 7M292 14l-7 7M235 71l-7 7" stroke="#ffe7a4" stroke-width="2" stroke-linecap="round" opacity=".7"/>
  </g>

  <g class="tree-snow">
    <path d="M6 646c45-26 92-30 142-16 56 15 104 14 157-2 60-18 124-7 209 19v33H6v-34Z" fill="url(#${u}-snow)"/>
    <path d="M33 651c42-17 79-18 118-7M342 646c52-8 94-2 143 12" fill="none" stroke="#fffdf3" stroke-width="2" stroke-linecap="round" opacity=".45"/>
  </g>

  <g class="tree-gifts">
    <g transform="translate(86 606)">
      <rect width="58" height="48" rx="8" fill="#a63e3e"/>
      <rect x="24" width="10" height="48" fill="url(#${u}-ribbon)" opacity=".9"/>
      <rect y="20" width="58" height="8" fill="url(#${u}-ribbon)" opacity=".9"/>
      <path d="M29 1c-11-9-20-3-14 5 4 5 11 4 14-1 3 5 10 6 14 1 6-8-3-14-14-5Z" fill="none" stroke="#f5d58e" stroke-width="3"/>
      <path d="M9 47h42" stroke="#fff" opacity=".28" stroke-linecap="round"/>
    </g>
    <g transform="translate(374 620)">
      <rect width="46" height="38" rx="7" fill="#e7d8b6"/>
      <rect x="19" width="8" height="38" fill="#2d7558" opacity=".9"/>
      <rect y="15" width="46" height="7" fill="#2d7558" opacity=".9"/>
      <path d="M23 1c-8-7-15-2-11 4 3 4 8 3 11-1 3 4 8 5 11 1 4-6-3-11-11-4Z" fill="none" stroke="#2d7558" stroke-width="2.5"/>
    </g>
    <g transform="translate(342 638)">
      <rect width="30" height="26" rx="5" fill="#2f5b7a"/>
      <rect x="12" width="6" height="26" fill="#c9a55b" opacity=".9"/>
      <rect y="10" width="30" height="5" fill="#c9a55b" opacity=".9"/>
    </g>
  </g>
</svg>`;
  }

  function rainbowOrnamentPositions() {
    return [
      { x: 51, y: 31, t: "gold" },
      { x: 40, y: 43, t: "berry" },
      { x: 63, y: 50, t: "pine" },
      { x: 32, y: 60, t: "frost" },
      { x: 54, y: 65, t: "gold" },
      { x: 70, y: 70, t: "berry" },
      { x: 40, y: 78, t: "pine" },
      { x: 60, y: 82, t: "frost" },
    ];
  }

  function decorativeOrnaments() {
    return rainbowOrnamentPositions()
      .map(
        (o, i) => `<span class="ornament ornament--deco theme-${o.t}" style="left:${o.x}%;top:${o.y}%;--float-delay:${i * 0.4}s" aria-hidden="true">
          <span class="ornament__thread" style="height:${10 + (i % 4) * 4}px"></span>
          <span class="ornament__cap"></span>
          <span class="ornament__ball"><span class="ornament__shine"></span>${themeGlyph(o.t, 13)}</span>
        </span>`
      )
      .join("");
  }

  function fairyLightsMarkup() {
    const rows = [
      { y: 24, half: 8, n: 3 },
      { y: 33, half: 12, n: 4 },
      { y: 42, half: 16.5, n: 5 },
      { y: 51, half: 20.5, n: 6 },
      { y: 60, half: 24.5, n: 7 },
      { y: 69, half: 28.5, n: 8 },
      { y: 78, half: 32, n: 9 },
    ];
    const points = [];
    rows.forEach((row, rowIndex) => {
      const spacing = row.n > 1 ? (row.half * 2) / (row.n - 1) : 0;
      for (let i = 0; i < row.n; i += 1) {
        const x = 50 + (i - (row.n - 1) / 2) * spacing;
        points.push({
          x: x + ((rowIndex + i) % 3 - 1) * 0.55,
          y: row.y + ((i + rowIndex) % 2 ? 0.65 : -0.2),
          cool: (rowIndex + i) % 6 === 0,
          delay: ((rowIndex * 9 + i * 13) % 40) / 10,
        });
      }
    });
    return points
      .map(
        (p) =>
          `<span class="fairy ${p.cool ? "fairy--cool" : ""}" style="left:${p.x.toFixed(
            2
          )}%;top:${p.y.toFixed(2)}%;--twinkle-delay:${p.delay}s"></span>`
      )
      .join("");
  }

  function distributeAcrossRows(count, rows) {
    const result = rows.map(() => (count >= rows.length ? 1 : 0));
    let assigned = result.reduce((sum, n) => sum + n, 0);
    let remaining = count - assigned;
    while (remaining > 0) {
      let best = -1;
      let bestScore = -Infinity;
      rows.forEach((row, index) => {
        if (result[index] >= row.cap) return;
        const score = (row.cap - result[index]) / row.cap;
        if (score > bestScore) {
          bestScore = score;
          best = index;
        }
      });
      if (best < 0) break;
      result[best] += 1;
      remaining -= 1;
    }
    return result;
  }

  function rowDefinitionsFor(count) {
    if (count <= 1) return [{ y: 52, cap: 1, half: 21 }];
    if (count === 2)
      return [
        { y: 41, cap: 1, half: 18 },
        { y: 64, cap: 1, half: 26 },
      ];
    if (count === 3)
      return [
        { y: 35, cap: 1, half: 15 },
        { y: 54, cap: 1, half: 21.5 },
        { y: 72, cap: 1, half: 28 },
      ];
    if (count <= 8)
      return [
        { y: 38, cap: 3, half: 16 },
        { y: 53, cap: 4, half: 21 },
        { y: 67, cap: 5, half: 26.5 },
        { y: 81, cap: 6, half: 32 },
      ];
    if (count <= 16)
      return [
        { y: 31, cap: 3, half: 14 },
        { y: 43, cap: 4, half: 18 },
        { y: 55, cap: 5, half: 22.5 },
        { y: 67, cap: 6, half: 27 },
        { y: 81, cap: 7, half: 32.5 },
      ];
    return [
      { y: 27, cap: 2, half: 11.5 },
      { y: 37, cap: 3, half: 15.5 },
      { y: 47, cap: 4, half: 19 },
      { y: 57, cap: 5, half: 23.5 },
      { y: 68, cap: 6, half: 27.5 },
      { y: 80, cap: 7, half: 32 },
    ];
  }

  function layoutOrnaments(cards) {
    const shown = cards.slice(0, MAX_ORNAMENTS);
    if (!shown.length) return [];
    const rows = rowDefinitionsFor(shown.length);
    const counts = distributeAcrossRows(shown.length, rows);
    const placed = [];
    let index = 0;
    rows.forEach((row, rowIndex) => {
      const count = counts[rowIndex];
      if (!count) return;
      const usableHalf = Math.max(5, row.half - 4.2);
      const spacing = count > 1 ? Math.min(10.2, (usableHalf * 2) / (count - 1)) : 0;
      for (let i = 0; i < count; i += 1) {
        const card = shown[index];
        if (!card) break;
        const seed = parseInt(card.id.slice(0, 4), 16) || index;
        const jitterX = ((seed % 7) - 3) * 0.18;
        const jitterY = (((seed >> 3) % 5) - 2) * 0.22;
        const x = 50 + (i - (count - 1) / 2) * spacing + jitterX;
        const thread = 9 + (seed % 11);
        placed.push({
          card,
          x,
          y: row.y + jitterY,
          thread,
          index,
        });
        index += 1;
      }
    });
    return placed;
  }

  function ornamentsMarkup(cards) {
    return layoutOrnaments(cards)
      .map(({ card, x, y, thread, index }) => {
        const privateCard = card.visibility === "private";
        const label = privateCard
          ? "一封只有主人能看见的悄悄话"
          : `${senderLabel(card)}的贺卡`;
        return `<button type="button" class="ornament theme-${card.theme} ${
          privateCard ? "is-private" : ""
        } ${isNew(card.createdAt) ? "is-new" : ""}" style="left:${x.toFixed(
          2
        )}%;top:${y.toFixed(2)}%;--thread:${thread}px;--ornament-delay:${(
          index * 55
        )}ms" data-card-id="${esc(card.id)}" aria-label="${esc(label)}，点开阅读" title="${esc(
          label
        )}">
          <span class="ornament__thread" aria-hidden="true"></span>
          <span class="ornament__cap" aria-hidden="true"></span>
          <span class="ornament__ball">${themeGlyph(card.theme, 15)}<span class="ornament__shine" aria-hidden="true"></span>${
          privateCard ? `<span class="ornament__lock">${icon("lock", 10)}</span>` : ""
        }</span>
          <span class="ornament__tip">${esc(privateCard ? "悄悄话" : senderLabel(card))}</span>
        </button>`;
      })
      .join("");
  }

  function treeVisual(cards, options = {}) {
    const uid = options.uid || "main";
    const placed = cards ? cards.slice(0, MAX_ORNAMENTS) : [];
    const overflow = cards ? Math.max(0, cards.length - MAX_ORNAMENTS) : 0;
    return `<div class="tree-stage ${options.hero ? "tree-stage--hero" : ""}">
      <div class="tree-aura" aria-hidden="true"></div>
      ${treeSVG(uid)}
      <div class="fairy-layer" aria-hidden="true">${fairyLightsMarkup()}</div>
      ${
        options.hero
          ? `<div class="ornament-layer">${decorativeOrnaments()}</div>`
          : `<div class="ornament-layer" id="ornament-layer">${ornamentsMarkup(cards || [])}</div>`
      }
      ${
        !options.hero && overflow
          ? `<a class="tree-overflow" href="#blessings">还有 ${overflow} 张祝福在树下的簿子里</a>`
          : ""
      }
      ${
        !options.hero && placed.length === 0
          ? `<p class="tree-empty">${
              options.owner ? "树上还空着" : "还没有公开的贺卡"
            }<br><span>${
              options.owner ? "等你挂上第一张贺卡" : "写一张，成为第一个挂灯的人"
            }</span></p>`
          : ""
      }
    </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* Header / footer                                                     */
  /* ------------------------------------------------------------------ */

  function siteHeader(variant = "home") {
    return `<header class="site-header site-header--${variant}">
      <div class="header-inner">
        ${brand()}
        <nav class="site-nav" aria-label="主导航">
          <a href="/#create">种一棵树</a>
          <a href="/#find">按树号找树</a>
          <a class="site-nav__demo" href="/t/MERRY">示例树</a>
        </nav>
      </div>
    </header>`;
  }

  function siteFooter() {
    return `<footer class="site-footer">
      <span class="footer-star">${icon("star", 15)}</span>
      <p>愿每一句说不出口的话，都能在冬天找到一棵树。</p>
      <span class="footer-fine">Merry Tree · 匿名也可以，真心不会被弄丢</span>
    </footer>`;
  }

  /* ------------------------------------------------------------------ */
  /* Home                                                                */
  /* ------------------------------------------------------------------ */

  function renderHome() {
    state.code = null;
    state.tree = null;
    document.title = "圣诞树邮局 · 把祝福挂上树";
    app.innerHTML = `
      <div class="page home-page">
        ${siteHeader("home")}
        <main>
          <section class="home-hero">
            <div class="hero-copy">
              <p class="eyebrow"><span class="eyebrow__dot"></span>CHRISTMAS POST OFFICE</p>
              <h1>把想说的话，<br><span>挂到圣诞树上。</span></h1>
              <p class="hero-lead">种一棵属于自己的圣诞树，把树号发给朋友。Ta 们可以署名或匿名，留下一张公开的祝福，或只写给你看的悄悄话。</p>
              <div class="hero-actions">
                <a class="btn btn--primary" href="#create">种一棵我的树 ${icon("arrow", 18)}</a>
                <a class="btn btn--ghost" href="#find">我有树号 ${icon("code", 18)}</a>
              </div>
              <dl class="hero-stats" id="hero-stats">
                <div><dt>已点亮的树</dt><dd id="stat-trees">—</dd></div>
                <div><dt>挂上树的贺卡</dt><dd id="stat-cards">—</dd></div>
              </dl>
            </div>
            <div class="hero-visual" aria-hidden="true">
              <span class="floating-note floating-note--one">今晚也要开心呀<i>— 匿名</i></span>
              <span class="floating-note floating-note--two">谢谢你今年陪我走了很远<i>— 小鹿</i></span>
              <span class="floating-note floating-note--three">愿你袜子里装满礼物<i>— 阿星</i></span>
              <div class="hero-tree">
                <div class="hero-tree__halo"></div>
                ${treeVisual(null, { hero: true, uid: "hero" })}
              </div>
            </div>
          </section>

          <section class="action-section" id="create">
            <div class="section-heading">
              <p class="eyebrow"><span class="eyebrow__dot"></span>START HERE</p>
              <h2>先种一棵树，或者去找朋友的树</h2>
              <p>不需要注册。创建后会得到一枚五位树号，以及一条只属于你的管理链接。</p>
            </div>
            <div class="action-grid">
              <article class="panel create-panel">
                <div class="panel__icon">${icon("pen", 22)}</div>
                <h3>种一棵自己的圣诞树</h3>
                <p class="panel__lead">写下称呼和一句邀请，今晚就有一棵为你亮着的树。</p>
                <form id="create-form" class="form" novalidate>
                  <div class="form-row">
                    <label class="field">
                      <span class="field__label">怎么称呼你 <em>必填</em></span>
                      <input name="ownerName" type="text" maxlength="24" placeholder="例如：小林" autocomplete="nickname" required>
                    </label>
                    <label class="field">
                      <span class="field__label">树的名字 <span>选填</span></span>
                      <input name="treeName" type="text" maxlength="32" placeholder="例如：我们的第 3 个冬天">
                    </label>
                  </div>
                  <label class="field">
                    <span class="field__label">写在树上的话 <span>选填</span></span>
                    <textarea name="greeting" rows="3" maxlength="140" placeholder="给来访的人留一句话，例如：来了就挂一张卡片再走吧。"></textarea>
                  </label>
                  <p class="form-error" id="create-error" role="alert" hidden></p>
                  <button class="btn btn--primary btn--full" type="submit">
                    点亮我的圣诞树 ${icon("spark", 18)}
                  </button>
                  <p class="form-note">${icon("lock", 13)} 管理链接可以让你看到所有悄悄话，请自己收好。</p>
                </form>
              </article>

              <article class="panel find-panel" id="find">
                <div class="panel__icon panel__icon--gold">${icon("code", 22)}</div>
                <h3>去别人的树上放贺卡</h3>
                <p class="panel__lead">朋友会给你一串五位树号。输入它，就能走进 Ta 的圣诞树。</p>
                <form id="find-form" class="form" novalidate>
                  <label class="field">
                    <span class="field__label">树的编号</span>
                    <div class="code-input">
                      <span class="code-input__prefix">NO.</span>
                      <input id="find-code" name="code" type="text" maxlength="8" placeholder="例如 MERRY" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
                    </div>
                  </label>
                  <p class="form-error" id="find-error" role="alert" hidden></p>
                  <button class="btn btn--gold btn--full" type="submit">
                    走进这棵树 ${icon("arrow", 18)}
                  </button>
                  <a class="text-link" href="/t/MERRY">还没有树号？先逛逛示例树 ${icon("arrowUp", 15)}</a>
                </form>
                <div class="find-decoration" aria-hidden="true">
                  <span></span><span></span><span></span>
                </div>
              </article>
            </div>
          </section>

          <section class="my-trees-section" id="my-trees-section" hidden>
            <div class="section-heading section-heading--row">
              <div>
                <p class="eyebrow"><span class="eyebrow__dot"></span>YOUR TREES</p>
                <h2>我种过的树</h2>
              </div>
              <p class="section-heading__hint">管理链接只保存在这台设备上</p>
            </div>
            <div class="my-trees" id="my-trees"></div>
          </section>

          <section class="how-section">
            <div class="section-heading">
              <p class="eyebrow"><span class="eyebrow__dot"></span>HOW IT WORKS</p>
              <h2>一张贺卡，变成树上的灯</h2>
            </div>
            <div class="steps">
              <article class="step">
                <span class="step__number">01</span>
                <div class="step__icon">${icon("pine", 26)}</div>
                <h3>种一棵树</h3>
                <p>得到五位树号和一条主人管理链接。树号可以公开，管理链接不要乱发。</p>
              </article>
              <article class="step">
                <span class="step__number">02</span>
                <div class="step__icon">${icon("envelope", 26)}</div>
                <h3>把树号寄出去</h3>
                <p>朋友打开链接，可以署名或匿名，选择公开祝福，或只写给你一个人看。</p>
              </article>
              <article class="step">
                <span class="step__number">03</span>
                <div class="step__icon">${icon("star", 26)}</div>
                <h3>在树下读信</h3>
                <p>公开的贺卡会变成树上的灯。悄悄话只出现在主人的祝福簿里。</p>
              </article>
            </div>
          </section>
        </main>
        ${siteFooter()}
      </div>`;

    bindHomeEvents();
    loadStats();
    renderMyTrees();
    if (location.hash === "#create" || location.hash === "#find") {
      setTimeout(() => document.querySelector(location.hash)?.scrollIntoView({ behavior: "smooth" }), 80);
    }
  }

  function bindHomeEvents() {
    const createForm = document.getElementById("create-form");
    createForm?.addEventListener("submit", handleCreateTree);

    const findForm = document.getElementById("find-form");
    const codeInput = document.getElementById("find-code");
    codeInput?.addEventListener("input", () => {
      const cursor = codeInput.selectionStart;
      codeInput.value = normalizeCode(codeInput.value);
      codeInput.setSelectionRange(cursor, cursor);
    });
    findForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      const errorNode = document.getElementById("find-error");
      const code = normalizeCode(codeInput?.value);
      if (code.length < 4) {
        fieldError(errorNode, "树号一般有 5 位，再检查一下？");
        codeInput?.focus();
        return;
      }
      fieldError(errorNode, "");
      location.href = `/t/${encodeURIComponent(code)}`;
    });
  }

  async function handleCreateTree(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const errorNode = document.getElementById("create-error");
    const data = new FormData(form);
    const ownerName = String(data.get("ownerName") || "").trim();
    if (!ownerName) {
      fieldError(errorNode, "先留下一个称呼吧，朋友才知道这是谁的树。");
      form.querySelector('[name="ownerName"]')?.focus();
      return;
    }
    fieldError(errorNode, "");
    setBusy(button, true, "正在种一棵树…");
    try {
      const payload = await api("/api/trees", {
        method: "POST",
        body: {
          ownerName,
          treeName: String(data.get("treeName") || "").trim(),
          greeting: String(data.get("greeting") || "").trim(),
        },
      });
      saveOwnerKey(payload.tree.code, payload.ownerKey);
      rememberTree(payload.tree);
      form.reset();
      renderMyTrees();
      showTreeCreated(payload.tree, payload.ownerKey);
    } catch (error) {
      fieldError(errorNode, error.message);
    } finally {
      setBusy(button, false);
    }
  }

  function showTreeCreated(tree, ownerKey) {
    const link = publicUrl(tree.code);
    const admin = manageUrl(tree.code, ownerKey);
    const overlay = openModal(
      `<div class="created">
        <p class="eyebrow"><span class="eyebrow__dot"></span>YOUR TREE IS LIT</p>
        <h2 class="created__title">“${esc(tree.name)}”<br>已经点亮了</h2>
        <p class="created__lead">把这枚树号寄给朋友，Ta 们就能找到你。公开的祝福会变成树上的灯，悄悄话只留在你的祝福簿里。</p>
        <div class="code-showcase" aria-label="树号 ${esc(tree.code)}">
          ${String(tree.code)
            .split("")
            .map((ch) => `<span>${esc(ch)}</span>`)
            .join("")}
        </div>
        <div class="share-box">
          <label>公开链接 <span>可以发给任何人</span></label>
          <div class="copy-line">
            <input type="text" readonly value="${esc(link)}" aria-label="公开链接">
            <button type="button" class="btn btn--small btn--primary js-copy-public">${icon("copy", 16)} 复制</button>
          </div>
        </div>
        <div class="manage-box">
          <div class="manage-box__head">${icon("key", 16)}<strong>主人管理链接</strong><span>只给你自己</span></div>
          <div class="copy-line">
            <input type="text" readonly value="${esc(admin)}" aria-label="主人管理链接">
            <button type="button" class="btn btn--small btn--ghost js-copy-admin">${icon("copy", 16)} 复制</button>
          </div>
          <p>凭这条链接可以查看所有悄悄话。请把它收好；下次进入自己的树时，也可以再次复制。</p>
        </div>
        <div class="created__actions">
          <a class="btn btn--primary" href="/t/${encodeURIComponent(tree.code)}">去我的树看看 ${icon("arrow", 18)}</a>
          <button class="btn btn--ghost js-close-modal" type="button">稍后再去</button>
        </div>
      </div>`,
      { wide: true, label: "圣诞树创建成功", className: "modal--created" }
    );
    overlay.querySelector(".js-copy-public")?.addEventListener("click", () => copyWithToast(link, "公开链接已复制"));
    overlay.querySelector(".js-copy-admin")?.addEventListener("click", () => copyWithToast(admin, "管理链接已复制，请收好"));
    overlay.querySelector(".js-close-modal")?.addEventListener("click", () => closeModal());
  }

  function renderMyTrees() {
    const section = document.getElementById("my-trees-section");
    const list = document.getElementById("my-trees");
    if (!section || !list) return;
    const trees = getMyTrees();
    if (!trees.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    list.innerHTML = trees
      .map((tree) => {
        const key = getOwnerKey(tree.code);
        return `<article class="my-tree">
          <a class="my-tree__main" href="/t/${encodeURIComponent(tree.code)}">
            <span class="my-tree__top">
              <span class="my-tree__code">NO. ${esc(tree.code)}</span>
              <span class="my-tree__go">${icon("arrowUp", 16)}</span>
            </span>
            <strong>${esc(tree.name)}</strong>
            <small>${esc(tree.ownerName || "")} · ${fmtShortDate(tree.createdAt)} 点亮</small>
          </a>
          ${
            key
              ? `<button class="my-tree__manage" type="button" data-manage-code="${esc(tree.code)}" title="复制管理链接">${icon("key", 14)} 管理链接</button>`
              : `<span class="my-tree__manage my-tree__manage--muted">没有管理凭证</span>`
          }
        </article>`;
      })
      .join("");
    list.querySelectorAll("[data-manage-code]").forEach((button) => {
      button.addEventListener("click", () => {
        const code = button.dataset.manageCode;
        const key = getOwnerKey(code);
        if (!key) {
          toast("这台设备上没有管理凭证了", "error");
          return;
        }
        copyWithToast(manageUrl(code, key), "管理链接已复制");
      });
    });
  }

  async function loadStats() {
    try {
      const stats = await api("/api/stats");
      const trees = document.getElementById("stat-trees");
      const cards = document.getElementById("stat-cards");
      if (trees) trees.textContent = `${stats.trees || 0}`.padStart(2, "0");
      if (cards) cards.textContent = `${stats.cards || 0}`;
    } catch {
      const statsNode = document.getElementById("hero-stats");
      if (statsNode) statsNode.hidden = true;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Tree page                                                           */
  /* ------------------------------------------------------------------ */

  function captureOwnerHash(code) {
    if (!location.hash) return false;
    const params = new URLSearchParams(location.hash.slice(1));
    const key = params.get("owner");
    if (!key) return false;
    saveOwnerKey(code, key);
    history.replaceState(null, "", location.pathname + location.search);
    return true;
  }

  function renderLoading() {
    app.innerHTML = `<div class="page tree-page loading-page">
      ${siteHeader("tree")}
      <div class="loading-screen">
        <div class="loading-star">${icon("star", 34)}<span></span><span></span><span></span></div>
        <p>正在点亮圣诞树…</p>
        <small>把雪拨开，灯就亮了</small>
      </div>
    </div>`;
  }

  async function renderTreePage(code, options = {}) {
    state.code = code;
    state.loading = true;
    const hadHashKey = captureOwnerHash(code);
    if (!options.keepView) renderLoading();
    try {
      const payload = await fetchTree(code);
      state.tree = payload.tree;
      state.cards = payload.cards || [];
      state.stats = payload.stats;
      state.isOwner = Boolean(payload.isOwner);
      state.filter = "all";
      state.loading = false;
      if (payload.isOwner) rememberTree(payload.tree);
      document.title = `${payload.tree.ownerName}的圣诞树 · 圣诞树邮局`;
      const scrollY = window.scrollY;
      renderTreeView();
      if (options.keepScroll) {
        window.scrollTo(0, scrollY);
      } else {
        window.scrollTo(0, 0);
      }
      if (hadHashKey && !payload.isOwner) {
        toast("管理链接似乎失效了，现在以访客身份查看", "error");
      }
    } catch (error) {
      state.loading = false;
      if (error.status === 404) {
        renderTreeNotFound(code);
      } else {
        renderTreeError(error.message || "这棵树暂时被雪盖住了");
      }
    }
  }

  function treePageHeader() {
    return `<header class="site-header site-header--tree">
      <div class="header-inner">
        ${brand()}
        <div class="tree-header-actions">
          <a class="tree-header-link" href="/#find">按树号找树</a>
          <span class="tree-code-pill">NO. ${esc(state.code || "")}</span>
          <a class="btn btn--small btn--ghost header-create" href="/#create">${icon("pine", 16)} 种一棵我的树</a>
        </div>
      </div>
    </header>`;
  }

  function ownerBanner() {
    if (!state.isOwner) return "";
    const key = getOwnerKey(state.code);
    return `<div class="owner-banner">
      <span class="owner-banner__icon">${icon("eye", 17)}</span>
      <div><strong>你是这棵树的主人</strong><span>偷偷话只在这个视角里出现${
        state.stats?.private ? ` · 已有 ${state.stats.private} 张` : ""
      }</span></div>
      ${
        key
          ? `<button class="owner-banner__copy" type="button" data-copy-manage>${icon("key", 14)} 复制管理链接</button>`
          : ""
      }
    </div>`;
  }

  function treeViewMarkup() {
    const { tree, cards, stats } = state;
    const total = stats?.total ?? cards.length;
    const privateCount = stats?.private || 0;
    const publicCount = stats?.public ?? cards.filter((c) => c.visibility === "public").length;
    const owner = state.isOwner;
    return `<div class="page tree-page">
      ${treePageHeader()}
      <main class="tree-shell">
        <section class="tree-hero">
          <div class="tree-intro">
            <p class="eyebrow"><span class="eyebrow__dot"></span>YOU'RE INVITED TO</p>
            <div class="tree-title-row">
              <h1>${esc(tree.ownerName)}<span>的圣诞树</span></h1>
            </div>
            <p class="tree-name">「${esc(tree.name)}」</p>
            ${
              tree.greeting
                ? `<blockquote class="tree-greeting">${esc(tree.greeting)}<cite>— ${esc(tree.ownerName)}</cite></blockquote>`
                : `<p class="tree-greeting tree-greeting--empty">雪已经落下来了，树还差一点灯光。<br>要挂一张贺卡吗？</p>`
            }
            <div class="tree-facts">
              <span>${icon("star", 14)} ${owner ? total : cards.length} 张贺卡</span>
              ${
                owner && privateCount
                  ? `<span class="tree-fact-private">${icon("lock", 14)} ${privateCount} 张悄悄话</span>`
                  : `<span>${icon("eye", 14)} ${publicCount} 张公开祝福</span>`
              }
              <span>${icon("snow", 14)} 树号 ${esc(tree.code)}</span>
            </div>
            ${ownerBanner()}
            <div class="tree-cta">
              <button class="btn btn--primary" type="button" data-add-card>写一张贺卡 ${icon("pen", 17)}</button>
              <button class="btn btn--ghost" type="button" data-share-tree>${icon("link", 17)} 分享这棵树</button>
            </div>
            ${
              cards.length
                ? `<a class="book-jump" href="#blessings">翻翻树下的祝福簿 ${icon("arrow", 14)}</a>`
                : ""
            }
            <p class="tree-privacy-note">${icon("lock", 13)} 可以匿名，也可以只在主人这里落款。</p>
          </div>
          <div class="tree-visual-wrap">
            ${treeVisual(cards, { uid: `tree-${tree.code}`, owner })}
          </div>
        </section>

        <section class="blessing-book" id="blessings">
          <div class="book-head">
            <div>
              <p class="eyebrow"><span class="eyebrow__dot"></span>THE WISH BOOK</p>
              <h2>树下的祝福簿</h2>
              <p class="book-sub">${
                owner
                  ? `这里收着树上全部 ${total} 张贺卡${privateCount ? "，包括只有你能看见的悄悄话" : ""}。`
                  : "公开的祝福会留在这里，点开一张慢慢读。"
              }</p>
            </div>
            ${
              owner && privateCount
                ? `<div class="book-filters" role="group" aria-label="筛选贺卡">
                    <button class="filter-chip is-active" type="button" data-filter="all">全部 <span>${total}</span></button>
                    <button class="filter-chip" type="button" data-filter="public">公开 <span>${publicCount}</span></button>
                    <button class="filter-chip" type="button" data-filter="private">${icon("lock", 12)} 悄悄话 <span>${privateCount}</span></button>
                  </div>`
                : ""
            }
          </div>
          <div class="book-grid" id="book-grid">${bookGridMarkup(cards, "all")}</div>
        </section>
      </main>
      ${siteFooter()}
      <div class="mobile-dock">
        <div class="mobile-dock__info"><span>树号</span><strong>${esc(tree.code)}</strong></div>
        <button class="btn btn--primary btn--small" type="button" data-add-card>${icon("pen", 16)} 写一张贺卡</button>
      </div>
    </div>`;
  }

  function bookGridMarkup(cards, filter) {
    const filtered = cards
      .filter((card) => (filter === "all" ? true : card.visibility === filter))
      .slice()
      .reverse();
    if (!filtered.length) {
      const emptyMessage =
        filter === "private"
          ? "还没有悄悄话。把树号发给信任的人，Ta 可能会写给你。"
          : filter === "public"
            ? "还没有公开的贺卡。做第一个在树上留灯的人吧。"
            : state.isOwner
              ? "树上还空着。给自己挂一张，或者把树号寄给朋友。"
              : "还没有公开的贺卡。写一张，成为第一个挂灯的人。";
      return `<div class="book-empty">
        <div class="book-empty__star">${icon("star", 26)}</div>
        <p>${emptyMessage}</p>
        <button class="btn btn--small btn--primary" type="button" data-add-card>挂一张贺卡</button>
      </div>`;
    }
    return filtered
      .map((card) => {
        const privateCard = card.visibility === "private";
        return `<button class="wish-tile theme-${card.theme} ${privateCard ? "is-private" : ""}" type="button" data-card-id="${esc(card.id)}" aria-label="打开${privateCard ? "悄悄话" : "贺卡"}">
          <span class="wish-tile__top">
            <span class="wish-tile__seal">${themeGlyph(card.theme, 16)}</span>
            <span class="wish-tile__vis">${privateCard ? `${icon("lock", 11)} 悄悄话` : "公开祝福"}</span>
          </span>
          <span class="wish-tile__message">${esc(card.message)}</span>
          <span class="wish-tile__meta">
            <span class="wish-tile__from">${card.anonymous ? `${icon("eye", 12)} 匿名` : esc(card.senderName || "匿名")}</span>
            <time datetime="${esc(card.createdAt)}">${esc(fmtDate(card.createdAt))}</time>
          </span>
        </button>`;
      })
      .join("");
  }

  function renderTreeView() {
    app.innerHTML = treeViewMarkup();
    bindTreeEvents();
    if (location.hash === "#blessings") {
      setTimeout(() => document.getElementById("blessings")?.scrollIntoView({ behavior: "smooth" }), 60);
    }
  }

  function bindTreeEvents() {
    document.querySelectorAll("[data-add-card]").forEach((button) => {
      button.addEventListener("click", openAddCardModal);
    });

    document.querySelectorAll("[data-share-tree]").forEach((button) => {
      button.addEventListener("click", async () => {
        const link = publicUrl(state.code);
        const ok = await copyText(link);
        if (ok) {
          toast("这棵树的链接已复制，去寄给朋友吧");
        } else {
          toast(`这棵树的链接：${link}`, "error");
        }
      });
    });

    document.querySelectorAll("[data-copy-manage]").forEach((button) => {
      button.addEventListener("click", () => {
        const key = getOwnerKey(state.code);
        if (!key) {
          toast("这台设备上没有管理凭证", "error");
          return;
        }
        copyWithToast(manageUrl(state.code, key), "管理链接已复制");
      });
    });

    document.querySelectorAll(".filter-chip").forEach((button) => {
      button.addEventListener("click", () => {
        state.filter = button.dataset.filter || "all";
        document.querySelectorAll(".filter-chip").forEach((chip) => {
          chip.classList.toggle("is-active", chip === button);
        });
        const grid = document.getElementById("book-grid");
        if (grid) grid.innerHTML = bookGridMarkup(state.cards, state.filter);
        bindBookEvents();
      });
    });

    const ornamentLayer = document.getElementById("ornament-layer");
    ornamentLayer?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-card-id]");
      if (!button) return;
      const card = state.cards.find((item) => item.id === button.dataset.cardId);
      if (card) openCardModal(card);
    });

    bindBookEvents();
  }

  function bindBookEvents() {
    const grid = document.getElementById("book-grid");
    if (!grid) return;
    grid.onclick = (event) => {
      const button = event.target.closest("[data-card-id]");
      if (button) {
        const card = state.cards.find((item) => item.id === button.dataset.cardId);
        if (card) openCardModal(card);
        return;
      }
      const addButton = event.target.closest("[data-add-card]");
      if (addButton) openAddCardModal();
    };
  }

  function openCardModal(card) {
    const privateCard = card.visibility === "private";
    const message = esc(card.message);
    const overlay = openModal(
      `<div class="card-viewer theme-${card.theme}">
        <div class="card-paper">
          <div class="card-paper__string" aria-hidden="true"></div>
          <div class="card-paper__hole" aria-hidden="true"></div>
          <div class="card-paper__head">
            <span class="paper-to">TO · ${esc(state.tree?.ownerName || "树的主人")}</span>
            <span class="paper-badge ${privateCard ? "paper-badge--private" : ""}">${
              privateCard ? `${icon("lock", 12)} 悄悄话` : `${icon("star", 12)} 公开祝福`
            }</span>
          </div>
          <blockquote class="paper-message">${message}</blockquote>
          <div class="paper-sign">
            <span><small>FROM</small>${card.anonymous ? "匿名" : esc(card.senderName || "匿名")}</span>
            <time datetime="${esc(card.createdAt)}">${esc(fmtDate(card.createdAt))}</time>
          </div>
          <div class="paper-stamp" aria-hidden="true">${icon("pine", 19)}<span>MERRY<br>TREE</span></div>
          ${
            privateCard
              ? `<p class="paper-private-note">${icon("lock", 12)} 这张贺卡只有树主人能看见</p>`
              : ""
          }
        </div>
        <div class="card-viewer__foot">
          <span>${privateCard ? "悄悄话已经安全送到" : "祝福已经变成树上的一盏灯"}</span>
          ${
            state.isOwner
              ? `<button class="text-danger" type="button" id="delete-card">${icon("trash", 14)} 取下这张贺卡</button>`
              : `<span class="card-viewer__hint">${icon("snow", 13)} Merry Christmas</span>`
          }
        </div>
      </div>`,
      { wide: false, label: "贺卡", className: "modal--card" }
    );

    const deleteButton = overlay.querySelector("#delete-card");
    if (deleteButton) {
      let armed = false;
      let timer = null;
      deleteButton.addEventListener("click", async () => {
        if (!armed) {
          armed = true;
          deleteButton.classList.add("is-armed");
          deleteButton.innerHTML = `${icon("alert", 14)} 再点一次确认取下`;
          clearTimeout(timer);
          timer = setTimeout(() => {
            armed = false;
            deleteButton.classList.remove("is-armed");
            deleteButton.innerHTML = `${icon("trash", 14)} 取下这张贺卡`;
          }, 3500);
          return;
        }
        clearTimeout(timer);
        deleteButton.disabled = true;
        try {
          await api(`/api/trees/${encodeURIComponent(state.code)}/cards/${encodeURIComponent(card.id)}`, {
            method: "DELETE",
            ownerKey: getOwnerKey(state.code),
          });
          closeModal();
          toast("贺卡已经取下");
          await renderTreePage(state.code, { keepScroll: true, keepView: true });
        } catch (error) {
          toast(error.message, "error");
          deleteButton.disabled = false;
        }
      });
    }
  }

  function openAddCardModal() {
    if (!state.tree) return;
    const owner = state.tree.ownerName;
    const rememberedName = (() => {
      try {
        return localStorage.getItem(NAME_STORE) || "";
      } catch {
        return "";
      }
    })();
    const overlay = openModal(
      `<div class="add-card">
        <form id="card-form" class="card-form" novalidate>
          <p class="eyebrow"><span class="eyebrow__dot"></span>TO ${esc(owner).toUpperCase()}</p>
          <h2>写一张挂在树上的贺卡</h2>
          <p class="add-card__lead">不需要很长的祝福，一句真心话就够亮。</p>

          <label class="message-field">
            <span class="sr-only">贺卡内容</span>
            <textarea id="card-message" name="message" maxlength="500" rows="5" placeholder="写点什么吧，比如：谢谢你今年出现在我的生活里。" required></textarea>
            <span class="char-count"><span id="char-count">0</span> / 500</span>
          </label>

          <fieldset class="choice-block">
            <legend>怎么署名</legend>
            <div class="segmented" id="anon-switch" role="group" aria-label="署名方式">
              <button class="segmented__btn is-active" type="button" data-anon="false">${icon("pen", 15)} 署上我的名字</button>
              <button class="segmented__btn" type="button" data-anon="true">${icon("eye", 15)} 匿名送出</button>
            </div>
          </fieldset>

          <label class="field name-field" id="name-field">
            <span class="field__label">你的名字 <em>会显示在贺卡上</em></span>
            <input id="card-name" name="senderName" type="text" maxlength="24" placeholder="例如：小鹿" value="${esc(rememberedName)}" autocomplete="nickname">
          </label>

          <fieldset class="choice-block">
            <legend>谁能看见这张贺卡</legend>
            <div class="visibility-list">
              <label class="visibility-option">
                <input type="radio" name="visibility" value="public" checked>
                <span class="vis-icon">${icon("star", 18)}</span>
                <span class="vis-copy"><strong>公开祝福</strong><small>挂在树上，所有来访的人都能看见</small></span>
                <span class="radio-mark" aria-hidden="true"></span>
              </label>
              <label class="visibility-option">
                <input type="radio" name="visibility" value="private">
                <span class="vis-icon vis-icon--lock">${icon("lock", 18)}</span>
                <span class="vis-copy"><strong>只给主人看的悄悄话</strong><small>不会出现在公开的树上，只有 ${esc(owner)} 能看见</small></span>
                <span class="radio-mark" aria-hidden="true"></span>
              </label>
            </div>
          </fieldset>

          <fieldset class="choice-block">
            <legend>选一种卡片颜色</legend>
            <div class="theme-picker" role="radiogroup" aria-label="卡片颜色">
              ${Object.entries(THEMES)
                .map(
                  ([key, meta], index) => `<label class="theme-choice theme-${key}">
                    <input type="radio" name="theme" value="${key}" ${index === 0 ? "checked" : ""}>
                    <span class="theme-choice__dot"></span>
                    <span>${meta.label}</span>
                  </label>`
                )
                .join("")}
            </div>
          </fieldset>

          <p class="form-error" id="card-error" role="alert" hidden></p>
          <button class="btn btn--primary btn--full" type="submit">挂到树上 ${icon("spark", 18)}</button>
          <p class="form-note">${icon("lock", 13)} 悄悄话不会出现在公开页面，只有主人凭管理链接能看到。</p>
        </form>
      </div>`,
      { wide: true, label: "写一张贺卡", className: "modal--add" }
    );

    const form = overlay.querySelector("#card-form");
    const message = overlay.querySelector("#card-message");
    const count = overlay.querySelector("#char-count");
    const anonSwitch = overlay.querySelector("#anon-switch");
    const nameField = overlay.querySelector("#name-field");
    const nameInput = overlay.querySelector("#card-name");
    const errorNode = overlay.querySelector("#card-error");
    let anonymous = false;

    message?.addEventListener("input", () => {
      if (count) count.textContent = String(message.value.length);
      if (message.value.trim()) fieldError(errorNode, "");
    });

    anonSwitch?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-anon]");
      if (!button) return;
      anonymous = button.dataset.anon === "true";
      anonSwitch.querySelectorAll("[data-anon]").forEach((item) => {
        item.classList.toggle("is-active", item === button);
      });
      nameField?.classList.toggle("is-hidden", anonymous);
      if (anonymous) fieldError(errorNode, "");
    });

    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = form.querySelector('button[type="submit"]');
      const messageText = String(message?.value || "").trim();
      if (!messageText) {
        fieldError(errorNode, "贺卡还空着，写一句想说的话吧。");
        message?.focus();
        return;
      }
      const senderName = anonymous ? "" : String(nameInput?.value || "").trim();
      if (!anonymous && !senderName) {
        fieldError(errorNode, "还没有署名。填一个名字，或者选择匿名送出。");
        nameInput?.focus();
        return;
      }
      const visibility =
        form.querySelector('input[name="visibility"]:checked')?.value || "public";
      const theme = form.querySelector('input[name="theme"]:checked')?.value || "berry";
      fieldError(errorNode, "");
      setBusy(submit, true, "正在挂上树…");
      try {
        await api(`/api/trees/${encodeURIComponent(state.code)}/cards`, {
          method: "POST",
          body: {
            message: messageText,
            anonymous,
            senderName,
            visibility,
            theme,
          },
        });
        if (!anonymous) {
          try {
            localStorage.setItem(NAME_STORE, senderName);
          } catch {
            /* ignore */
          }
        }
        closeModal();
        showCardPosted({ message: messageText, anonymous, senderName, visibility, theme });
        await renderTreePage(state.code, { keepScroll: true, keepView: true });
      } catch (error) {
        fieldError(errorNode, error.message);
        setBusy(submit, false);
      }
    });
  }

  function showCardPosted(card) {
    const privateCard = card.visibility === "private";
    openModal(
      `<div class="posted theme-${card.theme}">
        <div class="posted__seal">${icon("check", 24)}</div>
        <p class="eyebrow"><span class="eyebrow__dot"></span>${privateCard ? "A SECRET IS SAFE" : "A NEW LIGHT IS ON"}</p>
        <h2>${privateCard ? "悄悄话已经藏好了" : "贺卡已经挂上树了"}</h2>
        <p class="posted__lead">${
          privateCard
            ? `这句话只有 ${esc(state.tree.ownerName)} 能看到。它会安静地待在主人的祝福簿里。`
            : "你的祝福变成了树上的一盏灯，所有来访的人都能读到它。"
        }</p>
        <div class="posted__card">
          <p>${esc(card.message)}</p>
          <span>— ${card.anonymous ? "匿名" : esc(card.senderName)}</span>
        </div>
        <div class="posted__actions">
          <button class="btn btn--primary" type="button" data-close-posted>回到树上 ${icon("arrow", 18)}</button>
          <button class="btn btn--ghost" type="button" data-share-after>把树号寄给更多人</button>
        </div>
      </div>`,
      { label: "贺卡已挂上树", className: "modal--posted" }
    );
    modalRoot.querySelector("[data-close-posted]")?.addEventListener("click", () => closeModal());
    modalRoot.querySelector("[data-share-after]")?.addEventListener("click", () => {
      copyWithToast(
        `${state.tree.ownerName}的圣诞树 · 树号 ${state.code}\n${publicUrl(state.code)}`,
        "邀请文案已复制"
      );
    });
  }

  function renderTreeNotFound(code) {
    document.title = "没有找到这棵树 · 圣诞树邮局";
    app.innerHTML = `<div class="page tree-page error-page">
      ${siteHeader("tree")}
      <div class="error-card">
        <div class="error-card__icon">${icon("snow", 36)}</div>
        <p class="eyebrow"><span class="eyebrow__dot"></span>LOST IN THE SNOW</p>
        <h1>没有找到这棵树</h1>
        <p>树号 <strong>${esc(code)}</strong> 还藏在雪里。检查一下有没有输错，或者让朋友重新发一次链接。</p>
        <form id="error-find" class="error-find">
          <input id="error-code" type="text" maxlength="8" placeholder="输入树号" aria-label="树号" autocomplete="off" spellcheck="false">
          <button class="btn btn--primary btn--small" type="submit">再找一次 ${icon("arrow", 16)}</button>
        </form>
        <a class="text-link" href="/">${icon("home", 15)} 回到圣诞树邮局</a>
      </div>
      ${siteFooter()}
    </div>`;
    const form = document.getElementById("error-find");
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      const next = normalizeCode(document.getElementById("error-code")?.value);
      if (next.length >= 4) location.href = `/t/${encodeURIComponent(next)}`;
    });
    document.getElementById("error-code")?.focus();
  }

  function renderTreeError(message) {
    document.title = "树上起了点雾 · 圣诞树邮局";
    app.innerHTML = `<div class="page tree-page error-page">
      ${siteHeader("tree")}
      <div class="error-card">
        <div class="error-card__icon">${icon("alert", 32)}</div>
        <p class="eyebrow"><span class="eyebrow__dot"></span>A LITTLE FOG</p>
        <h1>树上起了点雾</h1>
        <p>${esc(message)}</p>
        <button class="btn btn--primary" type="button" id="retry-tree">再试一次 ${icon("arrow", 17)}</button>
        <a class="text-link" href="/">${icon("home", 15)} 回到首页</a>
      </div>
      ${siteFooter()}
    </div>`;
    document.getElementById("retry-tree")?.addEventListener("click", () => renderTreePage(state.code));
  }

  /* ------------------------------------------------------------------ */
  /* Background: stars + snow                                            */
  /* ------------------------------------------------------------------ */

  function initStars() {
    const host = document.getElementById("stars");
    if (!host || host.childElementCount) return;
    const fragment = document.createDocumentFragment();
    const count = window.innerWidth < 700 ? 52 : 90;
    for (let i = 0; i < count; i += 1) {
      const star = document.createElement("span");
      star.className = "star";
      star.style.left = `${Math.random() * 100}%`;
      star.style.top = `${Math.random() * 76}%`;
      star.style.width = `${Math.random() * 1.8 + 0.8}px`;
      star.style.height = star.style.width;
      star.style.opacity = `${Math.random() * 0.55 + 0.2}`;
      star.style.animationDelay = `${Math.random() * 7}s`;
      star.style.animationDuration = `${Math.random() * 5 + 4}s`;
      fragment.appendChild(star);
    }
    host.appendChild(fragment);
  }

  function initSnow() {
    const canvas = document.getElementById("snow");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let flakes = [];
    let raf = 0;
    let last = 0;

    function makeFlakes() {
      const count = Math.min(120, Math.max(38, Math.floor((width * height) / 19000)));
      flakes = Array.from({ length: count }, (_, index) => {
        const depth = Math.random();
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          r: depth * 2.1 + 0.6,
          speed: depth * 16 + 5,
          drift: (Math.random() - 0.5) * 12,
          phase: Math.random() * Math.PI * 2,
          alpha: depth * 0.55 + 0.16,
          cool: index % 9 === 0,
        };
      });
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      makeFlakes();
      if (reduced) draw(0);
    }

    function draw(time) {
      ctx.clearRect(0, 0, width, height);
      const dt = last ? Math.min((time - last) / 1000, 0.05) : 0;
      last = time;
      for (const flake of flakes) {
        if (!reduced) {
          flake.y += flake.speed * dt;
          flake.x += Math.sin(time / 1900 + flake.phase) * flake.drift * dt;
          if (flake.y > height + 8) {
            flake.y = -8;
            flake.x = Math.random() * width;
          }
          if (flake.x < -12) flake.x = width + 12;
          if (flake.x > width + 12) flake.x = -12;
        }
        ctx.beginPath();
        ctx.fillStyle = flake.cool
          ? `rgba(198, 231, 238, ${flake.alpha})`
          : `rgba(240, 248, 235, ${flake.alpha})`;
        ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!reduced) raf = requestAnimationFrame(draw);
    }

    resize();
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 180);
    });
    if (!reduced) raf = requestAnimationFrame(draw);
    document.addEventListener("visibilitychange", () => {
      if (reduced) return;
      if (document.hidden) {
        cancelAnimationFrame(raf);
      } else {
        last = 0;
        raf = requestAnimationFrame(draw);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  function route() {
    const path = location.pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || path === "/index.html") {
      renderHome();
      return;
    }
    const match = path.match(/^\/t\/([A-Za-z0-9]{4,8})$/);
    if (match) {
      renderTreePage(match[1].toUpperCase());
      return;
    }
    renderTreeNotFound("—");
  }

  function boot() {
    initStars();
    initSnow();
    window.addEventListener("scroll", () => {
      document.body.classList.toggle("is-scrolled", window.scrollY > 24);
    }, { passive: true });
    route();
  }

  boot();
})();
