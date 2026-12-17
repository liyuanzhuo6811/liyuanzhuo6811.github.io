// ==UserScript==
// @name         VJ 团队未做题目汇总
// @namespace    http://tampermonkey.net/
// @version      1.5
// @description  汇总团队所有比赛中当前用户尚未通过的题目，支持多维度排序、拖拽、八向缩放、直连原 OJ，并显示已完成/未完成统计
// @author       You
// @match        https://vjudge.net/group/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const PANEL_ID  = 'vj-unsolved-panel';
    const STYLE_ID  = 'vj-unsolved-style';
    const STATE_KEY = 'vj-unsolved-panel-state';
    const SORT_KEY  = 'vj-unsolved-sort-mode';

    const MIN_W = 320;
    const MIN_H = 180;

    /* ---------------- 工具函数 ---------------- */

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function getLetter(index) {
        let letter = '';
        let i = index;
        while (i >= 0) {
            letter = String.fromCharCode(65 + (i % 26)) + letter;
            i = Math.floor(i / 26) - 1;
        }
        return letter;
    }

    function getOriginLink(problem) {
        const oj = (problem.oj || '').toLowerCase();
        const probNum = problem.probNum || '';
        const ojOriginal = problem.oj || '';

        if (oj === 'qoj') return `https://qoj.ac/problem/${probNum}`;
        if (oj === 'uoj' || oj === 'universaloj') return `https://uoj.ac/problem/${probNum}`;
        if (oj === '洛谷' || oj === 'luogu') return `https://www.luogu.com.cn/problem/${probNum}`;
        if (oj === 'codeforces' || oj === 'gym') {
            const match = probNum.match(/^(\d+)([A-Z]\d*)$/i);
            if (match) {
                const contestId = match[1];
                const index = match[2].toUpperCase();
                if (oj === 'gym' || contestId.length >= 6) {
                    return `https://codeforces.com/gym/${contestId}/problem/${index}`;
                }
                return `https://codeforces.com/problemset/problem/${contestId}/${index}`;
            }
        }
        if (oj === 'atcoder') {
            let contest = '';
            if (probNum.includes('_')) contest = probNum.split('_')[0];
            else {
                const m = probNum.match(/^([a-z]+\d+)[_A-Z]?/i);
                if (m) contest = m[1];
            }
            if (contest) return `https://atcoder.jp/contests/${contest}/tasks/${probNum}`;
        }
        return `https://vjudge.net/problem/${ojOriginal}-${probNum}`;
    }

    function isFallbackLink(url) {
        return /^https?:\/\/vjudge\.net\/problem\//i.test(url);
    }

    function getTextareaJson(name, doc = document) {
        const ta = doc.querySelector(`textarea[name="${name}"]`);
        if (!ta) return null;
        try {
            return JSON.parse(ta.value || ta.textContent);
        } catch (err) {
            console.error('[VJ Unsolved] JSON 解析失败：', err);
            return null;
        }
    }

    /* ---------------- 位置 + 尺寸 ---------------- */

    function defaultState() {
        const w = 560;
        const h = Math.max(280, Math.min(620, Math.round(window.innerHeight * 0.72)));
        return {
            width: w,
            height: h,
            left: Math.max(16, window.innerWidth - w - 16),
            top:  Math.max(16, window.innerHeight - h - 16)
        };
    }

    function clampState(s) {
        const width  = Math.max(MIN_W, Math.min(s.width  || MIN_W, window.innerWidth));
        const height = Math.max(MIN_H, Math.min(s.height || MIN_H, window.innerHeight));
        const maxLeft = Math.max(0, window.innerWidth  - width);
        const maxTop  = Math.max(0, window.innerHeight - height);
        const left = Math.max(0, Math.min(maxLeft, s.left || 0));
        const top  = Math.max(0, Math.min(maxTop,  s.top  || 0));
        return { width, height, left, top };
    }

    function loadState() {
        try {
            const raw = localStorage.getItem(STATE_KEY);
            if (!raw) return null;
            const s = JSON.parse(raw);
            if (s && typeof s === 'object'
                && typeof s.width === 'number'
                && typeof s.height === 'number'
                && typeof s.left === 'number'
                && typeof s.top === 'number') {
                return clampState(s);
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function saveState(state) {
        try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (e) {}
    }

    function currentState(wrapper) {
        return {
            left:   parseFloat(wrapper.style.left)   || 0,
            top:    parseFloat(wrapper.style.top)    || 0,
            width:  parseFloat(wrapper.style.width)  || MIN_W,
            height: parseFloat(wrapper.style.height) || MIN_H
        };
    }

    /* ---------------- 排序 ---------------- */

    const SORT_OPTIONS = [
        { value: 'ac',        label: '通过人数' },
        { value: 'default',   label: '比赛顺序' },
        { value: 'time-desc', label: '时间 (新→旧)' },
        { value: 'time-asc',  label: '时间 (旧→新)' },
        { value: 'ratio',     label: '通过率' },
        { value: 'title',     label: '标题' }
    ];

    function loadSortMode() {
        try {
            const v = localStorage.getItem(SORT_KEY) || 'ac';
            return SORT_OPTIONS.some(o => o.value === v) ? v : 'ac';
        } catch (e) { return 'ac'; }
    }

    function saveSortMode(mode) {
        try { localStorage.setItem(SORT_KEY, mode); } catch (e) {}
    }

    function sortItems(items, mode) {
        const arr = items.slice();
        switch (mode) {
            case 'default':
                arr.sort((a, b) =>
                    a.contestIndex - b.contestIndex || a.index - b.index);
                break;
            case 'time-desc':
                arr.sort((a, b) =>
                    b.begin - a.begin || a.index - b.index);
                break;
            case 'time-asc':
                arr.sort((a, b) =>
                    a.begin - b.begin || a.index - b.index);
                break;
            case 'ratio':
                arr.sort((a, b) => {
                    const ra = a.contestants ? a.acCount / a.contestants : 0;
                    const rb = b.contestants ? b.acCount / b.contestants : 0;
                    return rb - ra
                        || b.acCount - a.acCount
                        || b.begin - a.begin
                        || a.index - b.index;
                });
                break;
            case 'title':
                arr.sort((a, b) =>
                    a.title.localeCompare(b.title, 'zh-Hans-CN')
                    || a.index - b.index);
                break;
            case 'ac':
            default:
                arr.sort((a, b) =>
                    b.acCount - a.acCount
                    || b.begin - a.begin
                    || a.index - b.index);
        }
        return arr;
    }

    /* ---------------- 样式 ---------------- */

    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${PANEL_ID} {
                z-index: 99999;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI",
                             "Consolas", "Menlo", "Monaco", monospace;
                font-size: 13px;
                color: #d4d4d4;
                box-sizing: border-box;
                overflow: visible;
            }
            #${PANEL_ID} * { box-sizing: border-box; }

            #${PANEL_ID} .panel-inner {
                position: relative;
                width: 100%;
                height: 100%;
                display: flex;
                flex-direction: column;
                background: #1e1e2e;
                border: 1px solid #3a3a52;
                border-radius: 10px;
                overflow: hidden;
                box-shadow: 0 8px 30px rgba(0,0,0,.55),
                            0 0 0 1px rgba(79,195,247,.08);
            }

            #${PANEL_ID} .panel-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex: 0 0 auto;
                height: 44px;
                padding: 0 12px;
                background: linear-gradient(180deg, #2a2a3e 0%, #232334 100%);
                border-bottom: 1px solid #3a3a52;
                font-weight: 600;
                color: #e0e0e0;
                cursor: move;
                user-select: none;
                touch-action: none;
            }
            #${PANEL_ID} .panel-title {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                pointer-events: none;
                flex: 1 1 auto;
            }
            #${PANEL_ID} .panel-title-icon { color: #4fc3f7; font-size: 14px; flex: 0 0 auto; }
            #${PANEL_ID} .panel-title-text {
                font-size: 13px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                flex: 0 1 auto;
                min-width: 0;
            }
            #${PANEL_ID} .panel-title-count {
                padding: 1px 8px;
                border-radius: 10px;
                font-size: 11px;
                font-weight: 700;
                flex: 0 0 auto;
                font-variant-numeric: tabular-nums;
                border: 1px solid transparent;
                display: inline-flex;
                align-items: center;
                gap: 3px;
                line-height: 1.5;
            }
            #${PANEL_ID} .panel-title-count.solved {
                background: rgba(34,197,94,.14);
                color: #4ade80;
                border-color: rgba(34,197,94,.32);
            }
            #${PANEL_ID} .panel-title-count.unsolved {
                background: rgba(251,191,36,.14);
                color: #fbbf24;
                border-color: rgba(251,191,36,.32);
            }
            #${PANEL_ID} .panel-title-count .count-mark {
                font-weight: 800;
                opacity: .9;
                margin-right: 1px;
            }

            #${PANEL_ID} .panel-btn-group {
                display: flex;
                align-items: center;
                gap: 6px;
                flex: 0 0 auto;
            }
            #${PANEL_ID} .panel-btn {
                padding: 4px 10px;
                font-size: 12px;
                color: #fff;
                border: none;
                border-radius: 6px;
                cursor: pointer;
                transition: filter .15s, transform .1s, background .15s;
                font-family: inherit;
                line-height: 1.4;
                white-space: nowrap;
            }
            #${PANEL_ID} .panel-btn:hover  { filter: brightness(1.18); }
            #${PANEL_ID} .panel-btn:active { transform: scale(.94); }
            #${PANEL_ID} .panel-btn:disabled { opacity: .6; cursor: not-allowed; }
            #${PANEL_ID} .btn-refresh { background: #22c55e; }
            #${PANEL_ID} .btn-fold    { background: #3b82f6; }
            #${PANEL_ID} .btn-close   { background: #4b5563; padding: 4px 9px; }
            #${PANEL_ID} .btn-close:hover { background: #ef4444; filter: none; }

            #${PANEL_ID} .sort-select {
                background: #1e1e2e;
                color: #d4d4d4;
                border: 1px solid #3a3a52;
                border-radius: 6px;
                font-size: 11px;
                padding: 3px 4px;
                cursor: pointer;
                font-family: inherit;
                outline: none;
                max-width: 110px;
                transition: border-color .15s, box-shadow .15s;
            }
            #${PANEL_ID} .sort-select:hover {
                border-color: #4fc3f7;
                box-shadow: 0 0 0 2px rgba(79,195,247,.12);
            }
            #${PANEL_ID} .sort-select:focus { border-color: #4fc3f7; }
            #${PANEL_ID} .sort-select option {
                background: #1e1e2e;
                color: #d4d4d4;
            }

            #${PANEL_ID} .panel-body {
                flex: 1 1 auto;
                overflow-y: auto;
                overflow-x: hidden;
                padding: 6px 8px;
                scrollbar-width: thin;
                scrollbar-color: #3a3a52 transparent;
            }
            #${PANEL_ID} .panel-body::-webkit-scrollbar { width: 8px; }
            #${PANEL_ID} .panel-body::-webkit-scrollbar-track { background: transparent; }
            #${PANEL_ID} .panel-body::-webkit-scrollbar-thumb {
                background: #3a3a52;
                border-radius: 4px;
            }
            #${PANEL_ID} .panel-body::-webkit-scrollbar-thumb:hover { background: #4a4a62; }

            #${PANEL_ID} .warn {
                color: #fbbf24;
                font-size: 11px;
                padding: 6px 10px;
                margin: 4px 4px 8px;
                background: rgba(251,191,36,.08);
                border: 1px solid rgba(251,191,36,.22);
                border-radius: 6px;
                line-height: 1.5;
            }
            #${PANEL_ID} .empty {
                padding: 44px 20px;
                text-align: center;
                color: #86efac;
                font-size: 14px;
                letter-spacing: .5px;
            }

            #${PANEL_ID} .prob-row {
                display: flex;
                gap: 10px;
                align-items: flex-start;
                padding: 8px 10px;
                border-radius: 6px;
                transition: background .15s;
            }
            #${PANEL_ID} .prob-row:hover { background: rgba(79,195,247,.07); }

            #${PANEL_ID} .ac-badge {
                min-width: 44px;
                text-align: center;
                padding: 2px 8px;
                border-radius: 6px;
                color: #fff;
                font-size: 12px;
                font-weight: 700;
                flex: 0 0 auto;
                border: 1px solid rgba(255,255,255,.1);
                font-variant-numeric: tabular-nums;
                margin-top: 1px;
            }

            #${PANEL_ID} .prob-info { flex: 1 1 auto; min-width: 0; line-height: 1.4; }

            #${PANEL_ID} .prob-title-line {
                display: flex;
                align-items: baseline;
                gap: 6px;
                min-width: 0;
            }
            #${PANEL_ID} .prob-num {
                color: #9ca3af;
                font-weight: 600;
                flex: 0 0 auto;
            }
            #${PANEL_ID} .prob-link {
                color: #4fc3f7;
                text-decoration: none;
                font-weight: 500;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            #${PANEL_ID} .prob-link:hover { text-decoration: underline; }

            #${PANEL_ID} .prob-meta {
                color: #9ca3af;
                font-size: 11px;
                margin-top: 3px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                display: flex;
                align-items: center;
                gap: 6px;
            }
            #${PANEL_ID} .prob-meta .sep { color: #4b5563; }

            #${PANEL_ID} .contest-dot {
                display: inline-block;
                width: 7px;
                height: 7px;
                border-radius: 50%;
                flex: 0 0 auto;
            }

            #${PANEL_ID} .prob-action {
                flex: 0 0 auto;
                width: 28px;
                height: 28px;
                display: flex;
                align-items: center;
                justify-content: center;
                border-radius: 6px;
                color: #a78bfa;
                background: rgba(167,139,250,.10);
                border: 1px solid rgba(167,139,250,.25);
                text-decoration: none;
                font-size: 14px;
                font-weight: bold;
                line-height: 1;
                transition: all .15s;
                margin-top: 1px;
            }
            #${PANEL_ID} .prob-action:hover {
                background: rgba(167,139,250,.25);
                color: #c4b5fd;
                border-color: rgba(167,139,250,.55);
                transform: translateY(-1px);
                box-shadow: 0 3px 8px rgba(167,139,250,.25);
            }
            #${PANEL_ID} .prob-action.fallback {
                color: #9ca3af;
                background: rgba(156,163,175,.08);
                border-color: rgba(156,163,175,.20);
            }
            #${PANEL_ID} .prob-action.fallback:hover {
                color: #d1d5db;
                background: rgba(156,163,175,.20);
                border-color: rgba(156,163,175,.42);
                box-shadow: 0 3px 8px rgba(0,0,0,.25);
            }

            #${PANEL_ID} .vj-rz {
                position: absolute;
                z-index: 20;
                background: transparent;
                touch-action: none;
            }
            #${PANEL_ID}.collapsed .vj-rz { display: none; }
        `;
        document.head.appendChild(style);
    }

    /* ---------------- 拖拽 & 缩放 ---------------- */

    function setupDrag(wrapper, header) {
        let dragging = false;
        let startX = 0, startY = 0, startLeft = 0, startTop = 0;
        let pointerId = null;

        header.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button, select, input, a')) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();

            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            startLeft = parseFloat(wrapper.style.left) || 0;
            startTop  = parseFloat(wrapper.style.top)  || 0;
            pointerId = e.pointerId;

            try { header.setPointerCapture(pointerId); } catch (err) {}
            header.style.cursor = 'grabbing';
            document.body.style.userSelect = 'none';
        });

        header.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            const w = wrapper.offsetWidth;
            const h = wrapper.offsetHeight;
            const maxLeft = Math.max(0, window.innerWidth  - w);
            const maxTop  = Math.max(0, window.innerHeight - h);

            const nl = Math.max(0, Math.min(maxLeft, startLeft + dx));
            const nt = Math.max(0, Math.min(maxTop,  startTop  + dy));
            wrapper.style.left = nl + 'px';
            wrapper.style.top  = nt + 'px';
        });

        const stop = () => {
            if (!dragging) return;
            dragging = false;
            header.style.cursor = 'move';
            document.body.style.userSelect = '';
            if (pointerId !== null) {
                try { header.releasePointerCapture(pointerId); } catch (err) {}
                pointerId = null;
            }
            saveState(currentState(wrapper));
        };
        header.addEventListener('pointerup', stop);
        header.addEventListener('pointercancel', stop);
    }

    function setupResize(wrapper) {
        const dirs = [
            { d: 'n',  style: { top:    '-3px', left:  '8px', right:  '8px', height: '6px',  cursor: 'ns-resize'   } },
            { d: 's',  style: { bottom: '-3px', left:  '8px', right:  '8px', height: '6px',  cursor: 'ns-resize'   } },
            { d: 'w',  style: { left:   '-3px', top:   '8px', bottom: '8px', width:  '6px',  cursor: 'ew-resize'   } },
            { d: 'e',  style: { right:  '-3px', top:   '8px', bottom: '8px', width:  '6px',  cursor: 'ew-resize'   } },
            { d: 'nw', style: { top:    '-3px', left:  '-3px', width:  '12px', height: '12px', cursor: 'nwse-resize' } },
            { d: 'ne', style: { top:    '-3px', right: '-3px', width:  '12px', height: '12px', cursor: 'nesw-resize' } },
            { d: 'sw', style: { bottom: '-3px', left:  '-3px', width:  '12px', height: '12px', cursor: 'nesw-resize' } },
            { d: 'se', style: { bottom: '-3px', right: '-3px', width:  '12px', height: '12px', cursor: 'nwse-resize' } }
        ];

        for (const { d, style } of dirs) {
            const handle = document.createElement('div');
            handle.className = `vj-rz vj-rz-${d}`;
            Object.assign(handle.style, style);
            wrapper.appendChild(handle);

            handle.addEventListener('pointerdown', (e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();

                const rect = wrapper.getBoundingClientRect();
                if (wrapper.style.height === '' || wrapper.style.height === 'auto') {
                    wrapper.style.height = rect.height + 'px';
                }
                if (wrapper.style.width === '' || wrapper.style.width === 'auto') {
                    wrapper.style.width = rect.width + 'px';
                }

                const startX = e.clientX, startY = e.clientY;
                const startLeft   = rect.left;
                const startTop    = rect.top;
                const startWidth  = rect.width;
                const startHeight = rect.height;
                const bottomFixed = startTop + startHeight;
                const rightFixed  = startLeft + startWidth;

                try { handle.setPointerCapture(e.pointerId); } catch (err) {}
                document.body.style.userSelect = 'none';
                document.body.style.cursor = style.cursor;

                const onMove = (ev) => {
                    const dx = ev.clientX - startX;
                    const dy = ev.clientY - startY;

                    let nl = startLeft, nt = startTop;
                    let nw = startWidth, nh = startHeight;

                    if (d.includes('e')) {
                        nw = startWidth + dx;
                        if (nl + nw > window.innerWidth) nw = window.innerWidth - nl;
                        if (nw < MIN_W) nw = MIN_W;
                    }
                    if (d.includes('w')) {
                        nl = startLeft + dx;
                        if (nl < 0) nl = 0;
                        nw = rightFixed - nl;
                        if (nw < MIN_W) { nw = MIN_W; nl = rightFixed - MIN_W; }
                    }
                    if (d.includes('s')) {
                        nh = startHeight + dy;
                        if (nt + nh > window.innerHeight) nh = window.innerHeight - nt;
                        if (nh < MIN_H) nh = MIN_H;
                    }
                    if (d.includes('n')) {
                        nt = startTop + dy;
                        if (nt < 0) nt = 0;
                        nh = bottomFixed - nt;
                        if (nh < MIN_H) { nh = MIN_H; nt = bottomFixed - MIN_H; }
                    }

                    wrapper.style.left   = nl + 'px';
                    wrapper.style.top    = nt + 'px';
                    wrapper.style.width  = nw + 'px';
                    wrapper.style.height = nh + 'px';
                };

                const onUp = () => {
                    handle.removeEventListener('pointermove', onMove);
                    handle.removeEventListener('pointerup', onUp);
                    handle.removeEventListener('pointercancel', onUp);
                    try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
                    document.body.style.userSelect = '';
                    document.body.style.cursor = '';
                    saveState(currentState(wrapper));
                };

                handle.addEventListener('pointermove', onMove);
                handle.addEventListener('pointerup', onUp);
                handle.addEventListener('pointercancel', onUp);
            });
        }
    }

    window.addEventListener('resize', () => {
        const wrapper = document.getElementById(PANEL_ID);
        if (!wrapper) return;
        const c = clampState(currentState(wrapper));
        wrapper.style.left   = c.left   + 'px';
        wrapper.style.top    = c.top    + 'px';
        wrapper.style.width  = c.width  + 'px';
        wrapper.style.height = c.height + 'px';
    });

    /* ---------------- 数据获取 ---------------- */

    async function fetchContestProblems(cid) {
        const resp = await fetch(`https://vjudge.net/contest/${cid}`, { credentials: 'same-origin' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const html = await resp.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const data = getTextareaJson('dataJson', doc);
        if (!data || !Array.isArray(data.problems)) throw new Error('未找到题目数据');
        return data.problems;
    }

    async function fetchRank(cid) {
        const resp = await fetch(`https://vjudge.net/contest/rank/single/${cid}`, { credentials: 'same-origin' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return await resp.json();
    }

    async function collectUnsolved() {
        const group = getTextareaJson('dataJson');
        if (!group || !Array.isArray(group.contests)) return null;

        const myId = Number(document.querySelector('#visitor_userId')?.value || 0);
        if (!myId) throw new Error('未获取到当前用户 ID，请确认已登录');

        const contests = group.contests;
        const results = [];
        const warnings = [];

        // 统计
        let totalProblems = 0;
        let solvedProblems = 0;
        let loadedContests = 0;

        await Promise.all(contests.map(async (c, contestIndex) => {
            const [cid, title, contestants, begin] = c;
            try {
                const [problems, rank] = await Promise.all([
                    fetchContestProblems(cid),
                    fetchRank(cid)
                ]);

                const acUsers = problems.map(() => new Set());
                const myAc = problems.map(() => false);

                for (const sub of (rank.submissions || [])) {
                    if (!Array.isArray(sub)) continue;
                    const [uid, pidx, status] = sub;
                    if (status !== 1) continue;
                    if (pidx < 0 || pidx >= problems.length) continue;
                    acUsers[pidx].add(uid);
                    if (uid === myId) myAc[pidx] = true;
                }

                // 累加统计（+= 在 JS 单线程内不会被其他 await 打断）
                totalProblems  += problems.length;
                solvedProblems += myAc.filter(Boolean).length;
                loadedContests += 1;

                for (let i = 0; i < problems.length; i++) {
                    if (myAc[i]) continue;
                    const p = problems[i];
                    const num = p.num || getLetter(i);
                    results.push({
                        cid,
                        contestTitle: title,
                        contestants,
                        begin,
                        contestIndex,
                        index: i,
                        num,
                        title: p.title || p.probNum || '题目',
                        oj: p.oj || '',
                        probNum: p.probNum || '',
                        acCount: acUsers[i].size,
                        vjLink: `https://vjudge.net/contest/${cid}#problem/${num}`,
                        originLink: getOriginLink(p)
                    });
                }
            } catch (e) {
                console.warn('[VJ Unsolved] 比赛处理失败', cid, title, e);
                warnings.push(`${title}（${cid}）：${e.message}`);
            }
        }));

        const stats = {
            total: totalProblems,
            solved: solvedProblems,
            unsolved: results.length,
            contests: contests.length,
            loadedContests
        };

        return { items: results, warnings, stats };
    }

    /* ---------------- 面板构建 ---------------- */

    function createShell() {
        document.getElementById(PANEL_ID)?.remove();

        const wrapper = document.createElement('div');
        wrapper.id = PANEL_ID;

        const inner = document.createElement('div');
        inner.className = 'panel-inner';
        wrapper.appendChild(inner);

        const state = loadState() || defaultState();
        Object.assign(wrapper.style, {
            position: 'fixed',
            left:   state.left   + 'px',
            top:    state.top    + 'px',
            width:  state.width  + 'px',
            height: state.height + 'px'
        });

        document.body.appendChild(wrapper);
        return { wrapper, inner };
    }

    function mkBtn(cls, text) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `panel-btn ${cls}`;
        b.textContent = text;
        return b;
    }

    const PALETTE = ['#6366f1', '#ec4899', '#f59e0b', '#10b981',
                     '#06b6d4', '#8b5cf6', '#ef4444', '#14b8a6'];

    function colorFor(cid) {
        let h = 0;
        const s = String(cid);
        for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) & 0xffff;
        return PALETTE[h % PALETTE.length];
    }

    function acBadgeStyle(ac, total) {
        if (ac === 0) return { bg: '#374151', border: 'rgba(255,255,255,.08)' };
        const r = total ? ac / total : 0;
        if (r >= 0.6) return { bg: '#15803d', border: 'rgba(34,197,94,.4)'  };
        if (r >= 0.3) return { bg: '#b45309', border: 'rgba(245,158,11,.4)' };
        if (r >= 0.1) return { bg: '#b91c1c', border: 'rgba(239,68,68,.4)'  };
        return               { bg: '#7f1d1d', border: 'rgba(220,38,38,.4)'  };
    }

    function createRow(it) {
        const row = document.createElement('div');
        row.className = 'prob-row';

        const badge = document.createElement('span');
        const st = acBadgeStyle(it.acCount, it.contestants);
        badge.className = 'ac-badge';
        badge.textContent = String(it.acCount);
        badge.title = `通过 ${it.acCount} / 参赛 ${it.contestants || '?'}`;
        badge.style.background = st.bg;
        badge.style.borderColor = st.border;

        const info = document.createElement('div');
        info.className = 'prob-info';

        const titleLine = document.createElement('div');
        titleLine.className = 'prob-title-line';
        titleLine.innerHTML =
            `<span class="prob-num">${escapeHtml(it.num)}.</span>` +
            `<a class="prob-link" href="${it.vjLink}" target="_blank" ` +
            `title="VJudge 题面：${escapeHtml(it.title)}">` +
            `${escapeHtml(it.title)}</a>`;

        const meta = document.createElement('div');
        meta.className = 'prob-meta';
        const dotColor = colorFor(it.cid);
        meta.innerHTML =
            `<span class="contest-dot" style="background:${dotColor}"></span>` +
            `<span title="${escapeHtml(it.contestTitle)}">${escapeHtml(it.contestTitle)}</span>` +
            `<span class="sep">·</span>` +
            `<span>${escapeHtml(it.oj)} ${escapeHtml(it.probNum)}</span>`;

        info.append(titleLine, meta);

        const fallback = isFallbackLink(it.originLink);
        const action = document.createElement('a');
        action.className = 'prob-action' + (fallback ? ' fallback' : '');
        action.href = it.originLink;
        action.target = '_blank';
        action.rel = 'noopener noreferrer';
        action.textContent = '↗';
        action.title = fallback
            ? `直连不可用，跳转到 VJudge：${it.originLink}`
            : `在 ${it.oj} 打开：${it.originLink}`;

        row.append(badge, info, action);
        return row;
    }

    /**
     * 标题栏徽章：已完成 + 未完成
     */
    function buildStatBadges(stats) {
        const total = stats.total || 0;
        const solvedTip = total
            ? `已完成 ${stats.solved} / 共 ${total} 题` +
              (stats.loadedContests < stats.contests
                  ? `（部分比赛未加载，统计可能不完整）`
                  : '')
            : '暂无数据';
        const unsolvedTip = total
            ? `未完成 ${stats.unsolved} / 共 ${total} 题`
            : '暂无数据';

        const done = document.createElement('span');
        done.className = 'panel-title-count solved';
        done.title = solvedTip;
        done.innerHTML =
            `<span class="count-mark">✓</span>${stats.solved}` +
            (total ? `<span style="opacity:.55">/${total}</span>` : '');

        const todo = document.createElement('span');
        todo.className = 'panel-title-count unsolved';
        todo.title = unsolvedTip;
        todo.innerHTML =
            `<span class="count-mark">✗</span>${stats.unsolved}` +
            (total ? `<span style="opacity:.55">/${total}</span>` : '');

        return [done, todo];
    }

    function renderPanel(items, warnings, stats, onRefresh) {
        const { wrapper, inner } = createShell();

        let currentSortMode = loadSortMode();

        // ---------- Header ----------
        const header = document.createElement('div');
        header.className = 'panel-header';

        const title = document.createElement('div');
        title.className = 'panel-title';
        const icon = document.createElement('span');
        icon.className = 'panel-title-icon';
        icon.textContent = '📋';
        const textEl = document.createElement('span');
        textEl.className = 'panel-title-text';
        textEl.textContent = '题目进度';
        title.appendChild(icon);
        title.appendChild(textEl);
        for (const b of buildStatBadges(stats)) title.appendChild(b);

        const btnGroup = document.createElement('div');
        btnGroup.className = 'panel-btn-group';

        const sortSelect = document.createElement('select');
        sortSelect.className = 'sort-select';
        sortSelect.title = '排序方式';
        for (const opt of SORT_OPTIONS) {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            sortSelect.appendChild(o);
        }
        sortSelect.value = currentSortMode;

        const refreshBtn = mkBtn('btn-refresh', '刷新');
        const foldBtn    = mkBtn('btn-fold',    '折叠');
        const closeBtn   = mkBtn('btn-close',   '✕');
        btnGroup.append(sortSelect, refreshBtn, foldBtn, closeBtn);
        header.append(title, btnGroup);

        // ---------- Body ----------
        const body = document.createElement('div');
        body.className = 'panel-body';

        if (warnings.length) {
            const w = document.createElement('div');
            w.className = 'warn';
            w.textContent = '⚠ 部分比赛加载失败：' + warnings.join('；');
            body.appendChild(w);
        }

        const listContainer = document.createElement('div');
        body.appendChild(listContainer);

        function fillList() {
            listContainer.innerHTML = '';
            const sorted = sortItems(items, currentSortMode);
            if (!sorted.length) {
                const done = document.createElement('div');
                done.className = 'empty';
                if (stats.total > 0 && stats.solved >= stats.total) {
                    done.textContent = `🎉 全部 ${stats.total} 题已通过！`;
                } else if (stats.total === 0) {
                    done.textContent = '暂无题目数据';
                } else {
                    done.textContent = '🎉 所有题目都已通过！';
                }
                listContainer.appendChild(done);
                return;
            }
            const frag = document.createDocumentFragment();
            for (const it of sorted) frag.appendChild(createRow(it));
            listContainer.appendChild(frag);
        }

        fillList();

        inner.append(header, body);

        setupDrag(wrapper, header);
        setupResize(wrapper);

        // ---------- 交互 ----------
        sortSelect.addEventListener('change', () => {
            currentSortMode = sortSelect.value;
            saveSortMode(currentSortMode);
            fillList();
            body.scrollTop = 0;
        });

        let expandedHeight = wrapper.style.height;

        foldBtn.addEventListener('click', () => {
            const collapsed = wrapper.classList.toggle('collapsed');
            if (collapsed) {
                expandedHeight = wrapper.style.height;
                wrapper.style.height = 'auto';
                body.style.display = 'none';
                foldBtn.textContent = '展开';
            } else {
                wrapper.style.height = expandedHeight || (defaultState().height + 'px');
                body.style.display = 'block';
                foldBtn.textContent = '折叠';
            }
            saveState(currentState(wrapper));
        });

        closeBtn.addEventListener('click', () => wrapper.remove());

        refreshBtn.addEventListener('click', () => {
            refreshBtn.disabled = true;
            refreshBtn.textContent = '加载中';
            onRefresh();
        });
    }

    function renderLoading() {
        const { wrapper, inner } = createShell();
        wrapper.classList.add('collapsed');
        const box = document.createElement('div');
        Object.assign(box.style, {
            padding: '12px 18px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            color: '#4fc3f7'
        });
        box.innerHTML = `<span>⏳</span><span>正在汇总团队未做题目...</span>`;
        inner.appendChild(box);
    }

    function renderError(message) {
        const { wrapper, inner } = createShell();
        wrapper.classList.add('collapsed');
        const box = document.createElement('div');
        Object.assign(box.style, {
            padding: '12px 18px',
            color: '#fca5a5'
        });
        box.textContent = '❌ ' + message;
        inner.appendChild(box);
    }

    /* ---------------- 主流程 ---------------- */

    async function main() {
        injectStyles();
        renderLoading();
        try {
            const res = await collectUnsolved();
            if (res === null) {
                document.getElementById(PANEL_ID)?.remove();
                return;
            }
            renderPanel(res.items, res.warnings, res.stats, main);
        } catch (e) {
            console.error('[VJ Unsolved]', e);
            renderError(e.message);
        }
    }

    if (getTextareaJson('dataJson')) {
        main();
    } else {
        let tries = 0;
        const timer = setInterval(() => {
            if (getTextareaJson('dataJson')) {
                clearInterval(timer);
                main();
            } else if (++tries > 60) {
                clearInterval(timer);
                console.warn('[VJ Unsolved] 未找到团队 dataJson，放弃等待。');
            }
        }, 500);
    }
})();