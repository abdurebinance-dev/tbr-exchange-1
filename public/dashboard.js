document.addEventListener("DOMContentLoaded", () => {
    // መግቢያ (Auth) መኖሩን ማረጋገጥ
    const token = localStorage.getItem("token") || localStorage.getItem("authToken");
    if (!token) {
        window.location.replace("signin.html");
        return;
    }

    const API_BASE_URL = window.location.hostname.includes('localhost') 
        ? '' : 'https://tbr-exchange-backend.onrender.com';

    let isBalanceHidden = false;
    let actualBalance = localStorage.getItem("user_balance_val") || "0.00";
    const balanceValEl = document.getElementById('user-balance');

    function getIdentity() {
        let t = localStorage.getItem('token') || localStorage.getItem('authToken') || '';
        let email = localStorage.getItem('userEmail') || localStorage.getItem('email') || '';
        let userId = localStorage.getItem('userId') || localStorage.getItem('tbr_resolved_uid') || '';
        return { token: t.replace(/^Bearer\s+/i, '').trim(), email: email.trim(), userId: userId.trim() };
    }

    // የባላንስ መደበቂያ
    const balanceEyeBtn = document.getElementById('balance-eye-btn');
    if (balanceEyeBtn && balanceValEl) {
        balanceEyeBtn.addEventListener('click', () => {
            isBalanceHidden = !isBalanceHidden;
            if (isBalanceHidden) {
                balanceValEl.innerText = '******';
                balanceEyeBtn.classList.replace('fa-eye', 'fa-eye-slash');
            } else {
                balanceValEl.innerText = actualBalance;
                balanceEyeBtn.classList.replace('fa-eye-slash', 'fa-eye');
                if (!balanceEyeBtn.classList.contains('fa-eye')) balanceEyeBtn.classList.add('fa-eye');
            }
        });
    }

    // Profile Dropdown
    const profileBtn = document.getElementById('profile-icon-btn');
    const profileMenu = document.getElementById('profile-dropdown-menu');
    if (profileBtn && profileMenu) {
        profileBtn.addEventListener('click', (e) => { e.stopPropagation(); profileMenu.classList.toggle('active'); });
        profileMenu.addEventListener('click', (e) => e.stopPropagation());
        window.addEventListener('click', () => { if (profileMenu.classList.contains('active')) profileMenu.classList.remove('active'); });
    }

    // Sign Out
    const signOutBtn = document.getElementById('signOutBtn');
    if (signOutBtn) {
        signOutBtn.addEventListener('click', (e) => {
            e.preventDefault(); localStorage.clear(); window.location.href = 'signin.html';
        });
    }

    // 🔴 1. Dashboard UI ማስተካከያ 🔴
    function updateDashboardUI() {
        const userEmail = localStorage.getItem('userEmail') || localStorage.getItem('email') || 'User';
        const kycStatus = (localStorage.getItem('kycStatus') || 'not_submitted').toLowerCase();
        const isVerified = (kycStatus === 'verified' || kycStatus === 'approved' || kycStatus === 'true');
        const emailPrefix = userEmail.includes('@') ? userEmail.split('@')[0] : userEmail;

        let storedName = localStorage.getItem('kycFullName') || localStorage.getItem('fullName') || localStorage.getItem('userName') || '';
        let rawName = (isVerified && storedName) ? storedName : emailPrefix;
        
        ['firstName', 'fullName', 'kycFullName', 'userName', 'name'].forEach(k => {
            const val = (localStorage.getItem(k) || '').trim().toLowerCase();
            if (val === 'yimam') localStorage.removeItem(k);
        });

        const firstWord = (isVerified ? rawName.split(/\s+/)[0] : emailPrefix).toUpperCase();

        const hour = new Date().getHours();
        let timeGreeting = hour < 12 ? "MORNING" : hour < 17 ? "AFTERNOON" : "EVENING";

        const greetingEl = document.getElementById('userGreeting');
        if (greetingEl) greetingEl.innerHTML = `${timeGreeting}, <span class="user-name" style="color: #fff; font-weight: 600;">${firstWord}</span>`;

        const menuUserName = document.getElementById('menuUserName');
        if (menuUserName) menuUserName.innerText = rawName.toUpperCase();
        const menuUserEmail = document.getElementById('menuUserEmail');
        if (menuUserEmail) menuUserEmail.innerText = userEmail;

        const badgeEl = document.getElementById('headerKycBadge');
        if (badgeEl) {
            badgeEl.className = 'nav-kyc-badge';
            if (kycStatus === 'not_submitted' || kycStatus === 'unverified') {
                badgeEl.classList.add('unverified'); badgeEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Unverified`;
            } else if (kycStatus === 'pending' || kycStatus === 'under_review') {
                badgeEl.classList.add('pending'); badgeEl.innerHTML = `<i class="fa-solid fa-clock"></i> Under Review`;
            } else if (isVerified) {
                badgeEl.classList.add('approved'); badgeEl.innerHTML = `<i class="fa-solid fa-circle-check"></i> Verified`;
            } else {
                badgeEl.classList.add('unverified'); badgeEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Unverified`;
            }
        }
    }

    // 🔴 2. ዳታ ከባክኤንድ ማምጣት (Profile & Balance) 🔴
    async function syncWithServer() {
        try {
            const { token, email, userId } = getIdentity();
            if (!token) return;

            const params = new URLSearchParams();
            if (email) params.set('email', email);
            if (userId) params.set('userId', userId);
            
            const res = await fetch(`${API_BASE_URL}/api/user/profile?${params.toString()}`, { 
                headers: { 'Authorization': `Bearer ${token}` }
            });
            
            if (res.ok) {
                const data = await res.json(); 
                const userObj = data.user || data.data || data;
                if (userObj) {
                    if (userObj._id) localStorage.setItem('userId', String(userObj._id));
                    if (userObj.email) localStorage.setItem('userEmail', userObj.email);
                    if (userObj.fullName || userObj.name) {
                        localStorage.setItem('userName', userObj.fullName || userObj.name);
                        localStorage.setItem('kycFullName', userObj.fullName || userObj.name);
                    }
                    if (userObj.kycStatus) localStorage.setItem('kycStatus', userObj.kycStatus);
                    if (userObj.bscAddress) localStorage.setItem('user_bsc_address', userObj.bscAddress);
                    
                    if (userObj.balance !== undefined && userObj.balance !== null) {
                        actualBalance = Number(userObj.balance).toFixed(2);
                        localStorage.setItem("user_balance_val", actualBalance); 
                        if (!isBalanceHidden && balanceValEl) balanceValEl.innerText = actualBalance;
                    }
                }
            }
        } catch (e) { console.error('Profile sync error:', e); }
        updateDashboardUI(); 
    }

    // 🔴 3. የተቆለፈ (On Market) ባላንስ ማምጣት 🔴
    async function fetchMyAdsBalance() {
        try {
            const { token, email, userId } = getIdentity();
            if(!token) return;

            const params = new URLSearchParams();
            if (email) params.set('email', email);
            if (userId) params.set('userId', userId);

            const res = await fetch(`${API_BASE_URL}/api/ads/my?${params.toString()}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            
            if (res.ok) {
                const json = await res.json();
                let totalLocked = 0;
                
                if (json.success && json.ads) {
                    json.ads.forEach(ad => {
                        if (ad.tradeType === 'sell' && ad.status === 'active') totalLocked += Number(ad.totalAmount);
                    });
                }

                const onMarketContainer = document.getElementById('on-market-container');
                const onMarketPlaceholder = document.getElementById('on-market-placeholder');
                const displayLocked = document.getElementById('display-locked-balance');

                if (totalLocked > 0) {
                    if(displayLocked) displayLocked.innerText = `${totalLocked.toFixed(2)} USDT`;
                    if(onMarketContainer) onMarketContainer.style.display = 'flex';
                    if(onMarketPlaceholder) onMarketPlaceholder.style.display = 'none';
                } else {
                    if(onMarketContainer) onMarketContainer.style.display = 'none';
                    if(onMarketPlaceholder) onMarketPlaceholder.style.display = 'block';
                }
            }
        } catch (error) { console.error("Ads balance error:", error); }
    }

    // 🔴 4. የገበያ (Market) ዋጋ ማምጣት 🔴
    async function loadLiveMarketRates() {
        try {
            const res = await fetch(`${API_BASE_URL}/api/ads`);
            if (res.ok) {
                const json = await res.json();
                if (json.success && json.ads && json.ads.length > 0) {
                    let totalRate = 0, count = 0, bestBuy = 0, bestSell = 999999; 
                    
                    json.ads.forEach(ad => {
                        if (ad.status === 'active') {
                            totalRate += ad.price; count++;
                            if (ad.tradeType === 'sell' && ad.price < bestSell) bestSell = ad.price;
                            else if (ad.tradeType === 'buy' && ad.price > bestBuy) bestBuy = ad.price;
                        }
                    });

                    if (count > 0) {
                        const liveVal = document.getElementById('liveRateValue');
                        if(liveVal) liveVal.innerText = `${(totalRate / count).toFixed(2)}`;
                    }
                    const bBuy = document.getElementById('bestBuyValue');
                    const bSell = document.getElementById('bestSellValue');
                    if (bestBuy > 0 && bBuy) bBuy.innerText = `${bestBuy.toFixed(2)} ETB`;
                    if (bestSell < 999999 && bSell) bSell.innerText = `${bestSell.toFixed(2)} ETB`;
                }
            }
        } catch(e) { console.error("Market rate error:", e); }
    }

    // 🔴 5. Active Trade Alert Banner 🔴
    function createBannerIfMissing() {
        let banner = document.getElementById('dashboardActiveTradeBanner');
        if (banner) return banner;
        banner = document.createElement('a');
        banner.id = 'dashboardActiveTradeBanner';
        banner.className = 'active-trade-alert-banner';
        banner.href = 'trades.html';
        banner.innerHTML = `<div class="atb-left"><span class="atb-pulse-dot"></span><span id="dashboardActiveTradeText">1 trade awaiting you for action</span></div><div class="atb-right"><span id="dashboardActiveTradeNum">Open Trade</span><i class="fa-solid fa-arrow-right" style="font-size: 11px;"></i></div>`;
        const mainContainer = document.querySelector('.container');
        if (mainContainer) mainContainer.prepend(banner);
        return banner;
    }

    async function checkActiveTradesForUser() {
        const { token, email, userId } = getIdentity();
        if (!token) return;
        try {
            const params = new URLSearchParams();
            if (email) params.set('email', email);
            if (userId) params.set('userId', userId);

            const res = await fetch(`${API_BASE_URL}/api/user/active-trades?${params.toString()}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (res.ok) {
                const json = await res.json();
                const banner = createBannerIfMissing();
                if (json.success && json.count > 0 && json.latestTrade) {
                    const trade = json.latestTrade;
                    const tradeNum = String(trade.tradeNumber || '00001').padStart(5, '0');
                    const isBuyer = json.currentUserId && String(trade.buyerId) === String(json.currentUserId);
                    
                    document.getElementById('dashboardActiveTradeText').innerText = json.count === 1 ? `1 trade awaiting you (${isBuyer ? 'Buyer' : 'Seller'}) — Click to action` : `${json.count} trades awaiting you — Click to view`;
                    document.getElementById('dashboardActiveTradeNum').innerText = `Trade #${tradeNum}`;
                    banner.href = `trades.html?tradeId=${trade._id}`;
                    banner.style.display = 'flex';
                } else {
                    banner.style.display = 'none';
                }
            }
        } catch (e) {}
    }

    // ዳታዎችን የማምጣት ትዕዛዝ
    if (!isBalanceHidden && balanceValEl) balanceValEl.innerText = actualBalance;
    updateDashboardUI();
    syncWithServer();
    fetchMyAdsBalance();
    loadLiveMarketRates();
    checkActiveTradesForUser();
});

(function initZeroSecondBalanceEngine() {
    let isSyncing = false;

    function paintBalancesInstantly(availBal, lockedBal) {
        const numAvail = Number(availBal || 0);
        const numLocked = Number(lockedBal || 0);

        localStorage.setItem('balance', numAvail.toFixed(2));
        localStorage.setItem('lockedBalance', numLocked.toFixed(2));
        localStorage.setItem('tbr_live_bal_sync', JSON.stringify({
            balance: numAvail,
            lockedBalance: numLocked,
            ts: Date.now()
        }));

        try {
            const u = JSON.parse(localStorage.getItem('user') || '{}');
            u.balance = numAvail;
            u.availableBalance = numAvail;
            u.lockedBalance = numLocked;
            u.onMarket = numLocked;
            localStorage.setItem('user', JSON.stringify(u));
        } catch (e) {}

        if (localStorage.getItem('hideBalance') === 'true') return;

        const fmtAvail = numAvail.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const fmtLocked = numLocked.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        const balIds = ['totalBalance', 'userBalance', 'availableBalance', 'balanceAmount', 'mainBalance', 'walletBalance'];
        balIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                if (el.innerHTML.includes('<span') && el.innerHTML.includes('USDT')) {
                    const spanHtml = el.querySelector('span') ? el.querySelector('span').outerHTML : '<span style="font-size:0.55em; color:#f0b90b;">USDT</span>';
                    el.innerHTML = `${fmtAvail} ${spanHtml}`;
                } else {
                    el.textContent = fmtAvail;
                }
            }
        });

        const lockIds = ['onMarketBalance', 'lockedBalance', 'marketBalance', 'onMarket', 'lockedAmount'];
        lockIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.textContent = el.textContent.includes('USDT') ? `${fmtLocked} USDT` : fmtLocked;
            }
        });
    }

    try {
        const cachedUser = JSON.parse(localStorage.getItem('user') || '{}');
        const initAvail = cachedUser.balance !== undefined ? cachedUser.balance : localStorage.getItem('balance');
        const initLocked = cachedUser.lockedBalance !== undefined ? cachedUser.lockedBalance : localStorage.getItem('lockedBalance');
        if (initAvail !== null && initAvail !== undefined) {
            paintBalancesInstantly(initAvail, initLocked || 0);
        }
    } catch (e) {}

    async function fetchAndSyncNow() {
        if (isSyncing) return;
        const token = localStorage.getItem('token') || localStorage.getItem('authToken') || sessionStorage.getItem('token');
        if (!token) return;

        isSyncing = true;
        try {
            const res = await fetch(`/api/user/profile?t=${Date.now()}`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'token': token,
                    'Cache-Control': 'no-cache, no-store, must-revalidate'
                }
            });
            if (res.ok) {
                const data = await res.json();
                if (data && data.success) {
                    const u = data.user || data;
                    paintBalancesInstantly(u.balance, u.lockedBalance !== undefined ? u.lockedBalance : u.onMarket);
                }
            }
        } catch (e) {
        } finally {
            isSyncing = false;
        }
    }

    const originalFetch = window.fetch;
    window.fetch = async function(...args) {
        const response = await originalFetch.apply(this, args);
        try {
            const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url ? args[0].url : '');
            if (/\/api\/(ads|trades|transfer|withdraw|check-deposits|user)/.test(url)) {
                const clone = response.clone();
                clone.json().then(data => {
                    if (data && data.success) {
                        if (data.balance !== undefined) {
                            const currentLocked = localStorage.getItem('lockedBalance') || 0;
                            paintBalancesInstantly(data.balance, data.lockedBalance !== undefined ? data.lockedBalance : currentLocked);
                        }
                        fetchAndSyncNow();
                    }
                }).catch(() => {});
            }
        } catch (e) {}
        return response;
    };

    window.addEventListener('storage', (e) => {
        if (e.key === 'tbr_live_bal_sync' && e.newValue) {
            try {
                const parsed = JSON.parse(e.newValue);
                paintBalancesInstantly(parsed.balance, parsed.lockedBalance);
            } catch (err) {}
        }
    });

    fetchAndSyncNow();
    setInterval(() => {
        if (!document.hidden) fetchAndSyncNow();
    }, 1000);

    window.addEventListener('focus', fetchAndSyncNow);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) fetchAndSyncNow();
    });
})();

