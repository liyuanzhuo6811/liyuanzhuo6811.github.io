// ==UserScript==
// @name         VJudge 比赛快捷删除按钮
// @namespace    https://vjudge.net/
// @version      1.0
// @description  在 VJudge 比赛列表及小组比赛页面的每一行添加删除按钮
// @match        https://vjudge.net/contest*
// @match        https://vjudge.net/group/*
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    function injectDeleteButtons() {
        const rows = document.querySelectorAll('table tbody tr');

        rows.forEach((tr) => {
            if (tr.dataset.vjDeleteInjected) return;

            // 查找比赛链接以提取 contestID
            const contestLink = tr.querySelector('a[href*="/contest/"]');
            if (!contestLink) return;

            const match = contestLink.getAttribute('href').match(/\/contest\/(\d+)/);
            if (!match) return;

            const contestId = match[1];
            const contestTitle = contestLink.textContent.trim();
            tr.dataset.vjDeleteInjected = 'true';

            const tds = tr.querySelectorAll('td');
            if (tds.length === 0) return;
            const targetTd = tds[tds.length - 1];

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '删除';
            btn.className = 'btn btn-danger btn-xs btn-sm';
            btn.style.marginLeft = '8px';
            btn.style.padding = '2px 6px';
            btn.style.fontSize = '12px';
            btn.style.lineHeight = '1.4';
            btn.style.cursor = 'pointer';

            btn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();

                if (!confirm(`确定要删除比赛「${contestTitle}」(ID: ${contestId}) 吗？`)) {
                    return;
                }

                btn.disabled = true;
                btn.textContent = '删除中...';

                try {
                    const response = await fetch(`https://vjudge.net/contest/delete/${contestId}`, {
                        method: 'POST',
                        headers: {
                            'X-Requested-With': 'XMLHttpRequest'
                        },
                        credentials: 'same-origin'
                    });

                    const text = await response.text();
                    let data = {};
                    try {
                        data = JSON.parse(text);
                    } catch (_) {}

                    if (response.ok && !data.error) {
                        tr.remove();
                    } else {
                        alert(`删除失败：${data.error || `HTTP ${response.status}`}`);
                        btn.disabled = false;
                        btn.textContent = '删除';
                    }
                } catch (err) {
                    alert(`请求异常：${err.message}`);
                    btn.disabled = false;
                    btn.textContent = '删除';
                }
            });

            targetTd.appendChild(btn);
        });
    }

    // 首次执行并监听后续翻页/搜索导致的 DOM 变化
    injectDeleteButtons();
    const observer = new MutationObserver(() => {
        injectDeleteButtons();
    });
    observer.observe(document.body, { childList: true, subtree: true });
})();