(() => {
  "use strict";

  // Pre-configured Google Web OAuth Client ID for https://hkidolevent.vercel.app & localhost
  const DEFAULT_GOOGLE_WEB_CLIENT_ID = "659568121636-6k7r1qr6um9ojp9s6e4o4kt3d83c849f.apps.googleusercontent.com";

  const STORAGE_KEYS = {
    oshi: "hk_idol_oshi_v1",
    saved: "hk_idol_saved_v1",
    theme: "hk_idol_theme_v1",
    hidePast: "hk_idol_hide_past_v1",
    splitScreen: "hk_idol_split_screen_v1",
    localUpdatedAt: "hk_idol_updated_at_v1",
    googleClientId: "hk_idol_google_client_id_v1",
    googleEmail: "hk_idol_google_email_v1",
    onboardingSeen: "hk_idol_onboarding_seen_v1",
    callFavs: "hk_idol_call_favs_v1",
    callFontSize: "hk_idol_call_font_v1",
  };

  const CALL_GUIDE_URL =
    "https://docs.google.com/spreadsheets/u/0/d/10_KclF6WjViv94ouhYfsReelA-WRf2zv5joEZ6FUc3I/htmlview";
  const CHEKI_MILOG_URL = "https://cheki-milog.vercel.app/";
  const EARLY_BIRD_RE = /(早鳥|early\s*bird|\bearly\b)/i;
  const GITHUB_REPO = "milo0924-apps/hk-idol-schedule";
  const FALLBACK_APK_RELEASE = {
    version: "v1.2.0",
    downloadUrl: "https://github.com/milo0924-apps/hk-idol-schedule/releases/download/v1.2.0/hk-idol-schedule-v1.2.0-release.apk",
    releasePageUrl: "https://github.com/milo0924-apps/hk-idol-schedule/releases/latest",
    sizeLabel: "11.2 MB",
  };

  const DRIVE_SYNC_FILENAME = "hk_idol_sync.json";
  const GOOGLE_SCOPES = "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email";

  const state = {
    tabs: [],
    activeTab: null,
    eventsByGid: {},
    resources: {
      spreadsheetUrl:
        "https://docs.google.com/spreadsheets/d/124KHNGD3_NdBXI7FN3goQmqD3f7hMtzCtISWgrjePJY/edit?gid=2049754819#gid=2049754819",
      pastArchiveUrl: null,
      wikiUrl: null,
    },
    navTab: "schedule", // schedule | calendar | oshi | saved
    searchQuery: "",
    selectedType: null,
    onlyOshi: false,
    onlyEarlyBird: false,
    onlyUrgent: false,
    hidePast: localStorage.getItem(STORAGE_KEYS.hidePast) === "1",
    savedFilter: "all", // all | want | ticketed
    oshiList: loadJson(STORAGE_KEYS.oshi, []),
    savedMap: loadJson(STORAGE_KEYS.saved, {}), // eventId -> 'want' | 'ticketed'
    theme: localStorage.getItem(STORAGE_KEYS.theme) || "system",
    splitScreen: localStorage.getItem(STORAGE_KEYS.splitScreen) !== "0",
    selectedEventId: null,
    selectedCalDate: null,
    viewportMode: "auto", // auto | fold-open | fold-cover
    showOshiSidePane: false,
    oshiSideFilter: null, // null = all tracked oshis, or specific performer keyword
    isLiveServer: false,
    lastSyncText: "載入中...",
    // Google Account Drive Sync state
    localUpdatedAt: Number(localStorage.getItem(STORAGE_KEYS.localUpdatedAt) || "0"),
    googleClientId: localStorage.getItem(STORAGE_KEYS.googleClientId) || DEFAULT_GOOGLE_WEB_CLIENT_ID,
    googleAccessToken: null,
    googleEmail: localStorage.getItem(STORAGE_KEYS.googleEmail) || "",
    googleSyncBusy: false,
    googleSyncMsg: "",
    // Latest Android APK release metadata (dynamically refreshed from GitHub Releases API)
    latestApk: { ...FALLBACK_APK_RELEASE },
    // In-App Call Guide state
    callTabs: [],
    activeCallTab: null, // { name, gid }
    callDataByGid: {},
    callLoading: false,
    callError: "",
    callSearch: "",
    callOnlyFav: false,
    callBarFilter: "all", // all | MIX | 口上 | 4 | 8 | 12 | 16
    selectedCallItemId: null,
    callFavIds: loadJson("hk_idol_call_favs_v1", []),
    callFontSize: Number(localStorage.getItem("hk_idol_call_font_v1") || "16"),
  };

  let _autoSyncTimer = null;
  let _swipeToastTimer = null;

  function showSwipeToast(msg) {
    const el = $("swipeToast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(_swipeToastTimer);
    _swipeToastTimer = setTimeout(() => el.classList.add("hidden"), 1600);
  }

  function updateMonthStepButtons() {
    const prevBtn = $("prevMonthBtn");
    const nextBtn = $("nextMonthBtn");
    if (!prevBtn || !nextBtn || !state.activeTab) return;
    const idx = state.tabs.findIndex((t) => t.gid === state.activeTab.gid);
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx < 0 || idx >= state.tabs.length - 1;
  }

  function switchMonthByOffset(delta) {
    if (!state.activeTab || !state.tabs.length) return;
    const idx = state.tabs.findIndex((t) => t.gid === state.activeTab.gid);
    if (idx < 0) return;
    const target = state.tabs[idx + delta];
    if (!target) {
      showSwipeToast(delta > 0 ? "已經係最新月份" : "已經係最早月份");
      return;
    }
    showSwipeToast(`已切換至 ${target.name}`);
    selectMonth(target.gid, false);
  }

  function attachMonthSwipe(container) {
    if (!container) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;

    container.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        if (e.target.closest(".chips-row")) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        tracking = true;
      },
      { passive: true }
    );

    container.addEventListener(
      "touchend",
      (e) => {
        if (!tracking || !e.changedTouches.length) return;
        tracking = false;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          // Swipe left (dx < 0) -> next month; swipe right (dx > 0) -> previous month
          switchMonthByOffset(dx < 0 ? 1 : -1);
        }
      },
      { passive: true }
    );
  }

  const $ = (id) => document.getElementById(id);

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function todayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function computeCutoffStatus(cutoffIso) {
    if (!cutoffIso) return null;
    const now = new Date();
    const dt = new Date(cutoffIso);
    if (isNaN(dt.getTime())) return null;
    if (dt < now) return "EXPIRED";
    const diffHours = (dt - now) / (1000 * 60 * 60);
    if (cutoffIso.slice(0, 10) === todayIso()) return "TODAY";
    if (diffHours <= 72) return "SOON";
    return "OPEN";
  }

  function getUrgentCutoff(ev) {
    const tiers = ev.priceSummary?.tiers || [];
    const active = tiers
      .map((t) => ({ ...t, status: computeCutoffStatus(t.cutoffIso) }))
      .filter((t) => t.status === "TODAY" || t.status === "SOON")
      .sort((a, b) => (a.cutoffIso || "").localeCompare(b.cutoffIso || ""));
    return active[0] || null;
  }

  function hasOpenEarlyBird(ev) {
    const tIso = todayIso();
    if (ev.dateIso && ev.dateIso < tIso) return false;
    const tiers = ev.priceSummary?.tiers || [];
    return tiers.some((t) => {
      if (t.isDrinkFee || !EARLY_BIRD_RE.test(t.rawLine || t.label || "")) return false;
      const st = computeCutoffStatus(t.cutoffIso);
      return st !== "EXPIRED";
    });
  }

  function savedPriority(ev) {
    const st = state.savedMap[ev.id];
    if (st === "ticketed") return 0;
    if (st === "want") return 1;
    return 2;
  }

  function sortDayEventsPinnedFirst(list) {
    return list
      .map((ev, idx) => ({ ev, idx, prio: savedPriority(ev) }))
      .sort((a, b) => a.prio - b.prio || a.idx - b.idx)
      .map((x) => x.ev);
  }

  function matchedOshis(ev) {
    if (!state.oshiList.length) return [];
    const hay = `${ev.performersRaw}\n${ev.title}\n${ev.organizer}`.toLowerCase();
    return state.oshiList.filter((o) => {
      const q = o.trim().toLowerCase();
      return q && hay.includes(q);
    });
  }

  function currentEvents() {
    return state.activeTab ? state.eventsByGid[state.activeTab.gid] || [] : [];
  }

  function allLoadedEvents() {
    const map = new Map();
    Object.values(state.eventsByGid).forEach((arr) => {
      arr.forEach((ev) => map.set(ev.id, ev));
    });
    return Array.from(map.values());
  }

  function getSelectedEvent() {
    if (!state.selectedEventId) return null;
    return (
      currentEvents().find((e) => e.id === state.selectedEventId) ||
      allLoadedEvents().find((e) => e.id === state.selectedEventId) ||
      null
    );
  }

  function typePillClass(type) {
    const t = (type || "").toLowerCase();
    if (t.includes("one man") || t.includes("演唱會")) return "pill-type-oneman";
    if (t.includes("生誕")) return "pill-type-bday";
    if (t.includes("卒業") || t.includes("解散") || t.includes("last")) return "pill-type-grad";
    if (t.includes("遠征")) return "pill-type-overseas";
    return "pill-type";
  }

  // Theme & Viewport Management
  function applyTheme() {
    const root = document.documentElement;
    if (state.theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", state.theme);
    document.querySelectorAll("#themeSwitcher .seg-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.theme === state.theme);
    });
  }

  function updateAdaptiveLayout() {
    const wrapper = $("deviceWrapper");
    const shell = $("appShell");
    wrapper.className = `device-wrapper mode-${state.viewportMode}`;
    const isCompact =
      state.viewportMode === "fold-cover" ||
      (state.viewportMode === "auto" && window.innerWidth < 680);
    const useSplit = !isCompact && state.splitScreen;
    const hasOpenDetail =
      state.navTab === "guide"
        ? false
        : state.navTab === "call"
          ? Boolean(state.selectedCallItemId)
          : state.navTab === "oshi"
            ? Boolean(state.selectedEventId) || state.showOshiSidePane
            : Boolean(state.selectedEventId);

    shell.classList.toggle("compact", isCompact);
    shell.classList.toggle("overlay-detail", !useSplit);
    shell.classList.toggle("detail-closed", useSplit && !hasOpenDetail);
    shell.classList.toggle("show-detail", !useSplit && hasOpenDetail);

    const splitToggle = $("splitScreenToggle");
    if (splitToggle) splitToggle.checked = state.splitScreen;
    const quickBtn = $("quickSplitBtn");
    if (quickBtn) {
      quickBtn.textContent = state.splitScreen ? "◫ 半屏" : "▢ 全屏";
      quickBtn.title = state.splitScreen ? "目前為半屏分屏，點擊切換為全屏顯示" : "目前為全屏顯示，點擊切換為半屏分屏";
    }
  }

  function toggleSplitScreenMode() {
    state.splitScreen = !state.splitScreen;
    try {
      localStorage.setItem(STORAGE_KEYS.splitScreen, state.splitScreen ? "1" : "0");
    } catch {}
    showSwipeToast(state.splitScreen ? "已切換為半屏分屏顯示" : "已切換為全屏顯示");
    renderAll();
    updateAdaptiveLayout();
  }

  function closeDetail() {
    state.selectedEventId = null;
    state.selectedCallItemId = null;
    state.showOshiSidePane = false;
    state.oshiSideFilter = null;
    renderAll();
    updateAdaptiveLayout();
    updateMonthStepButtons();
  }

  function backFromDetail() {
    if (state.navTab === "call" && state.selectedCallItemId) {
      state.selectedCallItemId = null;
      renderAll();
      updateAdaptiveLayout();
    } else if (state.navTab === "oshi" && state.selectedEventId && state.showOshiSidePane) {
      // Return from event detail straight back to the Oshi events list!
      state.selectedEventId = null;
      renderAll();
      updateAdaptiveLayout();
    } else {
      closeDetail();
    }
  }

  // Device Detection, Latest APK Metadata & First-Launch Onboarding Modal
  function detectPlatform() {
    const ua = navigator.userAgent || "";
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const isStandalone = window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
    return { isIOS, isAndroid, isStandalone };
  }

  async function fetchLatestApkMeta() {
    try {
      const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      const apkAsset = (data.assets || []).find((a) => /\.apk$/i.test(a.name || ""));
      if (apkAsset && apkAsset.browser_download_url) {
        state.latestApk = {
          version: data.tag_name || FALLBACK_APK_RELEASE.version,
          downloadUrl: apkAsset.browser_download_url,
          releasePageUrl: data.html_url || FALLBACK_APK_RELEASE.releasePageUrl,
          sizeLabel: apkAsset.size ? `${(apkAsset.size / (1024 * 1024)).toFixed(1)} MB` : FALLBACK_APK_RELEASE.sizeLabel,
        };
        if (state.navTab === "guide") renderGuidePane();
        if (!$("onboardingModal").classList.contains("hidden")) renderOnboardingModal();
      }
    } catch {}
  }

  function renderOnboardingModal() {
    const { isIOS, isAndroid } = detectPlatform();
    const apk = state.latestApk;

    const appleCard = `
      <div class="platform-card ${isIOS ? "recommended" : ""}">
        <div class="platform-card-head">
          <div class="platform-card-title">🍎 iPhone / iPad 用家</div>
          ${isIOS ? `<span class="pill pill-today">✨ 推薦你的裝置</span>` : `<span class="pill pill-type-oneman">Safari 變身 App</span>`}
        </div>
        <div class="platform-card-desc">
          推薦用 Safari <strong>「加入主畫面」</strong>，就會變成全螢幕專屬 App 圖示，無網址列干擾、即點即查香港地下偶像時間表！
        </div>
        <button id="onboardingGoAppleGuideBtn" class="btn btn-primary" style="width:100%">📖 一鍵前往 iPhone 改 App 說明</button>
      </div>
    `;

    const androidCard = `
      <div class="platform-card ${isAndroid ? "recommended" : ""}">
        <div class="platform-card-head">
          <div class="platform-card-title">🤖 Android 用家（推薦安裝 APK）</div>
          ${isAndroid ? `<span class="pill pill-today">✨ 推薦你的裝置</span>` : `<span class="pill pill-ticketed">最新版 ${esc(apk.version)}</span>`}
        </div>
        <div class="platform-card-desc">
          安裝原生 Android App，支援 <strong>Z Fold 摺疊雙欄自適應</strong>、地鐵無訊號離線快取、一鍵喚醒 Google 日曆／TimeTree 及 <strong>App 內自動檢查更新</strong>！
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <a id="onboardingApkBtn" class="btn btn-primary" style="flex:1" href="${esc(apk.downloadUrl)}" download>⬇️ 一鍵下載並安裝 APK (${esc(apk.version)})</a>
        </div>
        <div id="onboardingApkHint" class="apk-install-hint hidden">
          ✅ 正在下載 <strong>${esc(apk.version)}</strong>（${esc(apk.sizeLabel)}）！下載完成後請點擊瀏覽器下載通知或「檔案管理」內的 <code>.apk</code> 檔 → 允許未知來源 → 按「安裝」即可。
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px">
          <a href="${esc(apk.releasePageUrl)}" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;font-weight:600">查看 GitHub Releases ↗</a>
          <button id="onboardingGoAndroidGuideBtn" class="reset-link">睇安裝教學 →</button>
        </div>
      </div>
    `;

    $("onboardingBody").innerHTML = isAndroid ? androidCard + appleCard : appleCard + androidCard;

    $("onboardingGoAppleGuideBtn").addEventListener("click", () => {
      dismissOnboarding();
      openGuideTab("appleGuideSection");
    });
    $("onboardingGoAndroidGuideBtn").addEventListener("click", () => {
      dismissOnboarding();
      openGuideTab("androidGuideSection");
    });
    $("onboardingApkBtn").addEventListener("click", () => {
      const hint = $("onboardingApkHint");
      if (hint) hint.classList.remove("hidden");
    });
  }

  function showOnboardingModal(force = false) {
    const { isStandalone } = detectPlatform();
    if (!force) {
      if (isStandalone) return;
      if (localStorage.getItem(STORAGE_KEYS.onboardingSeen) === "1") return;
    }
    renderOnboardingModal();
    $("onboardingModal").classList.remove("hidden");
  }

  function dismissOnboarding() {
    try {
      localStorage.setItem(STORAGE_KEYS.onboardingSeen, "1");
    } catch {}
    $("onboardingModal").classList.add("hidden");
  }

  function openGuideTab(scrollTargetId = null) {
    state.navTab = "guide";
    state.selectedEventId = null;
    state.showOshiSidePane = false;
    renderAll();
    updateAdaptiveLayout();
    if (scrollTargetId) {
      requestAnimationFrame(() => {
        const el = $(scrollTargetId);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  function renderGuidePane() {
    const apk = state.latestApk;
    $("masterPane").innerHTML = `
      <div class="list-scroll">
        <div class="guide-container">
          <div class="detail-card hero" id="appleGuideSection">
            <div class="section-heading" style="margin-bottom:6px">
              <span>🍎 iPhone / iPad：如何將網頁版改為 App 使用</span>
              <span class="pill pill-type-oneman">免 App Store</span>
            </div>
            <div class="guide-icon-preview">
              <img src="apple-touch-icon.png" alt="HK Idol 主畫面圖示" />
              <div style="font-size:12.5px;color:var(--on-surface-var);line-height:1.5">
                加入主畫面後會出現呢個專屬圖示，點擊即可<strong>全螢幕開啟</strong>，體驗同原生 App 一樣順滑！
              </div>
            </div>
            <div class="guide-callout" style="margin-top:10px">
              ⚠️ <strong>重要提示</strong>：如果你係透過 <strong>Instagram、WhatsApp、Threads 或 Telegram</strong> 內建瀏覽器打開呢頁，請先按角落選單揀 <strong>「在 Safari 中開啟」</strong>，先會見到「加入主畫面」選項。
            </div>
            <ol class="guide-step-list" style="margin-top:12px">
              <li class="guide-step">
                <span class="step-num">1</span>
                <div>用 iPhone / iPad 內置的 <strong>Safari 瀏覽器</strong> 開啟本網站（<code>hkidolevent.vercel.app</code>）。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">2</span>
                <div>點擊 Safari 畫面最底部正中間的 <strong>「分享」按鈕（⬆️ 方框向上箭嘴）</strong>（iPad 位於右上角網址列旁）。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">3</span>
                <div>將彈出的選單向下滑動，點擊 <strong>「加入主畫面（Add to Home Screen）」</strong>。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">4</span>
                <div>確認名稱為 <strong>HK Idol</strong> 後按右上角 <strong>「加入（Add）」</strong>，以後喺桌面直接點圖示就即開即用！</div>
              </li>
            </ol>
          </div>

          <div class="detail-card" id="androidGuideSection">
            <div class="section-heading" style="margin-bottom:6px">
              <span>🤖 Android 用家：推薦安裝原生 APK App</span>
              <span class="pill pill-ticketed">最新版本 ${esc(apk.version)}</span>
            </div>
            <div style="font-size:13px;color:var(--on-surface-var);line-height:1.55;margin-bottom:10px">
              原生 Android App 專為 <strong>Samsung Galaxy Z Fold 6</strong> 及各款 Android 手機打造，支援<strong>摺疊雙欄自適應、地鐵無訊號離線快取、Material You 動態配色、一鍵喚醒系統日曆／TimeTree</strong>，並內建<strong>自動檢查更新</strong>！
            </div>
            <div class="cta-row" style="margin-bottom:10px">
              <a id="guideApkBtn" class="btn btn-primary" href="${esc(apk.downloadUrl)}" download>⬇️ 一鍵下載最新 APK (${esc(apk.version)} · ${esc(apk.sizeLabel)})</a>
              <a class="btn btn-outline" href="${esc(apk.releasePageUrl)}" target="_blank" rel="noopener">📦 前往 GitHub Releases</a>
            </div>
            <div id="guideApkHint" class="apk-install-hint hidden">
              ✅ 已開始下載 <strong>${esc(apk.version)}</strong>！請睇下面步驟 2 完成安裝。
            </div>
            <ol class="guide-step-list" style="margin-top:10px">
              <li class="guide-step">
                <span class="step-num">1</span>
                <div>點擊上方 <strong>「⬇️ 一鍵下載最新 APK」</strong>，等候瀏覽器下載完成。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">2</span>
                <div>點擊下載完成的 <code>hk-idol-schedule-${esc(apk.version)}-release.apk</code> 檔案；如 Android 系統提示安全權限，請開啟 <strong>「允許安裝未知來源應用程式」</strong>。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">3</span>
                <div>按 <strong>「安裝」</strong> 即可使用！因為已採用永久簽署密鑰，日後出新版時 App 會自動提示並可直接原地覆蓋升級，<strong>完全保留推團及收藏日程</strong>。</div>
              </li>
            </ol>
          </div>

          <div class="detail-card">
            <div class="section-heading">
              <span>📸 姊妹工具：Cheki miLog（Cheki 記數 App）</span>
              <span class="pill pill-type-bday">同作者開發</span>
            </div>
            <div style="font-size:13px;color:var(--on-surface-var);line-height:1.55;margin-bottom:10px">
              去完 Live 影完拍立得？用 <strong>Cheki miLog</strong> 輕鬆記錄同統計每次特典會既 Cheki 數量同開支！
            </div>
            <a class="btn btn-primary" style="width:100%" href="${esc(CHEKI_MILOG_URL)}" target="_blank" rel="noopener">📸 開啟 Cheki miLog 記數 App ↗</a>
          </div>

          <div class="detail-card">
            <div class="section-heading"><span>✨ 實用功能小貼士</span></div>
            <ul class="guide-step-list">
              <li class="guide-step">
                <span class="step-num">★</span>
                <div><strong>我的推團自動高亮</strong>：去「推團」頁加入喜愛團體，或者喺活動詳情直接點團體名稱，時間表同月曆即會以金色標示所有相關場次。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">♥</span>
                <div><strong>月曆雙色標記＋置頂</strong>：點擊活動卡片右上角心心切換 <strong>我想去（粉紅）</strong> → <strong>已買飛（綠色）</strong>，月曆會分色標記，且該日活動會自動置頂。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">☁</span>
                <div><strong>跨裝置同步日程</strong>：點右上角設定（⚙）可連結 <strong>Google 帳號</strong> 雲端同步，或者用免登入 <strong>跨裝置同步碼</strong> 喺手機與電腦之間搬運日程。</div>
              </li>
              <li class="guide-step">
                <span class="step-num">🌳</span>
                <div><strong>日曆與 TimeTree</strong>：活動詳情頁支援一鍵加入 Google 日曆、下載 <code>.ics</code>，以及「複製並開 TimeTree」快捷貼上。</div>
              </li>
            </ul>
            <div style="margin-top:14px">
              <button id="reopenOnboardingBtn" class="btn btn-tonal" style="width:100%">🔔 重新查看歡迎／安裝推薦彈窗</button>
            </div>
          </div>
        </div>
      </div>
    `;

    $("guideApkBtn").addEventListener("click", () => {
      const hint = $("guideApkHint");
      if (hint) hint.classList.remove("hidden");
    });
    $("reopenOnboardingBtn").addEventListener("click", () => showOnboardingModal(true));
    $("detailPane").innerHTML = "";
  }

  // Data Fetching (Live Proxy API with automatic offline snapshot fallback)
  async function loadInitial() {
    applyTheme();
    updateAdaptiveLayout();
    fetchLatestApkMeta();
    showOnboardingModal(false);

    let loadedLive = false;
    try {
      const res = await fetch("/api/tabs", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data.tabs && data.tabs.length) {
          state.tabs = data.tabs;
          state.isLiveServer = true;
          loadedLive = true;
        }
      }
    } catch {}

    if (!loadedLive && window.__HK_IDOL_SNAPSHOT__) {
      const snap = window.__HK_IDOL_SNAPSHOT__;
      state.tabs = snap.tabs || [];
      Object.entries(snap.sheets || {}).forEach(([gid, payload]) => {
        state.eventsByGid[gid] = payload.events || [];
        if (payload.resources) state.resources = { ...state.resources, ...payload.resources };
      });
      state.lastSyncText = "離線快照資料（啟動 server.py 可即時同步）";
    }

    renderMonthSelect();

    // Pick current month (or 2026年12月)
    const now = new Date();
    const defTab =
      state.tabs.find((t) => t.year === now.getFullYear() && t.month === now.getMonth() + 1) ||
      state.tabs.find((t) => t.gid === "2049754819") ||
      state.tabs[0];

    if (defTab) {
      await selectMonth(defTab.gid, false);
    } else {
      renderAll();
    }
  }

  async function selectMonth(gid, forceRefresh = false) {
    const tab = state.tabs.find((t) => t.gid === gid);
    if (!tab) return;
    state.activeTab = tab;
    state.selectedType = null;
    state.selectedCalDate = null;
    $("monthSelect").value = gid;

    const refreshBtn = $("refreshBtn");
    if (forceRefresh || !state.eventsByGid[gid]) {
      refreshBtn.classList.add("spinning");
      try {
        const url = `/api/sheet?gid=${encodeURIComponent(gid)}&name=${encodeURIComponent(tab.name)}${forceRefresh ? "&refresh=1" : ""}`;
        const res = await fetch(url, { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          state.eventsByGid[gid] = data.events || [];
          if (data.resources) {
            state.resources = {
              spreadsheetUrl: data.resources.spreadsheetUrl || state.resources.spreadsheetUrl,
              pastArchiveUrl: data.resources.pastArchiveUrl || state.resources.pastArchiveUrl,
              wikiUrl: data.resources.wikiUrl || state.resources.wikiUrl,
            };
          }
          const tStr = new Date().toLocaleTimeString("zh-HK", { hour: "2-digit", minute: "2-digit" });
          state.lastSyncText = `已即時同步 Google 試算表 (${tStr})`;
          state.isLiveServer = true;
        }
      } catch {
        if (!state.eventsByGid[gid] && window.__HK_IDOL_SNAPSHOT__?.sheets?.[gid]) {
          state.eventsByGid[gid] = window.__HK_IDOL_SNAPSHOT__.sheets[gid].events || [];
        }
      } finally {
        refreshBtn.classList.remove("spinning");
      }
    }

    const evs = currentEvents();
    const tIso = todayIso();
    // Do NOT auto-open detail pane by default; only show when user clicks an event
    state.selectedEventId = null;

    if (tab.year === new Date().getFullYear() && tab.month === new Date().getMonth() + 1) {
      state.selectedCalDate = tIso;
    } else {
      state.selectedCalDate = evs.find((e) => e.dateIso)?.dateIso || `${tab.year}-${String(tab.month).padStart(2, "0")}-01`;
    }

    renderAll();
    updateAdaptiveLayout();
    updateMonthStepButtons();
  }

  function renderMonthSelect() {
    const sel = $("monthSelect");
    sel.innerHTML = [...state.tabs]
      .reverse()
      .map((t) => `<option value="${esc(t.gid)}">${esc(t.name)}</option>`)
      .join("");
    if (state.activeTab) sel.value = state.activeTab.gid;
  }

  function updateBadges() {
    const oCount = state.oshiList.length;
    const sCount = Object.keys(state.savedMap).length;
    ["oshiBadgeRail", "oshiBadgeBottom"].forEach((id) => {
      const el = $(id);
      el.textContent = oCount;
      el.classList.toggle("hidden", oCount === 0);
    });
    ["savedBadgeRail", "savedBadgeBottom"].forEach((id) => {
      const el = $(id);
      el.textContent = sCount;
      el.classList.toggle("hidden", sCount === 0);
    });
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.nav === state.navTab);
    });
    const callBtn = $("callGuideBtn");
    if (callBtn) callBtn.classList.toggle("active", state.navTab === "call");
    $("syncStatusText").textContent = state.lastSyncText;
  }

  function renderEventCardHtml(ev, showDatePill = false) {
    const tIso = todayIso();
    const isPast = ev.dateIso && ev.dateIso < tIso;
    const isFutureStrike = ev.isStrikethrough && (!ev.dateIso || ev.dateIso >= tIso);
    const oshis = matchedOshis(ev);
    const saved = state.savedMap[ev.id] || null;
    const selected = state.selectedEventId === ev.id;
    const urgent = !isPast ? getUrgentCutoff(ev) : null;

    const timeSummary =
      ev.openTime && ev.startTime
        ? `${ev.openTime} / ${ev.startTime}`
        : ev.startTime || (ev.openTime ? `OPEN ${ev.openTime}` : (ev.timeRaw.split("\n")[0] || "時間待定").slice(0, 18));

    const saveIcon = saved === "ticketed" ? "🎫" : saved === "want" ? "♥" : "♡";
    const saveCls = saved === "ticketed" ? "ticketed" : saved === "want" ? "want" : "";

    const minPrice = ev.priceSummary?.minPriceText;
    const drink = ev.priceSummary?.drinkNote ? ` (${ev.priceSummary.drinkNote})` : "";

    return `
      <article class="event-card ${selected ? "selected" : ""} ${oshis.length ? "oshi-match" : ""} ${isPast ? "past" : ""}" data-event-id="${esc(ev.id)}">
        <div class="card-top">
          <div class="card-meta-left">
            ${showDatePill && ev.dateIso ? `<span class="pill pill-type-bday">${esc(ev.dateIso.slice(5).replace("-", "/"))}</span>` : ""}
            <span class="time-text">🕒 ${esc(timeSummary)}</span>
            <span class="pill ${typePillClass(ev.eventType)}">${esc(ev.eventType)}</span>
            ${isFutureStrike ? `<span class="pill pill-urgent">劃線/異動</span>` : ""}
          </div>
          <button class="save-btn ${saveCls}" data-cycle-save="${esc(ev.id)}" title="切換收藏（我想去 / 已買飛）">${saveIcon}</button>
        </div>
        <div class="card-title ${isFutureStrike ? "struck" : ""}">${esc(ev.title.replace(/\n/g, " · "))}</div>
        ${ev.performersRaw ? `<div class="card-performers">${esc(ev.performersRaw.replace(/\n/g, " / "))}</div>` : ""}
        <div class="badges-row">
          ${oshis.length ? `<span class="pill pill-oshi">★ ${esc(oshis.slice(0, 2).join("、"))}${oshis.length > 2 ? ` +${oshis.length - 2}` : ""}</span>` : ""}
          ${saved === "ticketed" ? `<span class="pill pill-ticketed">📌 已買飛</span>` : saved === "want" ? `<span class="pill pill-want">📌 我想去</span>` : ""}
          ${minPrice ? `<span class="pill pill-price">${esc(minPrice + drink)}</span>` : ""}
          ${
            urgent
              ? `<span class="pill ${urgent.status === "TODAY" ? "pill-urgent" : "pill-soon"}">${urgent.status === "TODAY" ? "🔥 今日截止" : "⏰ " + esc(urgent.cutoffDisplay || "即將截止")}</span>`
              : ""
          }
        </div>
      </article>
    `;
  }

  function getFilteredScheduleEvents() {
    const evs = currentEvents();
    const tIso = todayIso();
    const q = state.searchQuery.trim().toLowerCase();
    return evs.filter((ev) => {
      if (state.hidePast && ev.dateIso && ev.dateIso < tIso) return false;
      if (state.selectedType && ev.eventType !== state.selectedType) return false;
      if (state.onlyOshi && matchedOshis(ev).length === 0) return false;
      if (state.onlyEarlyBird && !hasOpenEarlyBird(ev)) return false;
      if (state.onlyUrgent && !getUrgentCutoff(ev)) return false;
      if (q) {
        const hay = `${ev.title}\n${ev.performersRaw}\n${ev.organizer}\n${ev.eventType}\n${ev.notes}\n${ev.dateRaw}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function buildScheduleListHtml(filtered) {
    if (!filtered.length) {
      if (state.onlyEarlyBird) {
        return `<div class="empty-state">本月暫無未截止的早鳥場次<br/><small>可按頂部 › 或向左滑動查看下個月早鳥！</small></div>`;
      }
      return `<div class="empty-state">沒有符合篩選條件的活動</div>`;
    }
    const tIso = todayIso();
    const groups = new Map();
    filtered.forEach((ev) => {
      const key = ev.dateRaw || "日期待定";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(ev);
    });

    const upcomingGroups = [];
    const pastGroups = [];
    groups.forEach((dayEvents, dateHdr) => {
      const sortedDay = sortDayEventsPinnedFirst(dayEvents);
      const firstIso = sortedDay.find((e) => e.dateIso)?.dateIso || null;
      if (firstIso && firstIso < tIso) {
        pastGroups.push([dateHdr, sortedDay, false]);
      } else {
        upcomingGroups.push([dateHdr, sortedDay, firstIso === tIso]);
      }
    });

    const renderGroup = ([dateHdr, sortedDay, isToday]) => `
      <div class="date-header ${isToday ? "today" : ""}">
        <span>${esc(dateHdr)} ${isToday ? '<span class="pill pill-today">今天</span>' : ""}</span>
        <span>${sortedDay.length} 場</span>
      </div>
      ${sortedDay.map((ev) => renderEventCardHtml(ev, false)).join("")}
    `;

    let html = `<div class="swipe-hint">← 左右滑動可切換月份 →</div>`;
    html += upcomingGroups.map(renderGroup).join("");
    if (pastGroups.length) {
      if (upcomingGroups.length) {
        const pastCount = pastGroups.reduce((acc, g) => acc + g[1].length, 0);
        html += `<div class="past-divider">📂 已結束日期（本月過往 ${pastCount} 場）</div>`;
      }
      html += pastGroups.map(renderGroup).join("");
    }
    return html;
  }

  function renderSchedulePane() {
    const evs = currentEvents();
    const types = [...new Set(evs.map((e) => e.eventType).filter(Boolean))].sort();
    const filtered = getFilteredScheduleEvents();
    const earlyBirdCount = evs.filter((e) => hasOpenEarlyBird(e)).length;
    const hasFilter = state.searchQuery || state.selectedType || state.onlyOshi || state.onlyEarlyBird || state.onlyUrgent;
    const listHtml = buildScheduleListHtml(filtered);

    $("masterPane").innerHTML = `
      <div class="filter-area">
        <div class="search-box">
          <span class="search-icon">🔍</span>
          <input id="searchInput" class="search-input" type="text" placeholder="搜尋活動、演出團體、主辦、備註..." value="${esc(state.searchQuery)}" />
          ${state.searchQuery ? `<button id="clearSearchBtn" class="search-clear" title="清除">✕</button>` : ""}
        </div>
        <div class="chips-row">
          <button class="chip ${state.onlyOshi ? "active" : ""}" data-toggle="onlyOshi">★ 僅看推團</button>
          <button class="chip ${state.onlyEarlyBird ? "active" : ""}" data-toggle="onlyEarlyBird">🐦 早鳥${earlyBirdCount > 0 ? ` (${earlyBirdCount})` : ""}</button>
          <button class="chip ${state.onlyUrgent ? "active" : ""}" data-toggle="onlyUrgent">⏰ 72小時內截飛</button>
          <button class="chip ${state.hidePast ? "active" : ""}" data-toggle="hidePast">隱藏已結束</button>
          ${types.map((t) => `<button class="chip ${state.selectedType === t ? "active" : ""}" data-type="${esc(t)}">${esc(t)}</button>`).join("")}
        </div>
        <div class="count-bar">
          <span>顯示 ${filtered.length} / ${evs.length} 場活動</span>
          ${hasFilter ? `<button id="resetFiltersBtn" class="reset-link">重設篩選</button>` : ""}
        </div>
      </div>
      <div class="list-scroll">${listHtml}</div>
    `;

    // Bind filter events
    const inp = $("searchInput");
    inp.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderScheduleListOnly();
    });
    const clr = $("clearSearchBtn");
    if (clr) {
      clr.addEventListener("click", () => {
        state.searchQuery = "";
        renderSchedulePane();
      });
    }
    const rst = $("resetFiltersBtn");
    if (rst) {
      rst.addEventListener("click", () => {
        state.searchQuery = "";
        state.selectedType = null;
        state.onlyOshi = false;
        state.onlyEarlyBird = false;
        state.onlyUrgent = false;
        renderSchedulePane();
      });
    }
    $("masterPane").querySelectorAll("[data-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.toggle;
        state[key] = !state[key];
        if (key === "hidePast") localStorage.setItem(STORAGE_KEYS.hidePast, state.hidePast ? "1" : "0");
        renderSchedulePane();
      });
    });
    $("masterPane").querySelectorAll("[data-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.type;
        state.selectedType = state.selectedType === t ? null : t;
        renderSchedulePane();
      });
    });

    bindCardInteractions($("masterPane"));
    attachMonthSwipe($("masterPane").querySelector(".list-scroll"));
  }

  function renderScheduleListOnly() {
    const filtered = getFilteredScheduleEvents();
    const evs = currentEvents();
    const listHtml = buildScheduleListHtml(filtered);
    const scroll = $("masterPane").querySelector(".list-scroll");
    if (scroll) {
      scroll.innerHTML = listHtml;
      bindCardInteractions(scroll);
    }
    const countSpan = $("masterPane").querySelector(".count-bar span");
    if (countSpan) countSpan.textContent = `顯示 ${filtered.length} / ${evs.length} 場活動`;
  }

  function renderCalendarPane() {
    const tab = state.activeTab;
    const evs = currentEvents();
    if (!tab) return;

    const firstDay = new Date(tab.year, tab.month - 1, 1);
    const startOffset = firstDay.getDay();
    const daysInMonth = new Date(tab.year, tab.month, 0).getDate();
    const tIso = todayIso();

    const byDate = {};
    evs.forEach((ev) => {
      if (ev.dateIso) {
        if (!byDate[ev.dateIso]) byDate[ev.dateIso] = [];
        byDate[ev.dateIso].push(ev);
      }
    });

    let cells = "";
    for (let i = 0; i < startOffset; i++) {
      cells += `<div class="cal-cell empty"></div>`;
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${tab.year}-${String(tab.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const dayEvs = byDate[iso] || [];
      const hasOshi = dayEvs.some((e) => matchedOshis(e).length > 0);
      const hasTicketed = dayEvs.some((e) => state.savedMap[e.id] === "ticketed");
      const hasWant = dayEvs.some((e) => state.savedMap[e.id] === "want");
      const isSelected = state.selectedCalDate === iso;
      const isToday = tIso === iso;
      cells += `
        <button class="cal-cell ${dayEvs.length ? "" : "no-events"} ${hasTicketed ? "has-ticketed" : hasWant ? "has-want" : ""} ${isToday ? "today" : ""} ${isSelected ? "selected" : ""}" data-cal-date="${iso}">
          <span class="cal-day-num">${d}</span>
          ${
            dayEvs.length
              ? `<span class="cal-dots">
                   ${hasTicketed ? `<span class="dot dot-ticketed" title="已買飛"></span>` : ""}
                   ${hasWant ? `<span class="dot dot-want" title="我想去"></span>` : ""}
                   ${hasOshi ? `<span class="dot dot-oshi" title="有推團"></span>` : ""}
                   <span>${dayEvs.length}</span>
                 </span>`
              : ""
          }
        </button>
      `;
    }

    const selDayEvs = sortDayEventsPinnedFirst(byDate[state.selectedCalDate] || []);
    const selLabel = state.selectedCalDate ? `${Number(state.selectedCalDate.slice(5, 7))}月${Number(state.selectedCalDate.slice(8, 10))}日 活動 (${selDayEvs.length})` : "選擇日期";

    $("masterPane").innerHTML = `
      <div class="list-scroll">
        <div class="swipe-hint">← 左右滑動月曆可切換月份 →</div>
        <div class="calendar-card">
          <div class="cal-weekdays">
            <div class="cal-weekday">日</div><div class="cal-weekday">一</div><div class="cal-weekday">二</div>
            <div class="cal-weekday">三</div><div class="cal-weekday">四</div><div class="cal-weekday">五</div><div class="cal-weekday">六</div>
          </div>
          <div class="cal-grid">${cells}</div>
          <div class="cal-legend">
            <span><span class="dot dot-ticketed" style="display:inline-block;margin-right:4px"></span>已買飛</span>
            <span><span class="dot dot-want" style="display:inline-block;margin-right:4px"></span>我想去</span>
            <span><span class="dot dot-oshi" style="display:inline-block;margin-right:4px"></span>有推團</span>
            <span>數字＝場數</span>
          </div>
        </div>
        <div class="section-heading"><span>${esc(selLabel)}</span><span style="font-size:11.5px;font-weight:500;color:var(--on-surface-var)">已買飛／我想去自動置頂</span></div>
        ${selDayEvs.length ? selDayEvs.map((e) => renderEventCardHtml(e, false)).join("") : `<div class="empty-state">呢一日暫時未有記錄活動</div>`}
      </div>
    `;

    $("masterPane").querySelectorAll("[data-cal-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedCalDate = btn.dataset.calDate;
        renderCalendarPane();
        renderDetailPane();
      });
    });
    bindCardInteractions($("masterPane"));
    attachMonthSwipe($("masterPane").querySelector(".list-scroll"));
  }

  function renderOshiPane() {
    const evs = currentEvents();
    const counts = new Map();
    evs.forEach((ev) => {
      (ev.performers || []).forEach((p) => counts.set(p, (counts.get(p) || 0) + 1));
    });
    const sortedPerformers = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const allOshiMatches = state.oshiList.length ? evs.filter((e) => matchedOshis(e).length > 0) : [];

    $("masterPane").innerHTML = `
      <div class="list-scroll">
        <div class="detail-card hero" style="margin-bottom:12px">
          <div class="section-heading" style="margin-bottom:4px">新增我的推團／成員關鍵字</div>
          <div style="font-size:12px;color:var(--on-surface-var)">輸入簡稱即可自動高亮並篩選相關演出（例：白日夢、NOVA、Paranoia、常闇）</div>
          <div class="oshi-add-row">
            <input id="oshiInput" class="search-input" style="padding-left:12px" type="text" placeholder="輸入團體或偶像名稱" />
            <button id="addOshiBtn" class="btn btn-primary" style="white-space:nowrap">＋ 加入</button>
          </div>
        </div>

        <div class="section-heading">
          <span>追蹤緊既推團 (${state.oshiList.length})</span>
          ${
            state.oshiList.length
              ? `<button id="toggleOshiEventsBtn" class="btn ${state.showOshiSidePane && !state.oshiSideFilter ? "btn-primary" : "btn-tonal"}" style="padding:5px 11px;font-size:12px">
                  ${state.showOshiSidePane && !state.oshiSideFilter ? "✕ 收起推團場次" : `📅 查看推團場次 (${allOshiMatches.length})`}
                </button>`
              : ""
          }
        </div>
        <div class="performer-chips" style="margin-bottom:16px">
          ${
            state.oshiList.length
              ? state.oshiList
                  .map((o) => {
                    const cnt = evs.filter((ev) => `${ev.performersRaw}\n${ev.title}\n${ev.organizer}`.toLowerCase().includes(o.toLowerCase())).length;
                    return `<span class="performer-chip oshi" style="display:inline-flex;align-items:center;gap:6px">
                      <span data-open-oshi="${esc(o)}" style="cursor:pointer">★ ${esc(o)} (${cnt}場)</span>
                      <button data-remove-oshi="${esc(o)}" style="border:none;background:none;color:inherit;cursor:pointer;font-weight:700">✕</button>
                    </span>`;
                  })
                  .join("")
              : `<span style="font-size:12.5px;color:var(--on-surface-var)">暫時未加入任何推團，可以喺下面直接點 ★ 追蹤！</span>`
          }
        </div>

        <div class="section-heading">本月演出團體一覽 (${sortedPerformers.length})</div>
        ${sortedPerformers
          .map(([name, count]) => {
            const followed = state.oshiList.some((o) => name.toLowerCase().includes(o.toLowerCase()) || o.toLowerCase() === name.toLowerCase());
            return `
              <div class="performer-row ${followed ? "followed" : ""}">
                <div>
                  <div style="font-weight:700;font-size:13.5px">${esc(name)}</div>
                  <div style="font-size:11.5px;color:var(--on-surface-var)">本月有 ${count} 場演出</div>
                </div>
                <div style="display:flex;gap:4px">
                  <button class="icon-btn" data-open-oshi="${esc(name)}" title="睇場次">🔍</button>
                  <button class="icon-btn" data-toggle-oshi="${esc(name)}" title="${followed ? "取消追蹤" : "追蹤"}">${followed ? "★" : "☆"}</button>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;

    const addFn = () => {
      const val = $("oshiInput").value.trim();
      if (val && !state.oshiList.some((o) => o.toLowerCase() === val.toLowerCase())) {
        state.oshiList.push(val);
        persistUserData();
        renderAll();
      }
    };
    $("addOshiBtn").addEventListener("click", addFn);
    $("oshiInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") addFn();
    });
    const toggleBtn = $("toggleOshiEventsBtn");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        if (state.showOshiSidePane && !state.oshiSideFilter && !state.selectedEventId) {
          state.showOshiSidePane = false;
        } else {
          state.oshiSideFilter = null;
          state.selectedEventId = null;
          state.showOshiSidePane = true;
        }
        renderAll();
        updateAdaptiveLayout();
      });
    }
    $("masterPane").querySelectorAll("[data-remove-oshi]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.oshiList = state.oshiList.filter((x) => x !== btn.dataset.removeOshi);
        persistUserData();
        renderAll();
      });
    });
    $("masterPane").querySelectorAll("[data-toggle-oshi]").forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleOshi(btn.dataset.toggleOshi);
      });
    });
    $("masterPane").querySelectorAll("[data-open-oshi]").forEach((el) => {
      el.addEventListener("click", () => {
        // Stay on Oshi tab and open matching events in side/overlay panel!
        state.oshiSideFilter = el.dataset.openOshi;
        state.selectedEventId = null;
        state.showOshiSidePane = true;
        renderAll();
        updateAdaptiveLayout();
      });
    });

    // If an event is selected while on Oshi tab, renderDetailPane() handles showing the event with a back button!
    if (state.selectedEventId) {
      return;
    }

    if (state.showOshiSidePane) {
      const filterKw = state.oshiSideFilter;
      const matched = filterKw
        ? evs.filter((ev) => `${ev.performersRaw}\n${ev.title}\n${ev.organizer}`.toLowerCase().includes(filterKw.toLowerCase()))
        : allOshiMatches;
      const heading = filterKw
        ? `${filterKw} 相關場次 (${matched.length})`
        : `${state.activeTab?.name || ""} 推團相關場次 (${matched.length})`;

      $("detailPane").innerHTML = `
        <div class="detail-topbar">
          <div class="detail-topbar-left">
            <button id="backFromOshiListBtn" class="icon-btn detail-back-btn" aria-label="返回">←</button>
            <strong style="font-size:15px">${esc(heading)}</strong>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <button id="oshiSplitToggleBtn" class="detail-split-btn" title="一鍵切換半屏 / 全屏">${state.splitScreen ? "⤢ 全屏" : "◫ 半屏"}</button>
            <button id="closeDetailBtn" class="detail-close-btn" title="關閉側欄 (Esc)" aria-label="關閉">✕</button>
          </div>
        </div>
        <div class="detail-content">
          ${
            matched.length
              ? matched.map((e) => renderEventCardHtml(e, true)).join("")
              : `<div class="empty-state">本月暫時未搵到相關演出</div>`
          }
        </div>
      `;
      const clsBtn = $("closeDetailBtn");
      if (clsBtn) clsBtn.addEventListener("click", closeDetail);
      const oSplitBtn = $("oshiSplitToggleBtn");
      if (oSplitBtn) oSplitBtn.addEventListener("click", toggleSplitScreenMode);
      const backBtn = $("backFromOshiListBtn");
      if (backBtn) backBtn.addEventListener("click", closeDetail);
      bindCardInteractions($("detailPane"), false);
    } else {
      $("detailPane").innerHTML = "";
    }
  }

  function renderSavedPane() {
    const allSaved = allLoadedEvents()
      .filter((ev) => {
        const st = state.savedMap[ev.id];
        if (!st) return false;
        if (state.savedFilter === "all") return true;
        return st === state.savedFilter;
      })
      .sort((a, b) => (a.dateIso || "9999").localeCompare(b.dateIso || "9999"));

    $("masterPane").innerHTML = `
      <div class="filter-area">
        <div class="chips-row">
          <button class="chip ${state.savedFilter === "all" ? "active" : ""}" data-sf="all">全部 (${Object.keys(state.savedMap).length})</button>
          <button class="chip ${state.savedFilter === "want" ? "active" : ""}" data-sf="want">♥ 我想去</button>
          <button class="chip ${state.savedFilter === "ticketed" ? "active" : ""}" data-sf="ticketed">🎫 已買飛</button>
        </div>
      </div>
      <div class="list-scroll">
        ${
          allSaved.length
            ? allSaved.map((ev) => renderEventCardHtml(ev, true)).join("")
            : `<div class="empty-state">暫時未有收藏行程<br/><small>點擊活動卡片右上角 ♡ 可快速切換「我想去 / 已買飛」</small></div>`
        }
      </div>
    `;

    $("masterPane").querySelectorAll("[data-sf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.savedFilter = btn.dataset.sf;
        renderSavedPane();
      });
    });
    bindCardInteractions($("masterPane"));
  }

  // ---- In-App Call Guide (打CALL教學) ----
  async function ensureCallGuideLoaded(forceRefresh = false) {
    if (!state.callTabs.length || forceRefresh) {
      state.callLoading = true;
      state.callError = "";
      renderCallGuidePane();
      try {
        const res = await fetch(`/api/call_guide?mode=tabs${forceRefresh ? "&refresh=1" : ""}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        state.callTabs = data.tabs || [];
      } catch (e) {
        state.callError = `無法載入打CALL教學分頁：${e.message || "請稍後重試"}`;
        state.callLoading = false;
        renderCallGuidePane();
        return;
      }
    }
    if (!state.activeCallTab && state.callTabs.length) {
      state.activeCallTab = state.callTabs.find((t) => t.name === "MIX") || state.callTabs[0];
    }
    if (state.activeCallTab) {
      await loadCallTab(state.activeCallTab, forceRefresh);
    } else {
      state.callLoading = false;
      renderCallGuidePane();
    }
  }

  async function loadCallTab(tab, forceRefresh = false) {
    state.activeCallTab = tab;
    state.selectedCallItemId = null;
    state.callError = "";
    if (!forceRefresh && state.callDataByGid[tab.gid]) {
      renderAll();
      updateAdaptiveLayout();
      return;
    }
    state.callLoading = true;
    renderCallGuidePane();
    try {
      const url = `/api/call_guide?gid=${encodeURIComponent(tab.gid)}&name=${encodeURIComponent(tab.name)}${forceRefresh ? "&refresh=1" : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.callDataByGid[tab.gid] = data;
    } catch (e) {
      state.callError = `載入「${tab.name}」失敗：${e.message || "請稍後重試"}`;
    } finally {
      state.callLoading = false;
      renderAll();
      updateAdaptiveLayout();
    }
  }

  function toggleCallFav(itemId) {
    const idx = state.callFavIds.indexOf(itemId);
    if (idx >= 0) state.callFavIds.splice(idx, 1);
    else state.callFavIds.push(itemId);
    saveJson(STORAGE_KEYS.callFavs, state.callFavIds);
    renderCallGuidePane();
    renderCallDetailPane();
  }

  function findSelectedCallItem() {
    if (!state.selectedCallItemId || !state.activeCallTab) return null;
    const tabData = state.callDataByGid[state.activeCallTab.gid];
    if (!tabData) return null;
    for (const sec of tabData.sections || []) {
      const found = (sec.items || []).find((it) => it.id === state.selectedCallItemId);
      if (found) return { sectionName: sec.name, item: found };
    }
    return null;
  }

  function renderCallGuidePane() {
    const tab = state.activeCallTab;
    const data = tab ? state.callDataByGid[tab.gid] : null;
    const q = state.callSearch.trim().toLowerCase();

    const tabsHtml = state.callTabs
      .map(
        (t) =>
          `<button class="chip ${tab && tab.gid === t.gid ? "active" : ""}" data-call-tab="${esc(t.gid)}">${esc(t.name)}</button>`
      )
      .join("");

    let bodyHtml = "";
    if (state.callLoading && !data) {
      bodyHtml = `<div class="empty-state">正在整理「${esc(tab?.name || "打CALL教學")}」排版資料...</div>`;
    } else if (state.callError && !data) {
      bodyHtml = `<div class="empty-state">${esc(state.callError)}<br/><br/><button id="retryCallBtn" class="btn btn-tonal">重試</button></div>`;
    } else if (!data) {
      bodyHtml = `<div class="empty-state">請選擇上方分類分頁</div>`;
    } else if (data.mode === "bars") {
      const barFilters = [
        { k: "all", label: "全部" },
        { k: "MIX", label: "MIX" },
        { k: "口上", label: "口上" },
        { k: "4", label: "4小節" },
        { k: "8", label: "8小節" },
        { k: "12", label: "12小節" },
        { k: "16", label: "16小節" },
      ];
      const entries = (data.barEntries || []).filter((e) => {
        if (state.callBarFilter === "MIX" || state.callBarFilter === "口上") {
          if (e.category !== state.callBarFilter) return false;
        } else if (state.callBarFilter !== "all") {
          if (!String(e.bars).includes(state.callBarFilter)) return false;
        }
        if (q && !`${e.name} ${e.category} ${e.bars}`.toLowerCase().includes(q)) return false;
        return true;
      });
      bodyHtml = `
        <div class="chips-row" style="margin-bottom:8px">
          ${barFilters.map((f) => `<button class="chip ${state.callBarFilter === f.k ? "active" : ""}" data-bar-filter="${f.k}">${f.label}</button>`).join("")}
        </div>
        <div style="font-size:12px;color:var(--on-surface-var);margin-bottom:8px">共 ${entries.length} 項（點擊任何一項可直接跳去搜尋完整教學）</div>
        ${
          entries.length
            ? entries
                .map(
                  (e) => `
                <div class="bar-row" data-jump-call-cat="${esc(e.category)}" data-jump-call-q="${esc(e.name.split("(")[0].trim())}">
                  <div style="min-width:0">
                    <span class="pill ${e.category === "口上" ? "pill-type-bday" : "pill-type-oneman"}" style="margin-right:6px">${esc(e.category)}</span>
                    <strong style="font-size:13.5px">${esc(e.name)}</strong>
                  </div>
                  <span class="pill pill-price">${esc(e.bars)}小節</span>
                </div>
              `
                )
                .join("")
            : `<div class="empty-state">找不到符合條件的小節項目</div>`
        }
      `;
    } else if (data.mode === "guide") {
      const secs = (data.sections || []).filter((s) => {
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          (s.items || []).some((it) => `${it.title} ${it.body}`.toLowerCase().includes(q))
        );
      });
      bodyHtml = secs.length
        ? secs
            .map(
              (s) => `
              <div class="detail-card" style="margin-bottom:10px">
                <div class="section-heading">${esc(s.name)}</div>
                ${(s.items || [])
                  .map(
                    (it) => `
                  <div style="font-size:13.5px;white-space:pre-line;line-height:1.65;color:var(--on-surface)">${esc(it.body)}</div>
                  ${
                    it.links?.length
                      ? `<div class="cta-row" style="margin-top:10px">${it.links
                          .map((l) => `<a class="btn btn-tonal" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`)
                          .join("")}</div>`
                      : ""
                  }
                `
                  )
                  .join("")}
              </div>
            `
            )
            .join("")
        : `<div class="empty-state">沒有符合搜尋的入門說明</div>`;
    } else {
      let totalShown = 0;
      const secHtmls = [];
      (data.sections || []).forEach((sec) => {
        const items = (sec.items || []).filter((it) => {
          if (state.callOnlyFav && !state.callFavIds.includes(it.id)) return false;
          if (q) {
            const hay = `${sec.name}\n${it.title}\n${it.subtitle}\n${it.body}\n${it.bars || ""}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        if (!items.length) return;
        totalShown += items.length;
        secHtmls.push(`
          <div class="date-header">
            <span>${esc(sec.name)}</span>
            <span>${items.length} 條</span>
          </div>
          ${items
            .map((it) => {
              const isFav = state.callFavIds.includes(it.id);
              const isSel = state.selectedCallItemId === it.id;
              return `
                <article class="event-card ${isSel ? "selected" : ""} ${isFav ? "oshi-match" : ""}" data-call-item-id="${esc(it.id)}">
                  <div class="card-top">
                    <div class="card-meta-left">
                      ${it.bars ? `<span class="pill pill-type-oneman">${esc(it.bars)}</span>` : ""}
                      ${it.subtitle ? `<span class="pill pill-type-bday">${esc(it.subtitle)}</span>` : ""}
                      ${it.links?.length ? `<span class="pill pill-ticketed">▶ 影片/連結</span>` : ""}
                    </div>
                    <button class="save-btn" data-toggle-call-fav="${esc(it.id)}" title="收藏常用打CALL">${isFav ? "★" : "☆"}</button>
                  </div>
                  <div class="card-title">${esc(it.title)}</div>
                  <div class="call-preview-snippet">${esc(it.body)}</div>
                </article>
              `;
            })
            .join("")}
        `);
      });
      bodyHtml = totalShown
        ? secHtmls.join("")
        : `<div class="empty-state">${state.callOnlyFav ? "此分類暫未收藏常用打CALL，點擊卡片右上角 ☆ 即可收藏！" : "找不到符合條件的打CALL教學"}</div>`;
    }

    $("masterPane").innerHTML = `
      <div class="filter-area">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
          <strong style="font-size:14.5px">📣 香港地下偶像打CALL教學</strong>
          <div style="display:flex;gap:6px">
            <button id="refreshCallBtn" class="chip" title="重新同步">↻ 同步</button>
            <a class="chip" href="${esc(CALL_GUIDE_URL)}" target="_blank" rel="noopener" style="text-decoration:none">↗ 原表</a>
          </div>
        </div>
        <div class="chips-row" style="margin-bottom:8px">${tabsHtml}</div>
        <div class="search-box" style="margin-bottom:6px">
          <span class="search-icon">🔍</span>
          <input id="callSearchInput" class="search-input" type="text" placeholder="搜尋 MIX、口上、歌名、團體、羅馬音..." value="${esc(state.callSearch)}" />
          ${state.callSearch ? `<button id="clearCallSearchBtn" class="search-clear" title="清除">✕</button>` : ""}
        </div>
        ${
          data?.mode === "cards"
            ? `<div class="chips-row">
                <button class="chip ${state.callOnlyFav ? "active" : ""}" id="toggleCallOnlyFavBtn">★ 常用收藏 (${state.callFavIds.length})</button>
              </div>`
            : ""
        }
      </div>
      <div class="list-scroll">${bodyHtml}</div>
    `;

    $("masterPane").querySelectorAll("[data-call-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = state.callTabs.find((x) => x.gid === btn.dataset.callTab);
        if (t) loadCallTab(t, false);
      });
    });
    const rBtn = $("refreshCallBtn");
    if (rBtn) rBtn.addEventListener("click", () => ensureCallGuideLoaded(true));
    const retryBtn = $("retryCallBtn");
    if (retryBtn) retryBtn.addEventListener("click", () => ensureCallGuideLoaded(true));

    const sInp = $("callSearchInput");
    if (sInp) {
      sInp.addEventListener("input", (e) => {
        state.callSearch = e.target.value;
        renderCallGuidePane();
        const fresh = $("callSearchInput");
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(fresh.value.length, fresh.value.length);
        }
      });
    }
    const cBtn = $("clearCallSearchBtn");
    if (cBtn) {
      cBtn.addEventListener("click", () => {
        state.callSearch = "";
        renderCallGuidePane();
      });
    }
    const favFilterBtn = $("toggleCallOnlyFavBtn");
    if (favFilterBtn) {
      favFilterBtn.addEventListener("click", () => {
        state.callOnlyFav = !state.callOnlyFav;
        renderCallGuidePane();
      });
    }
    $("masterPane").querySelectorAll("[data-bar-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.callBarFilter = btn.dataset.barFilter;
        renderCallGuidePane();
      });
    });
    $("masterPane").querySelectorAll("[data-jump-call-cat]").forEach((row) => {
      row.addEventListener("click", () => {
        const cat = row.dataset.jumpCallCat;
        const kw = row.dataset.jumpCallQ;
        const targetTab = state.callTabs.find((t) => t.name === cat);
        if (targetTab) {
          state.callSearch = kw;
          loadCallTab(targetTab, false);
        }
      });
    });
    $("masterPane").querySelectorAll("[data-toggle-call-fav]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleCallFav(btn.dataset.toggleCallFav);
      });
    });
    $("masterPane").querySelectorAll("[data-call-item-id]").forEach((card) => {
      card.addEventListener("click", () => {
        state.selectedCallItemId = card.dataset.callItemId;
        renderCallGuidePane();
        renderCallDetailPane();
        updateAdaptiveLayout();
      });
    });
  }

  function renderCallDetailPane() {
    if (state.navTab !== "call") return;
    const found = findSelectedCallItem();
    if (!found) {
      $("detailPane").innerHTML = "";
      return;
    }
    const { sectionName, item } = found;
    const isFav = state.callFavIds.includes(item.id);

    $("detailPane").innerHTML = `
      <div class="detail-topbar">
        <div class="detail-topbar-left">
          <button id="backFromCallBtn" class="icon-btn detail-back-btn" aria-label="返回">←</button>
          <strong style="font-size:15px">📣 打CALL閱讀器</strong>
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          <div class="font-size-bar">
            <button id="callFontDown" class="font-size-btn" title="縮小字體">A-</button>
            <span style="font-size:11px;font-weight:700;padding:0 3px">${state.callFontSize}</span>
            <button id="callFontUp" class="font-size-btn" title="放大字體">A+</button>
          </div>
          <button id="callSplitToggleBtn" class="detail-split-btn" title="一鍵切換半屏 / 全屏">${state.splitScreen ? "⤢ 全屏" : "◫ 半屏"}</button>
          <button id="closeCallDetailBtn" class="detail-close-btn" title="關閉 (Esc)" aria-label="關閉">✕</button>
        </div>
      </div>
      <div class="detail-content">
        <div class="detail-card hero">
          <div class="badges-row">
            <span class="pill pill-type-oneman">${esc(state.activeCallTab?.name || "打CALL")}</span>
            <span class="pill pill-type">${esc(sectionName)}</span>
            ${item.bars ? `<span class="pill pill-oshi">${esc(item.bars)}</span>` : ""}
            ${item.subtitle ? `<span class="pill pill-type-bday">${esc(item.subtitle)}</span>` : ""}
          </div>
          <h2 class="detail-title" style="margin-bottom:4px">${esc(item.title)}</h2>
        </div>

        <div class="cta-row">
          <button id="copyCallBodyBtn" class="btn btn-primary">📋 複製打CALL文字</button>
          <button id="favCallDetailBtn" class="btn ${isFav ? "btn-want-active" : "btn-neutral"}">${isFav ? "★ 已收藏常用" : "☆ 收藏常用"}</button>
          ${(item.links || [])
            .map((l) => `<a class="btn btn-tonal" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`)
            .join("")}
        </div>

        <div class="chant-reader-box" id="chantReaderBox" style="font-size:${state.callFontSize}px">${esc(item.body)}</div>
      </div>
    `;

    $("backFromCallBtn").addEventListener("click", backFromDetail);
    $("closeCallDetailBtn").addEventListener("click", closeDetail);
    const cSplit = $("callSplitToggleBtn");
    if (cSplit) cSplit.addEventListener("click", toggleSplitScreenMode);
    $("callFontDown").addEventListener("click", () => {
      state.callFontSize = Math.max(13, state.callFontSize - 2);
      localStorage.setItem(STORAGE_KEYS.callFontSize, String(state.callFontSize));
      renderCallDetailPane();
    });
    $("callFontUp").addEventListener("click", () => {
      state.callFontSize = Math.min(28, state.callFontSize + 2);
      localStorage.setItem(STORAGE_KEYS.callFontSize, String(state.callFontSize));
      renderCallDetailPane();
    });
    $("favCallDetailBtn").addEventListener("click", () => toggleCallFav(item.id));
    $("copyCallBodyBtn").addEventListener("click", async () => {
      const btn = $("copyCallBodyBtn");
      try {
        await navigator.clipboard.writeText(`${item.title}\n\n${item.body}`);
        btn.textContent = "✅ 已複製！";
        setTimeout(() => {
          if (btn) btn.textContent = "📋 複製打CALL文字";
        }, 1800);
      } catch {}
    });
  }

  function renderDetailPane() {
    if (state.navTab === "guide") return;
    if (state.navTab === "call") {
      renderCallDetailPane();
      return;
    }
    if (state.navTab === "oshi" && !state.selectedEventId) return; // Oshi tab shows matching list unless an event is selected
    const ev = getSelectedEvent();
    if (!ev) {
      $("detailPane").innerHTML = `<div class="empty-state" style="margin-top:60px">喺左邊揀選一個活動查看詳情</div>`;
      return;
    }

    const fromOshiList = state.navTab === "oshi" && state.showOshiSidePane;

    const tIso = todayIso();
    const isPast = ev.dateIso && ev.dateIso < tIso;
    const isFutureStrike = ev.isStrikethrough && (!ev.dateIso || ev.dateIso >= tIso);
    const saved = state.savedMap[ev.id] || null;
    const tiers = ev.priceSummary?.tiers || [];

    const googleCalUrl = buildGoogleCalendarUrl(ev);

    $("detailPane").innerHTML = `
      <div class="detail-topbar">
        <div class="detail-topbar-left">
          <button id="backToListBtn" class="icon-btn detail-back-btn ${fromOshiList ? "always-show" : ""}" title="返回原頁" aria-label="返回">←</button>
          <strong style="font-size:15px">${fromOshiList ? "活動詳情（按 ← 返回場次）" : "活動詳情"}</strong>
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          <button id="detailSplitToggleBtn" class="detail-split-btn" title="一鍵切換半屏 / 全屏">${state.splitScreen ? "⤢ 全屏" : "◫ 半屏"}</button>
          <button id="closeDetailBtn" class="detail-close-btn" title="關閉活動詳情 (Esc)" aria-label="關閉">✕</button>
        </div>
      </div>
      <div class="detail-content">
        <div class="detail-card hero">
          <div class="badges-row">
            <span class="pill ${typePillClass(ev.eventType)}">${esc(ev.eventType)}</span>
            ${isPast ? `<span class="pill pill-type">已結束</span>` : ""}
            ${isFutureStrike ? `<span class="pill pill-urgent">原表劃線 / 可能取消</span>` : ""}
          </div>
          <h2 class="detail-title ${isFutureStrike ? "struck" : ""}">${esc(ev.title)}</h2>
          <div class="detail-meta-row"><span>📅</span><strong>${esc(ev.dateRaw || "日期待定")}</strong></div>
          ${ev.timeRaw ? `<div class="detail-meta-row"><span>🕒</span><span>${esc(ev.timeRaw)}</span></div>` : ""}
          ${ev.organizer ? `<div class="detail-meta-row"><span>🏢</span><span>主辦：${esc(ev.organizer.replace(/\n/g, " / "))}</span></div>` : ""}
        </div>

        ${
          ev.signupLinks.length || ev.postLinks.length
            ? `<div class="cta-row">
                ${ev.signupLinks.map((u, i) => `<a class="btn btn-primary" href="${esc(u)}" target="_blank" rel="noopener">🎟️ ${i === 0 ? "立即報名" : "報名連結 " + (i + 1)}</a>`).join("")}
                ${ev.postLinks.map((u, i) => `<a class="btn btn-tonal" href="${esc(u)}" target="_blank" rel="noopener">🔗 ${i === 0 ? "相關貼文" : "貼文連結 " + (i + 1)}</a>`).join("")}
              </div>`
            : ""
        }

        <div class="cta-row">
          <button id="btnWant" class="btn ${saved === "want" ? "btn-want-active" : "btn-neutral"}">${saved === "want" ? "♥ 已標記我想去" : "♡ 我想去"}</button>
          <button id="btnTicketed" class="btn ${saved === "ticketed" ? "btn-ticketed-active" : "btn-neutral"}">${saved === "ticketed" ? "🎫 已買飛" : "🎫 標記已買飛"}</button>
          <a class="btn btn-outline" href="${esc(googleCalUrl)}" target="_blank" rel="noopener">📅 加 Google 日曆</a>
          <button id="btnTimeTree" class="btn btn-outline">🌳 複製並開 TimeTree</button>
          <button id="btnIcs" class="btn btn-outline">⬇ 下載 .ics</button>
        </div>

        <div class="detail-card">
          <div class="section-heading"><span>🎤 演出團體（點擊可追蹤／取消推團）</span></div>
          ${
            ev.performers?.length
              ? `<div class="performer-chips">
                  ${ev.performers
                    .map((p) => {
                      const isOshi = state.oshiList.some((o) => p.toLowerCase().includes(o.toLowerCase()) || o.toLowerCase() === p.toLowerCase());
                      return `<button class="performer-chip ${isOshi ? "oshi" : ""}" data-detail-oshi="${esc(p)}">${isOshi ? "★" : "☆"} ${esc(p)}</button>`;
                    })
                    .join("")}
                </div>`
              : ""
          }
          ${ev.performersRaw ? `<div class="raw-box">${esc(ev.performersRaw)}</div>` : `<div style="font-size:13px;color:var(--on-surface-var)">未列出演出團體</div>`}
        </div>

        ${
          ev.priceRaw
            ? `<div class="detail-card">
                <div class="section-heading">
                  <span>🎫 票價及截止時間整理</span>
                  ${ev.priceSummary?.drinkNote ? `<span class="pill ${ev.priceSummary.drinkIncluded ? "pill-ticketed" : "pill-price"}">${esc(ev.priceSummary.drinkNote)}</span>` : ""}
                </div>
                ${tiers
                  .map((t) => {
                    const st = computeCutoffStatus(t.cutoffIso);
                    const exp = st === "EXPIRED";
                    let badge = "";
                    if (t.cutoffDisplay) {
                      if (st === "EXPIRED") badge = `<span class="pill pill-type">已截止 · ${esc(t.cutoffDisplay)}</span>`;
                      else if (st === "TODAY") badge = `<span class="pill pill-urgent">🔥 今日 ${esc(t.cutoffDisplay)}</span>`;
                      else if (st === "SOON") badge = `<span class="pill pill-soon">⏰ 即將 ${esc(t.cutoffDisplay)}</span>`;
                      else badge = `<span class="pill pill-type-oneman">${esc(t.cutoffDisplay)}</span>`;
                    }
                    return `
                      <div class="tier-row">
                        <div>
                          <div class="tier-label ${exp ? "expired" : ""}">${esc(t.label)}</div>
                          ${badge ? `<div style="margin-top:4px">${badge}</div>` : ""}
                        </div>
                        ${!t.isDrinkFee && t.priceText ? `<div class="tier-price ${exp ? "expired" : ""}">${esc(t.priceText)}</div>` : ""}
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
            : ""
        }

        ${
          ev.notes
            ? `<div class="detail-card hero">
                <div class="section-heading"><span>ℹ️ 備註</span></div>
                <div style="font-size:13.5px;white-space:pre-line;line-height:1.55">${esc(ev.notes)}</div>
              </div>`
            : ""
        }
      </div>
    `;

    const backBtn = $("backToListBtn");
    if (backBtn) {
      backBtn.addEventListener("click", backFromDetail);
    }
    const closeBtn = $("closeDetailBtn");
    if (closeBtn) {
      closeBtn.addEventListener("click", closeDetail);
    }
    const dSplit = $("detailSplitToggleBtn");
    if (dSplit) {
      dSplit.addEventListener("click", toggleSplitScreenMode);
    }
    $("btnWant").addEventListener("click", () => {
      setSavedStatus(ev.id, saved === "want" ? null : "want");
    });
    $("btnTicketed").addEventListener("click", () => {
      setSavedStatus(ev.id, saved === "ticketed" ? null : "ticketed");
    });
    $("btnIcs").addEventListener("click", () => downloadIcs(ev));
    $("btnTimeTree").addEventListener("click", async () => {
      const btn = $("btnTimeTree");
      const text = [
        ev.title.replace(/\n/g, " "),
        ev.dateRaw ? `📅 ${ev.dateRaw}` : "",
        ev.timeRaw ? `🕒 ${ev.timeRaw.replace(/\n/g, " / ")}` : "",
        ev.organizer ? `🏢 主辦：${ev.organizer.replace(/\n/g, " / ")}` : "",
        ev.performersRaw ? `✨ 演出：${ev.performersRaw.replace(/\n/g, " / ")}` : "",
        ev.priceRaw ? `🎫 票價：\n${ev.priceRaw}` : "",
        ev.signupLinks[0] ? `📝 報名：${ev.signupLinks[0]}` : "",
        ev.postLinks[0] ? `🔗 貼文：${ev.postLinks[0]}` : "",
        ev.notes ? `ℹ️ 備註：${ev.notes}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "✅ 已複製！開啟 TimeTree...";
      } catch {
        btn.textContent = "🌳 正在開啟 TimeTree...";
      }
      window.open("https://timetreeapp.com/calendars", "_blank", "noopener");
      setTimeout(() => {
        if (btn) btn.textContent = "🌳 複製並開 TimeTree";
      }, 2500);
    });
    $("detailPane").querySelectorAll("[data-detail-oshi]").forEach((btn) => {
      btn.addEventListener("click", () => toggleOshi(btn.dataset.detailOshi));
    });
  }

  function bindCardInteractions(container, switchToScheduleOnOpen = false) {
    container.querySelectorAll("[data-cycle-save]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.cycleSave;
        const cur = state.savedMap[id] || null;
        const next = !cur ? "want" : cur === "want" ? "ticketed" : null;
        setSavedStatus(id, next);
      });
    });

    container.querySelectorAll(".event-card[data-event-id]").forEach((card) => {
      card.addEventListener("click", () => {
        state.selectedEventId = card.dataset.eventId;
        if (switchToScheduleOnOpen) {
          state.navTab = "schedule";
          state.showOshiSidePane = false;
        }
        renderAll();
        updateAdaptiveLayout();
      });
    });
  }

  function persistUserData() {
    state.localUpdatedAt = Date.now();
    saveJson(STORAGE_KEYS.oshi, state.oshiList);
    saveJson(STORAGE_KEYS.saved, state.savedMap);
    try {
      localStorage.setItem(STORAGE_KEYS.localUpdatedAt, String(state.localUpdatedAt));
    } catch {}
    scheduleDriveAutoPush();
  }

  function toggleOshi(name) {
    const clean = name.trim();
    if (!clean) return;
    const idx = state.oshiList.findIndex((o) => o.toLowerCase() === clean.toLowerCase());
    if (idx >= 0) state.oshiList.splice(idx, 1);
    else state.oshiList.push(clean);
    persistUserData();
    renderAll();
  }

  function setSavedStatus(eventId, status) {
    if (!status) delete state.savedMap[eventId];
    else state.savedMap[eventId] = status;
    persistUserData();
    renderAll();
  }

  // ---- Google Account Drive (appDataFolder) Cross-Device Sync ----
  function normalizeStatusToCloud(st) {
    if (st === "ticketed" || st === "TICKETED") return "TICKETED";
    if (st === "want" || st === "WANT_TO_GO") return "WANT_TO_GO";
    return null;
  }

  function normalizeStatusFromCloud(st) {
    if (st === "TICKETED" || st === "ticketed") return "ticketed";
    if (st === "WANT_TO_GO" || st === "want") return "want";
    return null;
  }

  function buildSyncPayload() {
    const savedStatuses = {};
    Object.entries(state.savedMap).forEach(([k, v]) => {
      const norm = normalizeStatusToCloud(v);
      if (norm) savedStatuses[k] = norm;
    });
    return {
      version: 1,
      updatedAt: state.localUpdatedAt || Date.now(),
      oshiList: [...state.oshiList],
      savedStatuses,
    };
  }

  function applySyncPayload(remote, merge = false) {
    if (!remote || typeof remote !== "object") return;
    const remoteOshis = Array.isArray(remote.oshiList)
      ? remote.oshiList.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const remoteSaved = {};
    if (remote.savedStatuses && typeof remote.savedStatuses === "object") {
      Object.entries(remote.savedStatuses).forEach(([k, v]) => {
        const norm = normalizeStatusFromCloud(v);
        if (norm) remoteSaved[k] = norm;
      });
    }

    if (merge) {
      const mergedOshi = new Map();
      [...remoteOshis, ...state.oshiList].forEach((o) => {
        if (!mergedOshi.has(o.toLowerCase())) mergedOshi.set(o.toLowerCase(), o);
      });
      state.oshiList = Array.from(mergedOshi.values());
      state.savedMap = { ...remoteSaved, ...state.savedMap };
    } else {
      state.oshiList = remoteOshis;
      state.savedMap = remoteSaved;
    }
    state.localUpdatedAt = Math.max(state.localUpdatedAt, Number(remote.updatedAt || Date.now()));
    saveJson(STORAGE_KEYS.oshi, state.oshiList);
    saveJson(STORAGE_KEYS.saved, state.savedMap);
    try {
      localStorage.setItem(STORAGE_KEYS.localUpdatedAt, String(state.localUpdatedAt));
    } catch {}
    renderAll();
  }

  async function driveFindSyncFile(token) {
    const q = encodeURIComponent(`name='${DRIVE_SYNC_FILENAME}' and trashed=false`);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name,modifiedTime)`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error(`Drive API (${res.status})`);
    const data = await res.json();
    return (data.files && data.files[0]) || null;
  }

  async function driveReadSyncFile(token, fileId) {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`讀取雲端檔案失敗 (${res.status})`);
    return res.json();
  }

  async function driveWriteSyncFile(token, fileId, payload) {
    const jsonStr = JSON.stringify(payload);
    if (fileId) {
      const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: jsonStr,
      });
      if (!res.ok) throw new Error(`更新雲端檔案失敗 (${res.status})`);
      return res.json();
    } else {
      const boundary = "hk_idol_sync_boundary";
      const metadata = JSON.stringify({ name: DRIVE_SYNC_FILENAME, parents: ["appDataFolder"] });
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${jsonStr}\r\n` +
        `--${boundary}--`;
      const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body,
      });
      if (!res.ok) throw new Error(`建立雲端檔案失敗 (${res.status})`);
      return res.json();
    }
  }

  async function syncWithGoogleDrive(mode = "smart") {
    if (!state.googleAccessToken) return;
    state.googleSyncBusy = true;
    state.googleSyncMsg = "正在與 Google Drive 同步...";
    renderGoogleSyncArea();
    try {
      const token = state.googleAccessToken;
      const file = await driveFindSyncFile(token);
      const localPayload = buildSyncPayload();

      if (!file) {
        await driveWriteSyncFile(token, null, localPayload);
      } else {
        const remote = await driveReadSyncFile(token, file.id);
        const remoteTs = Number(remote?.updatedAt || 0);
        if (mode === "merge") {
          applySyncPayload(remote, true);
          await driveWriteSyncFile(token, file.id, buildSyncPayload());
        } else if (mode === "push" || state.localUpdatedAt > remoteTs) {
          await driveWriteSyncFile(token, file.id, localPayload);
        } else if (remoteTs > state.localUpdatedAt) {
          applySyncPayload(remote, false);
        }
      }
      const tStr = new Date().toLocaleTimeString("zh-HK", { hour: "2-digit", minute: "2-digit" });
      state.googleSyncMsg = `已同步至 Google Drive (${tStr})`;
    } catch (err) {
      state.googleSyncMsg = `同步失敗：${err.message || "請重新登入 Google 帳號"}`;
      if (String(err.message).includes("401")) {
        state.googleAccessToken = null;
      }
    } finally {
      state.googleSyncBusy = false;
      renderGoogleSyncArea();
    }
  }

  function scheduleDriveAutoPush() {
    if (!state.googleAccessToken) return;
    clearTimeout(_autoSyncTimer);
    _autoSyncTimer = setTimeout(() => syncWithGoogleDrive("push"), 1500);
  }

  function connectGoogleAccount() {
    const clientId = (state.googleClientId || "").trim();
    if (!clientId) {
      state.googleSyncMsg = "請先展開下方「進階」並貼上 Google Web Client ID。";
      renderGoogleSyncArea();
      return;
    }
    if (!window.google?.accounts?.oauth2) {
      state.googleSyncMsg = "Google 登入元件載入中，請稍候再試。";
      renderGoogleSyncArea();
      return;
    }
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      callback: async (resp) => {
        if (resp.error || !resp.access_token) {
          state.googleSyncMsg = `Google 登入取消或失敗：${resp.error || ""}`;
          renderGoogleSyncArea();
          return;
        }
        state.googleAccessToken = resp.access_token;
        try {
          const uRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
            headers: { Authorization: `Bearer ${resp.access_token}` },
          });
          if (uRes.ok) {
            const u = await uRes.json();
            if (u.email) {
              state.googleEmail = u.email;
              localStorage.setItem(STORAGE_KEYS.googleEmail, u.email);
            }
          }
        } catch {}
        await syncWithGoogleDrive("merge");
      },
    });
    client.requestAccessToken({ prompt: state.googleEmail ? "" : "select_account" });
  }

  function disconnectGoogleAccount() {
    if (state.googleAccessToken && window.google?.accounts?.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(state.googleAccessToken);
      } catch {}
    }
    state.googleAccessToken = null;
    state.googleEmail = "";
    state.googleSyncMsg = "已中斷 Google 帳號同步";
    localStorage.removeItem(STORAGE_KEYS.googleEmail);
    renderGoogleSyncArea();
  }

  function renderGoogleSyncArea() {
    const area = $("googleSyncArea");
    if (!area) return;
    const inp = $("googleClientIdInput");
    if (inp && inp.value !== state.googleClientId) inp.value = state.googleClientId;

    if (state.googleAccessToken) {
      area.innerHTML = `
        <div class="sync-status-line">
          ✅ 已連結：<strong>${esc(state.googleEmail || "Google 帳號")}</strong><br/>
          ${esc(state.googleSyncMsg || "推團與收藏紀錄會自動同步到 Google Drive")}
        </div>
        <div class="sync-btn-row">
          <button id="syncNowBtn" class="btn btn-primary" style="flex:1;padding:8px 12px;font-size:12.5px" ${state.googleSyncBusy ? "disabled" : ""}>
            ${state.googleSyncBusy ? "同步中..." : "🔄 立即同步"}
          </button>
          <button id="disconnectGoogleBtn" class="btn btn-outline" style="padding:8px 12px;font-size:12.5px">中斷連結</button>
        </div>
      `;
      $("syncNowBtn").addEventListener("click", () => syncWithGoogleDrive("smart"));
      $("disconnectGoogleBtn").addEventListener("click", disconnectGoogleAccount);
    } else {
      area.innerHTML = `
        <div class="sync-status-line">
          ${
            state.googleEmail
              ? `上次連結帳號：<strong>${esc(state.googleEmail)}</strong>（點擊重新連線以同步跨裝置日程）`
              : "連結 Google 帳號後，你的「我的推團」及「我想去／已買飛」會安全備份到你專屬的 Google Drive，支援 Z Fold 6 與電腦跨裝置同步。"
          }
          ${state.googleSyncMsg ? `<br/><span style="color:var(--primary)">${esc(state.googleSyncMsg)}</span>` : ""}
        </div>
        <div class="sync-btn-row">
          <button id="connectGoogleBtn" class="btn btn-primary" style="width:100%;padding:9px 12px;font-size:13px">
            🔗 連結 Google 帳號同步
          </button>
        </div>
      `;
      $("connectGoogleBtn").addEventListener("click", connectGoogleAccount);
    }
  }

  function buildGoogleCalendarUrl(ev) {
    const title = ev.title.replace(/\n/g, " ");
    const timeStr = ev.openTime || ev.startTime || "19:00";
    const [hh, mm] = timeStr.split(":").map((n) => parseInt(n, 10) || 0);
    let datesParam = "";
    if (ev.dateIso) {
      const [y, m, d] = ev.dateIso.split("-").map(Number);
      const start = new Date(Date.UTC(y, m - 1, d, hh - 8, mm)); // HK UTC+8 -> UTC
      const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
      const fmt = (dt) => dt.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
      datesParam = `${fmt(start)}/${fmt(end)}`;
    }
    const details = [
      ev.eventType ? `【類型】${ev.eventType}` : "",
      ev.organizer ? `【主辦】${ev.organizer}` : "",
      ev.timeRaw ? `【時間】\n${ev.timeRaw}` : "",
      ev.performersRaw ? `【演出】\n${ev.performersRaw}` : "",
      ev.priceRaw ? `【票價】\n${ev.priceRaw}` : "",
      ev.signupLinks[0] ? `【報名】${ev.signupLinks[0]}` : "",
      ev.postLinks[0] ? `【貼文】${ev.postLinks[0]}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const params = new URLSearchParams({
      action: "TEMPLATE",
      text: title,
      details,
    });
    if (datesParam) params.set("dates", datesParam);
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  function downloadIcs(ev) {
    const title = ev.title.replace(/\n/g, " ").replace(/[,;]/g, " ");
    const timeStr = ev.openTime || ev.startTime || "19:00";
    const [hh, mm] = timeStr.split(":").map((n) => parseInt(n, 10) || 0);
    const [y, m, d] = (ev.dateIso || todayIso()).split("-").map(Number);
    const start = new Date(Date.UTC(y, m - 1, d, hh - 8, mm));
    const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
    const fmt = (dt) => dt.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    const desc = [ev.performersRaw, ev.priceRaw, ev.signupLinks[0] || "", ev.postLinks[0] || ""]
      .filter(Boolean)
      .join("\\n")
      .replace(/\n/g, "\\n");

    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//HKIdolSchedule//ZH",
      "BEGIN:VEVENT",
      `UID:${ev.id}@hkidol`,
      `DTSTART:${fmt(start)}`,
      `DTEND:${fmt(end)}`,
      `SUMMARY:${title}`,
      `DESCRIPTION:${desc}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${ev.dateIso || "event"}-${ev.id}.ics`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function renderResourcesModal() {
    renderGoogleSyncArea();
    const r = state.resources;
    const links = [
      { label: "📸 Cheki miLog（Cheki 記數 App）", url: CHEKI_MILOG_URL },
      { label: "📣 香港地下偶像打CALL教學表（原表）", url: CALL_GUIDE_URL },
      { label: "📊 開啟香港地下偶像 Google 試算表", url: r.spreadsheetUrl },
      r.wikiUrl ? { label: "📖 香港アイドル Wiki（新參搵人用）", url: r.wikiUrl } : null,
      r.pastArchiveUrl ? { label: "🗂 過往日程存檔（Google Drive）", url: r.pastArchiveUrl } : null,
    ].filter(Boolean);

    $("resourceLinks").innerHTML = links
      .map((l) => `<a class="btn btn-outline" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`)
      .join("");
  }

  function renderAll() {
    updateBadges();
    if (state.navTab === "schedule") renderSchedulePane();
    else if (state.navTab === "calendar") renderCalendarPane();
    else if (state.navTab === "oshi") renderOshiPane();
    else if (state.navTab === "saved") renderSavedPane();
    else if (state.navTab === "call") renderCallGuidePane();
    else if (state.navTab === "guide") renderGuidePane();

    renderDetailPane();
    renderResourcesModal();
  }

  // Global Event Listeners
  $("monthSelect").addEventListener("change", (e) => selectMonth(e.target.value, false));
  $("prevMonthBtn").addEventListener("click", () => switchMonthByOffset(-1));
  $("nextMonthBtn").addEventListener("click", () => switchMonthByOffset(1));
  $("refreshBtn").addEventListener("click", () => {
    if (state.activeTab) selectMonth(state.activeTab.gid, true);
  });
  $("settingsBtn").addEventListener("click", () => $("settingsModal").classList.remove("hidden"));
  $("closeSettingsBtn").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
  $("settingsModal").addEventListener("click", (e) => {
    if (e.target === $("settingsModal")) $("settingsModal").classList.add("hidden");
  });

  $("closeOnboardingBtn").addEventListener("click", dismissOnboarding);
  $("dismissOnboardingBtn").addEventListener("click", dismissOnboarding);
  $("onboardingModal").addEventListener("click", (e) => {
    if (e.target === $("onboardingModal")) dismissOnboarding();
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.navTab = btn.dataset.nav;
      state.selectedEventId = null;
      state.selectedCallItemId = null;
      state.showOshiSidePane = false;
      renderAll();
      updateAdaptiveLayout();
      if (state.navTab === "call") ensureCallGuideLoaded(false);
    });
  });

  const callGuideBtn = $("callGuideBtn");
  if (callGuideBtn) {
    callGuideBtn.addEventListener("click", () => {
      state.navTab = "call";
      state.selectedEventId = null;
      state.selectedCallItemId = null;
      state.showOshiSidePane = false;
      renderAll();
      updateAdaptiveLayout();
      ensureCallGuideLoaded(false);
    });
  }

  document.querySelectorAll("#viewportSwitcher .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.viewportMode = btn.dataset.mode;
      document.querySelectorAll("#viewportSwitcher .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      updateAdaptiveLayout();
    });
  });

  const splitToggleEl = $("splitScreenToggle");
  if (splitToggleEl) {
    splitToggleEl.addEventListener("change", (e) => {
      state.splitScreen = e.target.checked;
      localStorage.setItem(STORAGE_KEYS.splitScreen, state.splitScreen ? "1" : "0");
      renderAll();
      updateAdaptiveLayout();
    });
  }

  const quickSplitBtn = $("quickSplitBtn");
  if (quickSplitBtn) {
    quickSplitBtn.addEventListener("click", toggleSplitScreenMode);
  }

  const saveClientIdBtn = $("saveClientIdBtn");
  if (saveClientIdBtn) {
    saveClientIdBtn.addEventListener("click", () => {
      const val = ($("googleClientIdInput")?.value || "").trim();
      state.googleClientId = val;
      localStorage.setItem(STORAGE_KEYS.googleClientId, val);
      state.googleSyncMsg = val ? "已儲存 Client ID，現在可按「連結 Google 帳號同步」！" : "已清除 Client ID";
      renderGoogleSyncArea();
    });
  }

  const exportSyncCodeBtn = $("exportSyncCodeBtn");
  if (exportSyncCodeBtn) {
    exportSyncCodeBtn.addEventListener("click", async () => {
      try {
        const json = JSON.stringify(buildSyncPayload());
        const b64 = btoa(unescape(encodeURIComponent(json)));
        const code = "HKIDOL1:" + b64;
        await navigator.clipboard.writeText(code);
        $("syncCodeMsg").textContent = "✅ 已複製同步碼！到另一部裝置點「匯入同步碼」貼上即可同步。";
      } catch {
        $("syncCodeMsg").textContent = "複製失敗，請允許瀏覽器剪貼簿權限。";
      }
    });
  }

  const importSyncCodeBtn = $("importSyncCodeBtn");
  if (importSyncCodeBtn) {
    importSyncCodeBtn.addEventListener("click", () => {
      const raw = window.prompt("請貼上從另一部裝置複製的同步碼（以 HKIDOL1: 開頭）：");
      if (!raw) return;
      try {
        const clean = raw.trim().replace(/^HKIDOL1:/, "");
        const json = decodeURIComponent(escape(atob(clean)));
        const parsed = JSON.parse(json);
        applySyncPayload(parsed, true);
        $("syncCodeMsg").textContent = `✅ 已成功匯入並合併 ${state.oshiList.length} 個推團與 ${Object.keys(state.savedMap).length} 筆日程！`;
      } catch {
        $("syncCodeMsg").textContent = "❌ 同步碼格式無效，請確認完整貼上。";
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("onboardingModal").classList.contains("hidden")) {
        dismissOnboarding();
      } else if (!$("settingsModal").classList.contains("hidden")) {
        $("settingsModal").classList.add("hidden");
      } else if (state.selectedCallItemId || state.selectedEventId) {
        backFromDetail();
      } else if (state.showOshiSidePane) {
        closeDetail();
      }
    }
  });

  document.querySelectorAll("#themeSwitcher .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.theme = btn.dataset.theme;
      localStorage.setItem(STORAGE_KEYS.theme, state.theme);
      applyTheme();
    });
  });

  window.addEventListener("resize", updateAdaptiveLayout);

  loadInitial();
})();