// 🔴 6. Real-Time Notification Badge, Pop-up & Sound Alert 🔴
(function initDashboardNotifications() {
    const API_BASE = window.location.hostname.includes('localhost')
        ? ''
        : 'https://tbr-exchange-backend.onrender.com';

    let seenToastIds = new Set(JSON.parse(localStorage.getItem('tbr_seen_toast_ids') || '[]'));
    let initialLoadDone = false;
    let lastUnreadCount = -1;
    let audioCtx = null;

    function unlockAudio() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume();
        } catch (e) {}
    }
    ['click', 'touchstart', 'keydown'].forEach(ev => {
        document.addEventListener(ev, unlockAudio, { once: true, passive: true });
    });

    function playNotificationSound() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume();

            const now = audioCtx.currentTime;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, now);
            osc.frequency.setValueAtTime(1174.66, now + 0.12);

            gain.gain.setValueAtTime(0.001, now);
            gain.gain.exponentialRampToValueAtTime(0.25, now + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + 0.48);
        } catch (e) {}
    }

    function getNotifIcon(type) {
        if (type === 'deposit') return '<i class="fa-solid fa-arrow-down" style="color:#0ecb81;"></i>';
        if (type === 'withdrawal') return '<i class="fa-solid fa-arrow-up" style="color:#f6465d;"></i>';
        if (type === 'transfer') return '<i class="fa-solid fa-paper-plane" style="color:#3b82f6;"></i>';
        if (type === 'trade') return '<i class="fa-solid fa-right-left" style="color:#f0b90b;"></i>';
        return '<i class="fa-solid fa-bell" style="color:#f0b90b;"></i>';
    }

    // 1. ደወሉ (Bell) ላይ ቀይ ቁጥር (Badge) መለጠፍ
    function attachBellBadge() {
        const bellLink = document.getElementById('navbarBellLink') || document.querySelector('a[href*="notifications"]');
        if (!bellLink) return;
        bellLink.style.position = 'relative';
        bellLink.style.display = 'inline-flex';
        bellLink.style.alignItems = 'center';

        if (!bellLink.querySelector('.tbr-bell-badge')) {
            const badge = document.createElement('span');
            badge.className = 'tbr-bell-badge';
            badge.innerText = '0';
            bellLink.appendChild(badge);
        }
    }

    function updateBadgeCount(count) {
        attachBellBadge();
        document.querySelectorAll('.tbr-bell-badge').forEach(b => {
            if (count > 0) {
                b.innerText = count > 99 ? '99+' : String(count);
                b.style.display = 'inline-flex';
            } else {
                b.style.display = 'none';
            }
        });
    }

    // 2. Pop-up ማውጣት እና ድምፅ ማሰማት
    function showNotificationPopup(notif) {
        let container = document.getElementById('tbrCompactToastContainer');
        if (!container) {
            container = document.createElement('div');
            container.id = 'tbrCompactToastContainer';
            document.body.appendChild(container);
        }

        const toast = document.createElement('div');
        toast.className = 'tbr-compact-toast';
        toast.addEventListener('click', () => {
            window.location.href = notif.link || 'notifications.html';
        });
        toast.innerHTML = `
            <div class="tbr-toast-icon">${getNotifIcon(notif.type)}</div>
            <div style="flex:1; min-width:0;">
                <div class="tbr-toast-title">${notif.title}</div>
                <div class="tbr-toast-msg">${notif.message}</div>
            </div>
        `;
        container.appendChild(toast);
        playNotificationSound();

        setTimeout(() => {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 260);
        }, 5500);
    }

    // 3. በየ 4 ሰከንዱ አዲስ Notification መኖሩን መፈተሽ
    async function checkNotificationsLive() {
        try {
            const token = (localStorage.getItem('token') || localStorage.getItem('authToken') || '').replace(/^Bearer\s+/i, '').trim();
            if (!token) return;

            const email = (localStorage.getItem('userEmail') || localStorage.getItem('email') || '').trim();
            const userId = (localStorage.getItem('userId') || '').trim();
            const params = new URLSearchParams();
            if (email) params.set('email', email);
            if (userId) params.set('userId', userId);
            params.set('t', Date.now());

            const res = await fetch(`${API_BASE}/api/notifications?${params.toString()}`, {
                headers: { 'Authorization': `Bearer ${token}` },
                cache: 'no-store'
            });
            if (!res.ok) return;

            const json = await res.json();
            if (!json || !json.success) return;

            const unreadCount = Number(json.unreadCount || 0);
            const allList = json.allNotifications || [];

            updateBadgeCount(unreadCount);

            if (allList.length > 0) {
                const newest = allList[0];
                const newestId = String(newest._id);
                if (!seenToastIds.has(newestId)) {
                    if (initialLoadDone && !newest.isRead) {
                        showNotificationPopup(newest);
                    }
                    allList.slice(0, 20).forEach(n => seenToastIds.add(String(n._id)));
                    localStorage.setItem('tbr_seen_toast_ids', JSON.stringify([...seenToastIds].slice(-50)));
                }
            } else if (initialLoadDone && lastUnreadCount >= 0 && unreadCount > lastUnreadCount) {
                playNotificationSound();
            }

            lastUnreadCount = unreadCount;
            initialLoadDone = true;
        } catch (e) {}
    }

    attachBellBadge();
    checkNotificationsLive();
    setInterval(checkNotificationsLive, 4000);
})();