const API_BASE = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? 'http://localhost:5000'
    : 'https://tbr-exchange-backend.onrender.com';
const NOTIF_CACHE_KEY = 'tbr_unified_notifs_cache_v1';

let masterNotifications = [];
let activeFilter = 'all';
let showAllExpanded = false;

function getLoggedUserIdentity() {
    let token = localStorage.getItem('token') || localStorage.getItem('jwtToken') || localStorage.getItem('authToken') || '';
    let email = localStorage.getItem('userEmail') || localStorage.getItem('email') || '';
    let userId = localStorage.getItem('userId') || localStorage.getItem('tbr_resolved_uid') || '';

    token = String(token || '').replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '').trim();
    if (token && token.split('.').length === 3) {
        try {
            let b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            while (b64.length % 4) b64 += '=';
            const payload = JSON.parse(atob(b64));
            if (payload) {
                if (!userId && (payload.id || payload._id)) userId = String(payload.id || payload._id);
                if (!email && payload.email) email = String(payload.email);
            }
        } catch (e) {}
    }
    return { token, email: String(email || '').trim(), userId: String(userId || '').trim() };
}

function formatTimeAgo(dateInput) {
    if (!dateInput) return '';
    const d = new Date(dateInput);
    const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' · ' +
           d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function getIconMarkup(type) {
    if (type === 'deposit') {
        return `<div class="n-icon-box n-icon-deposit"><i class="fa-solid fa-arrow-down"></i></div>`;
    }
    if (type === 'withdrawal') {
        return `<div class="n-icon-box n-icon-withdrawal"><i class="fa-solid fa-arrow-up"></i></div>`;
    }
    if (type === 'transfer') {
        return `<div class="n-icon-box n-icon-transfer"><i class="fa-solid fa-paper-plane"></i></div>`;
    }
    return `<div class="n-icon-box n-icon-trade"><i class="fa-solid fa-right-left"></i></div>`;
}

function renderNotificationsDOM() {
    const wrapper = document.getElementById('notifItemsWrapper');
    const footerBox = document.getElementById('seeAllFooterBox');
    const toggleBtn = document.getElementById('seeAllToggleBtn');
    const subCountText = document.getElementById('notifSubCountText');
    if (!wrapper) return;

    const filtered = masterNotifications.filter(item => {
        if (activeFilter === 'all') return true;
        if (activeFilter === 'withdrawal') return item.type === 'withdrawal' || item.type === 'transfer';
        return item.type === activeFilter;
    });

    if (filtered.length === 0) {
        wrapper.innerHTML = `
            <div style="padding:45px 20px; text-align:center; color:var(--text-muted);">
                <i class="fa-regular fa-bell-slash" style="font-size:28px; margin-bottom:10px; display:block; color:#3a4454;"></i>
                <div style="font-size:14px; font-weight:700; color:#d1d5db; margin-bottom:4px;">No notifications found</div>
                <div style="font-size:12px;">Your deposits, withdrawals, transfers, and P2P trade updates will appear here.</div>
            </div>
        `;
        if (footerBox) footerBox.style.display = 'none';
        if (subCountText) subCountText.innerText = '0 notifications';
        return;
    }

    const visibleList = showAllExpanded ? filtered : filtered.slice(0, 5);

    if (subCountText) {
        subCountText.innerText = showAllExpanded
            ? `Showing all ${filtered.length} notifications`
            : `Showing latest ${visibleList.length} of ${filtered.length} notifications`;
    }

    if (footerBox && toggleBtn) {
        if (filtered.length > 5) {
            footerBox.style.display = 'block';
            toggleBtn.innerHTML = showAllExpanded
                ? `<span>Show Latest 5 Only</span> <i class="fa-solid fa-chevron-up"></i>`
                : `<span>See All Notifications (${filtered.length})</span> <i class="fa-solid fa-chevron-down"></i>`;
        } else {
            footerBox.style.display = 'none';
        }
    }

    wrapper.innerHTML = visibleList.map(n => `
        <div class="notif-item ${n.isRead ? '' : 'unread'}" data-link="${n.link || 'dashboard.html'}">
            ${getIconMarkup(n.type)}
            <div class="n-content">
                <div class="n-top-line">
                    <span class="n-title">${n.title}</span>
                    <span class="n-time">${formatTimeAgo(n.createdAt)}</span>
                </div>
                <div class="n-desc">${n.message}</div>
            </div>
        </div>
    `).join('');

    wrapper.querySelectorAll('.notif-item').forEach(el => {
        el.addEventListener('click', () => {
            const link = el.getAttribute('data-link') || 'dashboard.html';
            window.location.href = link;
        });
    });
}

async function fetchAndBuildAllNotifications() {
    const { token, email, userId } = getLoggedUserIdentity();
    const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
    const params = new URLSearchParams();
    if (email) params.set('email', email);
    if (userId) params.set('userId', userId);
    params.set('t', Date.now());

    try {
        const [notifRes, txRes, tradesRes] = await Promise.all([
            fetch(`${API_BASE}/api/notifications?${params.toString()}`, { headers, cache: 'no-store' }).catch(() => null),
            fetch(`${API_BASE}/api/transactions?${params.toString()}`, { headers, cache: 'no-store' }).catch(() => null),
            fetch(`${API_BASE}/api/trades?${params.toString()}`, { headers, cache: 'no-store' }).catch(() => null)
        ]);

        const combinedMap = new Map();

        if (notifRes && notifRes.ok) {
            const nJson = await notifRes.json();
            const list = nJson.allNotifications || [];
            list.forEach(n => {
                combinedMap.set(`notif_${n._id}`, {
                    id: String(n._id),
                    title: n.title,
                    message: n.message,
                    type: n.type || 'info',
                    link: n.link || 'dashboard.html',
                    isRead: Boolean(n.isRead),
                    createdAt: n.createdAt || new Date().toISOString()
                });
            });
        }

        if (txRes && txRes.ok) {
            const txJson = await txRes.json();
            const txs = txJson.transactions || [];
            txs.forEach(tx => {
                if (tx.type === 'sweep' || tx.type === 'p2p_trade') return;
                const amt = Number(tx.amount || 0).toFixed(2);
                let title = 'Wallet Transaction';
                let msg = `${amt} USDT transaction completed.`;
                let nType = 'deposit';

                if (tx.type === 'deposit') {
                    title = 'Deposit Confirmed';
                    msg = `+${amt} USDT has been credited to your wallet${tx.destinationAddress ? ' from ' + tx.destinationAddress : ''}.`;
                    nType = 'deposit';
                } else if (tx.type === 'withdrawal') {
                    title = 'Withdrawal Completed';
                    msg = `-${amt} USDT was sent to ${tx.destinationAddress || 'external wallet'}.`;
                    nType = 'withdrawal';
                } else if (tx.type === 'transfer') {
                    title = 'USDT Transfer Sent';
                    msg = `You transferred ${amt} USDT to ${tx.destinationAddress || 'recipient'}.`;
                    nType = 'transfer';
                }

                combinedMap.set(`tx_${tx._id}`, {
                    id: `tx_${tx._id}`,
                    title,
                    message: msg,
                    type: nType,
                    link: 'wallet.html',
                    isRead: true,
                    createdAt: tx.createdAt || new Date().toISOString()
                });
            });
        }

        if (tradesRes && tradesRes.ok) {
            const trJson = await tradesRes.json();
            const trades = trJson.trades || [];
            const myId = trJson.currentUserId || userId || '';

            trades.forEach(tr => {
                const tNum = String(tr.tradeNumber || '00001').padStart(5, '0');
                const usdt = Number(tr.netUsdt || tr.usdtAmount || 0).toFixed(2);
                const etb = Number(tr.etbAmount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });
                const isBuyer = (myId && String(tr.buyerId) === String(myId)) ||
                                (email && tr.buyerEmail && String(tr.buyerEmail).toLowerCase() === email.toLowerCase());
                const partner = isBuyer ? (tr.sellerName || 'Seller') : (tr.buyerName || 'Buyer');
                const st = String(tr.status || 'funds_locked').toLowerCase();

                let title = `Trade #${tNum} — Funds Locked`;
                let msg = `P2P ${isBuyer ? 'Buy' : 'Sell'} order for ${usdt} USDT (${etb} ETB) with ${partner}.`;
                let isUnread = false;

                if (st === 'completed' || st === 'resolved') {
                    title = `Trade #${tNum} Completed`;
                    msg = isBuyer
                        ? `+${usdt} USDT received in your wallet from trade with ${partner}.`
                        : `You sold ${Number(tr.usdtAmount || 0).toFixed(2)} USDT (${etb} ETB) to ${partner}.`;
                } else if (st === 'payment_sent') {
                    title = `Trade #${tNum} — Payment Sent`;
                    msg = isBuyer
                        ? `You uploaded payment receipt (${etb} ETB). Waiting for ${partner} to release USDT.`
                        : `${partner} uploaded payment receipt (${etb} ETB). Please verify and release USDT!`;
                    isUnread = !isBuyer;
                } else if (st === 'disputed') {
                    title = `Trade #${tNum} — Disputed`;
                    msg = `Trade #${tNum} (${usdt} USDT) is currently under Admin dispute review.`;
                    isUnread = true;
                } else if (st === 'cancelled' || st === 'refunded') {
                    title = `Trade #${tNum} Cancelled`;
                    msg = `Order for ${usdt} USDT with ${partner} was closed/cancelled.`;
                } else {
                    isUnread = true;
                }

                combinedMap.set(`trade_${tr._id}`, {
                    id: `trade_${tr._id}`,
                    title,
                    message: msg,
                    type: 'trade',
                    link: `trades.html?tradeId=${tr._id}`,
                    isRead: !isUnread,
                    createdAt: tr.updatedAt || tr.createdAt || new Date().toISOString()
                });
            });
        }

        const sorted = Array.from(combinedMap.values()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        masterNotifications = sorted;
        try {
            sessionStorage.setItem(NOTIF_CACHE_KEY, JSON.stringify(sorted));
        } catch (e) {}
        renderNotificationsDOM();
    } catch (e) {
        if (masterNotifications.length === 0) renderNotificationsDOM();
    }
}

async function markAllNotificationsRead() {
    masterNotifications = masterNotifications.map(n => ({ ...n, isRead: true }));
    renderNotificationsDOM();
    const { token, email, userId } = getLoggedUserIdentity();
    try {
        await fetch(`${API_BASE}/api/notifications/mark-read?email=${encodeURIComponent(email)}&userId=${encodeURIComponent(userId)}`, {
            method: 'POST',
            headers: token ? { 'Authorization': `Bearer ${token}` } : {}
        });
    } catch (e) {}
}

document.addEventListener('DOMContentLoaded', () => {
    const logoImg = document.getElementById('navLogoImg');
    if (logoImg) {
        logoImg.addEventListener('error', function () {
            this.outerHTML = '<span>TBR</span>';
        });
    }

    const markAllBtn = document.getElementById('markAllReadBtn');
    if (markAllBtn) {
        markAllBtn.addEventListener('click', markAllNotificationsRead);
    }

    document.querySelectorAll('.filter-pill').forEach(btn => {
        btn.addEventListener('click', () => {
            activeFilter = btn.getAttribute('data-filter') || 'all';
            document.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            renderNotificationsDOM();
        });
    });

    const seeAllToggleBtn = document.getElementById('seeAllToggleBtn');
    if (seeAllToggleBtn) {
        seeAllToggleBtn.addEventListener('click', () => {
            showAllExpanded = !showAllExpanded;
            renderNotificationsDOM();
        });
    }

    try {
        const cached = sessionStorage.getItem(NOTIF_CACHE_KEY);
        if (cached) {
            masterNotifications = JSON.parse(cached);
            renderNotificationsDOM();
        }
    } catch (e) {}

    fetchAndBuildAllNotifications();
    markAllNotificationsRead();
    setInterval(fetchAndBuildAllNotifications, 4000);
});