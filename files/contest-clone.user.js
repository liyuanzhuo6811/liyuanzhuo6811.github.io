// ==UserScript==
// @name         VJ 团队比赛批量克隆工具
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  爬取当前 VJudge 团队的所有比赛题目列表，并自动批量克隆到指定目标团队（32518）
// @author       You
// @match        https://vjudge.net/group/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    /* ---------------- 目标团队与请求默认配置（来自抓包） ---------------- */

    const TARGET_GROUP_ID   = '32518';
    const TARGET_GROUP_NAME = '省选训练';
    const POST_DELAY_MS     = 600; // 每场比赛创建间隔(ms)，避免触发频率限制

    const PANEL_ID   = 'vj-clone-panel';
    const STYLE_ID   = 'vj-clone-style';
    const CLONED_KEY = `vj-cloned-contests-to-${TARGET_GROUP_ID}`;

    /* ---------------- 工具函数 ---------------- */

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function getTextareaJson(name, doc = document) {
        const ta = doc.querySelector(`textarea[name="${name}"]`);
        if (!ta) return null;
        try {
            return JSON.parse(ta.value || ta.textContent);
        } catch (err) {
            console.error('[VJ Cloner] JSON 解析失败：', err);
            return null;
        }
    }

    function loadClonedMap() {
        try {
            return JSON.parse(localStorage.getItem(CLONED_KEY) || '{}');
        } catch (e) {
            return {};
        }
    }

    function saveClonedRecord(srcCid, newCid) {
        try {
            const map = loadClonedMap();
            map[String(srcCid)] = newCid;
            localStorage.setItem(CLONED_KEY, JSON.stringify(map));
        } catch (e) {}
    }

    /* ---------------- 爬取与创建接口 ---------------- */

    async function fetchContestProblems(cid) {
        const resp = await fetch(`https://vjudge.net/contest/${cid}`, {
            credentials: 'same-origin'
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const html = await resp.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const data = getTextareaJson('dataJson', doc);
        if (!data || !Array.isArray(data.problems)) {
            throw new Error('未找到题目数据（可能需要权限）');
        }
        return data.problems;
    }

    async function createClonedContest(title, problems) {
        const payload = {
            type: 1,
            contestId: 0,
            groupId: TARGET_GROUP_ID,
            openness: 2,
            title: title,
            beginTime: Date.now() + 60 * 1000, // 设为1分钟后，确保通过新建比赛时间校验
            length: 19998000000,
            timeMachine: 1,
            problems: problems.map(p => ({
                pid: p.pid,
                oj: p.oj,
                probNum: p.probNum,
                alias: p.alias || '',
                weight: String(p.weight ?? '1')
            })),
            groups: {
                [TARGET_GROUP_ID]: TARGET_GROUP_NAME
            },
            sumTime: 1,
            penalty: 1200,
            partialScore: 0,
            oneShot: 0,
            showPeers: 0,
            clonedFrom: 0,
            participantMode: 0,
            freezeDuration: 0,
            unfreezeDuration: 0,
            enableFreeze: false,
            accessCode: '',
            rankCellMeaning: null
        };

        const resp = await fetch('https://vjudge.net/contest/edit', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest'
            },
            body: JSON.stringify(payload)
        });

        if (!resp.ok) {
            throw new Error(`HTTP ${resp.status}`);
        }

        const res = await resp.json();
        if (res.error) {
            throw new Error(res.error);
        }
        if (!res.contestId) {
            throw new Error('返回数据缺少 contestId');
        }
        return res.contestId;
    }

    /* ---------------- 样式与界面 ---------------- */

    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${PANEL_ID} {
                position: fixed;
                left: 16px;
                bottom: 16px;
                width: 460px;
                max-width: calc(100vw - 32px);
                max-height: 70vh;
                z-index: 99998;
                display: flex;
                flex-direction: column;
                background: #1e1e2e;
                color: #d4d4d4;
                border: 1px solid #3a3a52;
                border-radius: 10px;
                box-shadow: 0 8px 30px rgba(0,0,0,.55);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Consolas, monospace;
                font-size: 13px;
                overflow: hidden;
            }
            #${PANEL_ID} * { box-sizing: border-box; }
            #${PANEL_ID} .vc-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 10px 12px;
                background: linear-gradient(180deg, #2a2a3e 0%, #232334 100%);
                border-bottom: 1px solid #3a3a52;
                font-weight: 600;
            }
            #${PANEL_ID} .vc-title {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            #${PANEL_ID} .vc-btns {
                display: flex;
                align-items: center;
                gap: 6px;
                flex: 0 0 auto;
            }
            #${PANEL_ID} .vc-btn {
                padding: 4px 10px;
                border: none;
                border-radius: 6px;
                color: #fff;
                font-size: 12px;
                cursor: pointer;
                font-family: inherit;
            }
            #${PANEL_ID} .vc-btn:disabled { opacity: .55; cursor: not-allowed; }
            #${PANEL_ID} .vc-start  { background: #22c55e; }
            #${PANEL_ID} .vc-stop   { background: #ef4444; }
            #${PANEL_ID} .vc-toggle { background: #3b82f6; }
            #${PANEL_ID} .vc-close  { background: #4b5563; }

            #${PANEL_ID} .vc-subbar {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 6px 12px;
                background: #252538;
                border-bottom: 1px solid #323248;
                font-size: 12px;
                color: #9ca3af;
            }
            #${PANEL_ID} .vc-subbar a {
                color: #4fc3f7;
                text-decoration: none;
                cursor: pointer;
                margin-left: 8px;
            }
            #${PANEL_ID} .vc-subbar a:hover { text-decoration: underline; }

            #${PANEL_ID} .vc-body {
                flex: 1 1 auto;
                overflow-y: auto;
                padding: 6px 8px;
            }
            #${PANEL_ID} .vc-row {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 7px 8px;
                border-radius: 6px;
            }
            #${PANEL_ID} .vc-row:hover { background: rgba(79,195,247,.07); }
            #${PANEL_ID} .vc-name {
                flex: 1 1 auto;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                color: #e5e7eb;
            }
            #${PANEL_ID} .vc-pcount {
                flex: 0 0 auto;
                font-size: 11px;
                color: #9ca3af;
            }
            #${PANEL_ID} .vc-status {
                flex: 0 0 auto;
                font-size: 11px;
                padding: 2px 7px;
                border-radius: 5px;
                background: #2d2d42;
                color: #9ca3af;
            }
            #${PANEL_ID} .vc-status.ok {
                background: rgba(34,197,94,.16);
                color: #4ade80;
            }
            #${PANEL_ID} .vc-status.err {
                background: rgba(239,68,68,.16);
                color: #f87171;
            }
            #${PANEL_ID} .vc-status.run {
                background: rgba(59,130,246,.2);
                color: #60a5fa;
            }
            #${PANEL_ID} .vc-status a {
                color: inherit;
                text-decoration: underline;
            }
        `;
        document.head.appendChild(style);
    }

    /* ---------------- 主逻辑 ---------------- */

    async function init() {
        const group = getTextareaJson('dataJson');
        if (!group || !Array.isArray(group.contests)) return;

        injectStyles();
        document.getElementById(PANEL_ID)?.remove();

        const currentGroupId = String(group.groupId || group.id || '');
        const isSameGroup = currentGroupId === TARGET_GROUP_ID;
        const clonedMap = loadClonedMap();

        // 构建比赛列表状态
        const items = group.contests.map(c => {
            const [cid, title] = c;
            const prevNewCid = clonedMap[String(cid)];
            return {
                cid,
                title: String(title || `Contest ${cid}`),
                problems: null,
                checked: !isSameGroup && !prevNewCid,
                prevNewCid
            };
        });

        // 创建面板 DOM
        const panel = document.createElement('div');
        panel.id = PANEL_ID;

        const header = document.createElement('div');
        header.className = 'vc-header';
        header.innerHTML = `
            <div class="vc-title">
                <span>📦</span>
                <span>克隆比赛 → ${escapeHtml(TARGET_GROUP_NAME)} (${TARGET_GROUP_ID})</span>
            </div>
        `;

        const btns = document.createElement('div');
        btns.className = 'vc-btns';

        const startBtn = document.createElement('button');
        startBtn.className = 'vc-btn vc-start';
        startBtn.textContent = '拉取题目中...';
        startBtn.disabled = true;

        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'vc-btn vc-toggle';
        toggleBtn.textContent = '折叠';

        const closeBtn = document.createElement('button');
        closeBtn.className = 'vc-btn vc-close';
        closeBtn.textContent = '✕';

        btns.append(startBtn, toggleBtn, closeBtn);
        header.appendChild(btns);

        const subbar = document.createElement('div');
        subbar.className = 'vc-subbar';
        const infoText = document.createElement('span');
        infoText.textContent = isSameGroup
            ? '⚠ 当前即为目标团队，已默认取消勾选'
            : `共 ${items.length} 场比赛`;

        const selectActions = document.createElement('span');
        selectActions.innerHTML = `<a data-act="all">全选</a><a data-act="uncloned">仅未克隆</a><a data-act="none">全不选</a>`;
        subbar.append(infoText, selectActions);

        const body = document.createElement('div');
        body.className = 'vc-body';

        // 渲染列表行
        for (const it of items) {
            const row = document.createElement('div');
            row.className = 'vc-row';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = it.checked;
            cb.addEventListener('change', () => {
                it.checked = cb.checked;
            });

            const nameEl = document.createElement('span');
            nameEl.className = 'vc-name';
            nameEl.textContent = it.title;
            nameEl.title = `[${it.cid}] ${it.title}`;

            const pcountEl = document.createElement('span');
            pcountEl.className = 'vc-pcount';
            pcountEl.textContent = '...';

            const statusEl = document.createElement('span');
            statusEl.className = 'vc-status';
            if (it.prevNewCid) {
                statusEl.classList.add('ok');
                statusEl.innerHTML = `已克隆 <a href="https://vjudge.net/contest/${it.prevNewCid}" target="_blank">#${it.prevNewCid}</a>`;
            } else {
                statusEl.textContent = '待获取';
            }

            it.ui = { cb, pcountEl, statusEl };
            row.append(cb, nameEl, pcountEl, statusEl);
            body.appendChild(row);
        }

        panel.append(header, subbar, body);
        document.body.appendChild(panel);

        // 快捷选择按钮
        selectActions.addEventListener('click', (e) => {
            const act = e.target.getAttribute('data-act');
            if (!act) return;
            for (const it of items) {
                if (it.ui.cb.disabled) continue;
                if (act === 'all') it.checked = true;
                else if (act === 'none') it.checked = false;
                else if (act === 'uncloned') it.checked = !loadClonedMap()[String(it.cid)];
                it.ui.cb.checked = it.checked;
            }
        });

        toggleBtn.addEventListener('click', () => {
            const hidden = body.style.display === 'none';
            body.style.display = hidden ? 'block' : 'none';
            subbar.style.display = hidden ? 'flex' : 'none';
            toggleBtn.textContent = hidden ? '折叠' : '展开';
        });

        closeBtn.addEventListener('click', () => panel.remove());

        // 并发拉取所有比赛的题目列表
        await Promise.all(items.map(async (it) => {
            try {
                const probs = await fetchContestProblems(it.cid);
                it.problems = probs;
                it.ui.pcountEl.textContent = `${probs.length}题`;
                if (!it.prevNewCid) {
                    it.ui.statusEl.textContent = probs.length ? '就绪' : '无题目';
                }
                if (!probs.length) {
                    it.checked = false;
                    it.ui.cb.checked = false;
                    it.ui.cb.disabled = true;
                }
            } catch (err) {
                it.ui.pcountEl.textContent = '-';
                it.ui.statusEl.className = 'vc-status err';
                it.ui.statusEl.textContent = '拉取失败';
                it.ui.statusEl.title = err.message;
                it.checked = false;
                it.ui.cb.checked = false;
                it.ui.cb.disabled = true;
            }
        }));

        // 批量克隆执行逻辑
        let running = false;
        let stopFlag = false;

        startBtn.disabled = false;
        startBtn.textContent = '开始克隆';

        startBtn.addEventListener('click', async () => {
            if (running) {
                stopFlag = true;
                startBtn.disabled = true;
                startBtn.textContent = '正在停止...';
                return;
            }

            // 倒序执行（从旧到新），保证克隆后在目标团队的排序与原团队一致
            const queue = items.filter(it => it.checked && Array.isArray(it.problems) && it.problems.length > 0).reverse();
            if (!queue.length) {
                alert('没有可克隆的已选比赛！');
                return;
            }

            running = true;
            stopFlag = false;
            startBtn.className = 'vc-btn vc-stop';
            startBtn.textContent = '停止';

            let okCount = 0;
            let failCount = 0;

            for (let i = 0; i < queue.length; i++) {
                if (stopFlag) break;
                const it = queue[i];
                it.ui.statusEl.className = 'vc-status run';
                it.ui.statusEl.textContent = '克隆中...';
                infoText.textContent = `进度：${i + 1} / ${queue.length}`;

                try {
                    const newCid = await createClonedContest(it.title, it.problems);
                    saveClonedRecord(it.cid, newCid);
                    it.prevNewCid = newCid;
                    it.checked = false;
                    it.ui.cb.checked = false;
                    it.ui.statusEl.className = 'vc-status ok';
                    it.ui.statusEl.innerHTML = `成功 <a href="https://vjudge.net/contest/${newCid}" target="_blank">#${newCid}</a>`;
                    okCount++;
                } catch (err) {
                    it.ui.statusEl.className = 'vc-status err';
                    it.ui.statusEl.textContent = '失败';
                    it.ui.statusEl.title = err.message;
                    failCount++;
                    console.error(`[VJ Cloner] 克隆失败 [${it.cid}] ${it.title}:`, err);
                }

                if (i < queue.length - 1 && !stopFlag) {
                    await sleep(POST_DELAY_MS);
                }
            }

            running = false;
            startBtn.disabled = false;
            startBtn.className = 'vc-btn vc-start';
            startBtn.textContent = '开始克隆';
            infoText.textContent = `完成：成功 ${okCount}，失败 ${failCount}`;
        });
    }

    if (getTextareaJson('dataJson')) {
        init();
    } else {
        let tries = 0;
        const timer = setInterval(() => {
            if (getTextareaJson('dataJson')) {
                clearInterval(timer);
                init();
            } else if (++tries > 60) {
                clearInterval(timer);
            }
        }, 500);
    }
})();