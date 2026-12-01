const API_BASE_URL = window.location.hostname.includes('localhost')
    ? ''
    : 'https://tbr-exchange-backend.onrender.com';

document.addEventListener('DOMContentLoaded', () => {
    const cachedData = localStorage.getItem('tbr_leaderboard_data');
    if (cachedData) {
        try {
            renderLeaderboardUI(JSON.parse(cachedData));
        } catch (e) {}
    } else {
        const loader = document.getElementById('main-loader');
        if (loader) loader.style.display = 'flex';
    }

    fetchLeaderboardFresh();
});

async function fetchLeaderboardFresh() {
    const token = localStorage.getItem('token') || localStorage.getItem('authToken') || sessionStorage.getItem('token');
    if (!token) {
        window.location.href = 'signin.html';
        return;
    }

    try {
        const response = await fetch(`${API_BASE_URL}/api/leaderboard`, {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${token}` }
        });

        const result = await response.json();

        if (result.success && result.data) {
            localStorage.setItem('tbr_leaderboard_data', JSON.stringify(result.data));
            renderLeaderboardUI(result.data);
        }
    } catch (error) {
        console.error('Failed to fetch fresh leaderboard:', error);
        if (!localStorage.getItem('tbr_leaderboard_data')) {
            const loader = document.getElementById('main-loader');
            if (loader) {
                loader.innerHTML = 'Failed to load leaderboard.';
                loader.style.color = '#f6465d';
            }
        }
    }
}

function attachAvatarFallback(container) {
    const fallbackUrl = 'https://ui-avatars.com/api/?name=TR&background=181a20&color=f0b90b&bold=true';
    container.querySelectorAll('img.podium-avatar, img.table-avatar').forEach(img => {
        img.addEventListener('error', function () {
            if (this.src !== fallbackUrl) {
                this.src = fallbackUrl;
            }
        });
    });
}

function renderLeaderboardUI(data) {
    const loader = document.getElementById('main-loader');
    if (loader) loader.style.display = 'none';

    const podiumContainer = document.getElementById('podium-container');
    const tableWrapper = document.getElementById('table-wrapper');
    const tbody = document.getElementById('leaderboard-body');

    if (data.length > 0) {
        const top3 = data.slice(0, 3);
        const rest = data.slice(3);

        if (top3.length > 0 && podiumContainer) {
            podiumContainer.style.display = 'flex';
            podiumContainer.innerHTML = '';

            top3.forEach(trader => {
                const rankClass = trader.rank === 1 ? 'rank-1' : trader.rank === 2 ? 'rank-2' : 'rank-3';
                const avatarSrc = trader.avatar
                    ? (trader.avatar.startsWith('/') ? `${API_BASE_URL}${trader.avatar}` : trader.avatar)
                    : 'https://ui-avatars.com/api/?name=TR&background=181a20&color=f0b90b&bold=true';

                const topDecorator = trader.rank === 1
                    ? '<i class="fa-solid fa-crown podium-crown"></i>'
                    : `<div class="podium-number">${trader.rank}</div>`;

                podiumContainer.innerHTML += `
                    <div class="podium-profile ${rankClass}">
                        ${trader.rank !== 1 ? topDecorator : ''}
                        <div class="avatar-wrapper">
                            ${trader.rank === 1 ? topDecorator : ''}
                            <img src="${avatarSrc}" loading="lazy" class="podium-avatar">
                        </div>
                        <div class="podium-name">${trader.name}</div>
                        <div class="podium-score">${(Number(trader.volume) * 10).toLocaleString('en-US', { minimumFractionDigits: 2 })}</div>
                    </div>
                `;
            });
            attachAvatarFallback(podiumContainer);
        }

        if (rest.length > 0 && tableWrapper && tbody) {
            tableWrapper.style.display = 'block';
            tbody.innerHTML = '';

            rest.forEach(trader => {
                const avatarSrc = trader.avatar
                    ? (trader.avatar.startsWith('/') ? `${API_BASE_URL}${trader.avatar}` : trader.avatar)
                    : 'https://ui-avatars.com/api/?name=TR&background=181a20&color=f0b90b&bold=true';
                const verifiedHtml = (trader.kycStatus === 'verified' || trader.kycStatus === 'approved')
                    ? `<span class="verified-badge"><i class="fa-solid fa-check"></i></span>` : '';

                const row = document.createElement('tr');
                row.innerHTML = `
                    <td><div class="rank-circle">${trader.rank}</div></td>
                    <td>
                        <div class="trader-info-table">
                            <img src="${avatarSrc}" loading="lazy" class="table-avatar">
                            <div style="font-weight:600; color:var(--text-main); display:flex; align-items:center;">
                                ${trader.name} ${verifiedHtml}
                            </div>
                        </div>
                    </td>
                    <td class="volume-td">${(Number(trader.volume) * 10).toLocaleString('en-US', { minimumFractionDigits: 2 })} <span class="usdt-text">USDT</span></td>
                    <td style="color:var(--text-main); font-weight:500;">${trader.tradesCount}</td>
                    <td class="rate-td">${trader.completionRate}</td>
                `;
                tbody.appendChild(row);
            });
            attachAvatarFallback(tbody);
        }
    } else {
        if (podiumContainer) podiumContainer.style.display = 'none';
        if (tableWrapper) tableWrapper.style.display = 'block';
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 40px; color:var(--text-muted);">No trading data available yet.</td></tr>';
        }
    }
}