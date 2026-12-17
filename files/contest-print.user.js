// ==UserScript==
// @name         VJ 比赛题目 AI 题意与题解导出工具
// @namespace    http://tampermonkey.net/
// @version      2.3
// @description  在 VJudge 比赛页面自动提取题目、获取 AC 代码快照与 QOJ 最短解、提取题面（支持文字/PDF），支持 OpenAI 兼容格式（含 DeepSeek 联网搜索）与 Gemini 原生 API 生成简明题意与简短题解，支持单题独立生成与整场批量导出，并整理为适合打印的 HTML
// @author       You
// @match        https://vjudge.net/contest/*
// @require      https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js
// @require      https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      vjudge.net
// @connect      cdn.vjudge.net.cn
// @connect      qoj.ac
// @connect      generativelanguage.googleapis.com
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const PANEL_ID = 'vj-problems-panel';
    const POLL_INTERVAL = 500;
    const POLL_MAX = 60;
    const SNAPSHOT_POLL_INTERVAL = 2500;
    const SNAPSHOT_POLL_MAX = 14;
    const MAX_STATUS_PAGES = 3;
    const QOJ_MAX_PAGES = 5;

    const STORAGE_KEYS = {
        provider: 'vj_ai_provider',
        apiKey: 'vj_ai_api_key',
        model: 'vj_ai_model',
        baseUrl: 'vj_ai_base_url',
        deepseekWebSearch: 'vj_ai_deepseek_web_search'
    };

    const PROVIDER_DEFAULTS = {
        openai: {
            model: 'gpt-4o',
            baseUrl: 'https://api.openai.com/v1'
        },
        gemini: {
            model: 'gemini-2.5-flash',
            baseUrl: 'https://generativelanguage.googleapis.com'
        }
    };

    // ==================== 基础工具函数 ====================

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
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

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        const chunkSize = 0x8000;
        let binary = '';
        for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
    }

    function gmRequest(options) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: options.method || 'GET',
                url: options.url,
                headers: options.headers || {},
                data: options.data,
                responseType: options.responseType || 'text',
                timeout: options.timeout || 120000,
                onload: res => resolve(res),
                onerror: err => reject(new Error(`网络请求失败: ${options.url} (${err.error || 'unknown'})`)),
                ontimeout: () => reject(new Error(`请求超时: ${options.url}`))
            });
        });
    }

    function parseContestData() {
        const textarea = document.querySelector('textarea[name="dataJson"]');
        if (!textarea) return null;
        const raw = textarea.value || textarea.textContent;
        if (!raw) return null;
        try {
            const data = JSON.parse(raw);
            if (Array.isArray(data.problems) && data.problems.length) {
                return data;
            }
            return null;
        } catch (err) {
            console.error('[VJ AI Exporter] JSON 解析失败：', err);
            return null;
        }
    }

    function getOriginLink(problem) {
        const oj = (problem.oj || '').toLowerCase();
        const probNum = problem.probNum || '';
        const ojOriginal = problem.oj || '';

        if (oj === 'qoj') return `https://qoj.ac/problem/${probNum}`;
        if (oj === 'uoj') return `https://uoj.ac/problem/${probNum}`;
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
            if (probNum.includes('_')) {
                contest = probNum.split('_')[0];
            } else {
                const m = probNum.match(/^([a-z]+\d+)[_A-Z]?/i);
                if (m) contest = m[1];
            }
            if (contest) return `https://atcoder.jp/contests/${contest}/tasks/${probNum}`;
        }
        return `https://vjudge.net/problem/${ojOriginal}-${probNum}`;
    }

    function isSearchSupportedOj(problem) {
        const oj = (problem.oj || '').toLowerCase();
        return oj === '洛谷' || oj === 'luogu' || oj === 'atcoder' || oj === 'codeforces';
    }

    function isDeepSeekConfig(config) {
        return config.provider === 'openai' &&
            (/deepseek/i.test(config.model || '') || /api\.deepseek\.com/i.test(config.baseUrl || ''));
    }

    function generateCopyText(problems) {
        return problems.map((p, i) => {
            const letter = p.num || getLetter(i);
            const title = p.title || p.probNum || '题目';
            const link = getOriginLink(p);
            return `## ${letter}. [${title}](${link})`;
        }).join('\n');
    }

    // ==================== 1. 获取 AC 提交代码（VJudge / QOJ 最短解） ====================

    async function fetchAcStatusPage(oj, probNum, start) {
        const url = `https://vjudge.net/status/data?draw=1&start=${start}&length=20&un=&OJId=${encodeURIComponent(oj)}&probNum=${encodeURIComponent(probNum)}&res=AC&language=&onlyFollowee=false&_=${Date.now()}`;
        console.log('[VJ AI Exporter] 请求 AC 提交列表:', url);
        const resp = await fetch(url, {
            credentials: 'include',
            headers: {
                'Accept': 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest'
            },
            referrer: 'https://vjudge.net/status',
            method: 'GET',
            mode: 'cors'
        });
        if (!resp.ok) {
            throw new Error(`查询提交列表失败 (HTTP ${resp.status})`);
        }
        const json = await resp.json();
        const rows = Array.isArray(json.data) ? json.data : [];
        return rows.filter(r => r.statusType === 0 || /^accepted$/i.test(r.status || ''));
    }

    async function tryFetchCodeForRun(runInfo) {
        const runId = runInfo.runId;

        // 第一步：POST /solution/data/<runId>
        console.log(`[VJ AI Exporter] POST /solution/data/${runId}`);
        const step1Resp = await fetch(`https://vjudge.net/solution/data/${runId}`, {
            credentials: 'include',
            headers: {
                'Accept': '*/*',
                'X-Requested-With': 'XMLHttpRequest'
            },
            referrer: 'https://vjudge.net/status',
            method: 'POST',
            mode: 'cors'
        });

        const step1Text = await step1Resp.text();
        if (step1Text) {
            try {
                const json1 = JSON.parse(step1Text);
                if (json1.code && typeof json1.code === 'string' && json1.code.trim()) {
                    console.log(`[VJ AI Exporter] #${runId} 直接返回文本代码`);
                    return {
                        type: 'text',
                        code: json1.code,
                        runId,
                        author: json1.author || runInfo.userName || '',
                        language: json1.language || runInfo.language || '',
                        source: 'vjudge'
                    };
                }
                if (json1.codeAccessInfo) {
                    console.log(`[VJ AI Exporter] #${runId} 无权查看:`, json1.codeAccessInfo);
                    return null;
                }
            } catch (_) {
                // 非 JSON，继续走 snapshot
            }
        }

        // 第二步：轮询 GET /solution/snapshot/<runId>
        for (let attempt = 0; attempt < SNAPSHOT_POLL_MAX; attempt++) {
            console.log(`[VJ AI Exporter] GET /solution/snapshot/${runId} (第 ${attempt + 1} 次)`);
            const snapResp = await fetch(`https://vjudge.net/solution/snapshot/${runId}`, {
                credentials: 'include',
                headers: {
                    'Accept': 'image/avif,image/jxl,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5'
                },
                referrer: 'https://vjudge.net/status',
                method: 'GET',
                mode: 'cors'
            });

            const contentType = (snapResp.headers.get('content-type') || '').toLowerCase();
            const buf = await snapResp.arrayBuffer();
            const byteLen = buf ? buf.byteLength : 0;

            if (byteLen === 0 || snapResp.status === 204) {
                await sleep(SNAPSHOT_POLL_INTERVAL);
                continue;
            }

            if (contentType.startsWith('image/')) {
                console.log(`[VJ AI Exporter] #${runId} 获取图片快照成功 (${contentType}, ${byteLen} bytes)`);
                return {
                    type: 'image',
                    mimeType: contentType.split(';')[0].trim(),
                    base64: arrayBufferToBase64(buf),
                    runId,
                    author: runInfo.userName || '',
                    language: runInfo.language || '',
                    source: 'vjudge'
                };
            }

            const decoded = new TextDecoder('utf-8').decode(buf).trim();
            if (!decoded) {
                await sleep(SNAPSHOT_POLL_INTERVAL);
                continue;
            }
            if (decoded.startsWith('{')) {
                try {
                    const errJson = JSON.parse(decoded);
                    if (errJson.codeAccessInfo || errJson.error) {
                        console.log(`[VJ AI Exporter] #${runId} 快照拒绝访问:`, errJson.codeAccessInfo || errJson.error);
                        return null;
                    }
                } catch (_) {
                    return null;
                }
            }
            return null;
        }

        return null;
    }

    async function fetchAcCode(problem, onProgress) {
        let triedCount = 0;

        for (let page = 0; page < MAX_STATUS_PAGES; page++) {
            const start = page * 20;
            onProgress(`获取 AC 提交列表 (第 ${page + 1} 页)...`);
            const acRows = await fetchAcStatusPage(problem.oj, problem.probNum, start);

            if (acRows.length === 0) break;

            for (const row of acRows) {
                triedCount++;
                onProgress(`尝试获取代码快照 #${row.runId} (${row.userName || '未知用户'})...`);
                const result = await tryFetchCodeForRun(row);
                if (result) {
                    return result;
                }
            }
        }

        throw new Error(`未找到可访问的 AC 代码（共尝试 ${triedCount} 条 AC 记录）`);
    }

    // ---- QOJ 最短解获取 ----

    async function fetchQojStatisticsPage(probNum, page) {
        const baseUrl = `https://qoj.ac/problem/${encodeURIComponent(probNum)}/statistics`;
        const url = page > 1 ? `${baseUrl}?page=${page}` : baseUrl;
        const res = await gmRequest({
            method: 'GET',
            url,
            headers: {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh;q=0.9,zh-TW;q=0.8,zh-HK;q=0.7,en-US;q=0.6,en;q=0.5',
                'Referer': baseUrl,
                'Cookie': 'submissions-sort-by-code-length='
            },
            responseType: 'text'
        });
        if (res.status < 200 || res.status >= 300 || !res.responseText) {
            throw new Error(`QOJ 统计页请求失败 (HTTP ${res.status})`);
        }
        return res.responseText;
    }

    async function fetchQojSubmissionCode(subId, probNum) {
        const url = `https://qoj.ac/submission/${encodeURIComponent(subId)}`;
        const res = await gmRequest({
            method: 'GET',
            url,
            headers: {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh;q=0.9,zh-TW;q=0.8,zh-HK;q=0.7,en-US;q=0.6,en;q=0.5',
                'Referer': `https://qoj.ac/problem/${encodeURIComponent(probNum)}/statistics`
            },
            responseType: 'text'
        });
        if (res.status < 200 || res.status >= 300 || !res.responseText) {
            return null;
        }
        const doc = new DOMParser().parseFromString(res.responseText, 'text/html');
        const codeEl = doc.querySelector('.uoj-submission-code pre code') || doc.querySelector('.uoj-submission-code pre');
        const code = codeEl ? codeEl.textContent : '';
        if (!code || !code.trim()) {
            return null;
        }
        return code.trim();
    }

    async function fetchQojShortestCode(problem, onProgress) {
        const probNum = problem.probNum;
        if (!probNum) {
            throw new Error('缺少 QOJ 题号');
        }

        let triedCount = 0;
        for (let page = 1; page <= QOJ_MAX_PAGES; page++) {
            onProgress(`获取 QOJ 最短解列表 (第 ${page} 页)...`);
            const html = await fetchQojStatisticsPage(probNum, page);
            const doc = new DOMParser().parseFromString(html, 'text/html');

            // 如果请求页码超出总页数，QOJ 会停留在最后一页，此时 active 页码小于请求的 page
            const activePageEl = doc.querySelector('ul.pagination li.page-item.active a.page-link, ul.pagination li.active a');
            const activePage = activePageEl ? parseInt(activePageEl.textContent.trim(), 10) : 1;
            if (page > 1 && (!Number.isFinite(activePage) || activePage < page)) {
                break;
            }

            const rows = Array.from(doc.querySelectorAll('table tbody tr'));
            if (rows.length === 0) {
                break;
            }

            for (const tr of rows) {
                if (tr.querySelector('.glyphicon-lock')) {
                    continue;
                }
                const subLink = tr.querySelector('a[href*="/submission/"]');
                if (!subLink) continue;
                const match = (subLink.getAttribute('href') || '').match(/\/submission\/(\d+)/);
                if (!match) continue;

                const subId = match[1];
                const tds = tr.querySelectorAll('td');
                const author = tr.querySelector('.uoj-username')?.textContent?.trim() || '';
                const language = tds[6]?.textContent?.trim() || '';
                const fileSize = tds[7]?.textContent?.trim() || '';

                triedCount++;
                onProgress(`获取 QOJ 最短提交 #${subId} (${fileSize || '未知大小'})...`);
                const code = await fetchQojSubmissionCode(subId, probNum);
                if (code) {
                    return {
                        type: 'text',
                        code,
                        runId: subId,
                        author,
                        language,
                        fileSize,
                        source: 'qoj-shortest'
                    };
                }
            }

            const hasNext = Array.from(doc.querySelectorAll('ul.pagination a.page-link')).some(a => {
                const href = a.getAttribute('href') || '';
                return href.includes(`page=${page + 1}`);
            });
            if (!hasNext) {
                break;
            }
        }

        throw new Error(`未找到可访问的 QOJ 最短 AC 代码（共尝试 ${triedCount} 条未锁定记录）`);
    }

    // ==================== 2. 获取题面（文字或 PDF） ====================

    function selectDescriptionKey(problem) {
        const enabled = new Set(problem.enabledDescKeys || []);
        const briefs = Array.isArray(problem.descBriefs) ? problem.descBriefs : [];
        const filterEnabled = b => enabled.size === 0 || enabled.has(b.key);

        const zhOfficial = briefs.find(b => b.lang === 'zh' && b.official && filterEnabled(b));
        if (zhOfficial) return zhOfficial.key;

        const zhAny = briefs.find(b => b.lang === 'zh' && filterEnabled(b));
        if (zhAny) return zhAny.key;

        const mainOfficial = briefs.find(b => b.mainOfficial && filterEnabled(b));
        if (mainOfficial) return mainOfficial.key;

        if (problem.enabledDescKeys && problem.enabledDescKeys.length > 0) {
            return problem.enabledDescKeys[0];
        }
        if (briefs.length > 0) {
            return briefs[0].key;
        }
        return null;
    }

    function htmlToCleanText(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('.katex-html').forEach(el => el.remove());

        doc.querySelectorAll('table').forEach(table => {
            const rows = Array.from(table.querySelectorAll('tr')).map(tr =>
                Array.from(tr.querySelectorAll('th, td'))
                    .map(cell => cell.textContent.replace(/\s+/g, ' ').trim())
                    .join(' | ')
            );
            const pre = doc.createElement('div');
            pre.textContent = '\n' + rows.join('\n') + '\n';
            table.replaceWith(pre);
        });

        doc.querySelectorAll('pre').forEach(pre => {
            pre.textContent = '\n```\n' + pre.textContent.trim() + '\n```\n';
        });

        doc.querySelectorAll('h1, h2, h3, h4, p, li, div, br').forEach(el => {
            if (el.tagName === 'BR') {
                el.replaceWith('\n');
            } else if (el.tagName === 'LI') {
                el.prepend(doc.createTextNode('- '));
                el.append(doc.createTextNode('\n'));
            } else if (/^H[1-4]$/.test(el.tagName)) {
                el.prepend(doc.createTextNode('\n### '));
                el.append(doc.createTextNode('\n'));
            } else {
                el.append(doc.createTextNode('\n'));
            }
        });

        return doc.body.textContent
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function extractPdfUrlFromString(str, allowHref = false) {
        if (!str) return null;
        const normalized = str.replace(/CDN_BASE_URL/g, 'https://cdn.vjudge.net.cn');
        const tagMatch = normalized.match(/\[pdf:(https?:\/\/[^\]\s]+)\]/i);
        if (tagMatch) return tagMatch[1];
        if (allowHref) {
            const hrefMatch = normalized.match(/<a[^>]+href=['"](https?:\/\/[^'"]+)['"][^>]*>\s*PDF\s*<\/a>/i);
            if (hrefMatch) return hrefMatch[1];
        }
        return null;
    }

    function sanitizeArrayPrototype(proto) {
        if (!proto) return;
        for (const key of Object.keys(proto)) {
            const desc = Object.getOwnPropertyDescriptor(proto, key);
            if (desc && desc.configurable) {
                Object.defineProperty(proto, key, {
                    ...desc,
                    enumerable: false
                });
            }
        }
    }

    async function extractPdfText(arrayBuffer) {
        const lib = (typeof pdfjsLib !== 'undefined' ? pdfjsLib : window.pdfjsLib);
        if (!lib || !lib.getDocument) {
            throw new Error('pdfjsLib 未加载，无法解析 PDF 文本');
        }
        sanitizeArrayPrototype(Array.prototype);
        if (typeof window !== 'undefined' && window.Array && window.Array.prototype !== Array.prototype) {
            sanitizeArrayPrototype(window.Array.prototype);
        }
        if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
            lib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
        }
        const loadingTask = lib.getDocument({
            data: new Uint8Array(arrayBuffer),
            disableWorker: true
        });
        const pdf = await loadingTask.promise;
        const pageTexts = [];
        for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const tc = await page.getTextContent();
            let lastY = null;
            let lines = [];
            let curLine = '';
            for (const item of tc.items) {
                const str = item.str || '';
                const y = item.transform ? item.transform[5] : null;
                if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) {
                    if (curLine.trim()) lines.push(curLine.trim());
                    curLine = str;
                } else {
                    curLine += (curLine && str && !curLine.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
                }
                if (item.hasEOL) {
                    if (curLine.trim()) lines.push(curLine.trim());
                    curLine = '';
                }
                if (y !== null) lastY = y;
            }
            if (curLine.trim()) lines.push(curLine.trim());
            pageTexts.push(lines.join('\n'));
        }
        return pageTexts.join('\n\n').trim();
    }

    async function downloadPdfAsBase64(pdfUrl, needText = false) {
        const res = await gmRequest({
            method: 'GET',
            url: pdfUrl,
            headers: {
                'Accept': '*/*',
                'Referer': 'https://vjudge.net/'
            },
            responseType: 'arraybuffer'
        });
        if (res.status < 200 || res.status >= 300 || !res.response || res.response.byteLength === 0) {
            throw new Error(`PDF 下载失败 (HTTP ${res.status})`);
        }
        const bufCopy = res.response.slice(0);
        let extractedText = '';
        if (needText) {
            try {
                extractedText = await extractPdfText(bufCopy);
            } catch (e) {
                console.warn('[VJ AI Exporter] PDF 文本提取失败:', e);
            }
        }
        return {
            type: 'pdf',
            mimeType: 'application/pdf',
            base64: arrayBufferToBase64(res.response),
            text: extractedText,
            pdfUrl
        };
    }

    async function fetchProblemStatement(problem, onProgress) {
        const descKey = selectDescriptionKey(problem);
        let pdfUrl = null;
        let textStatement = '';

        if (descKey) {
            onProgress(`获取题面描述 (#${descKey})...`);
            const resp = await fetch(`https://vjudge.net/problem/description/${descKey}`, {
                credentials: 'include',
                method: 'GET',
                mode: 'cors'
            });
            if (!resp.ok) {
                throw new Error(`获取题面失败 (HTTP ${resp.status})`);
            }
            const html = await resp.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');

            const pdfEl = doc.querySelector('.vjudge-pdf[data-pdf-url]');
            if (pdfEl) {
                pdfUrl = pdfEl.getAttribute('data-pdf-url');
            }

            const jsonArea = doc.querySelector('textarea.data-json-container');
            if (jsonArea) {
                try {
                    const descJson = JSON.parse(jsonArea.value || jsonArea.textContent || '{}');
                    const sections = Array.isArray(descJson.sections) ? descJson.sections : [];
                    const parts = [];
                    for (const sec of sections) {
                        const content = sec?.value?.content || '';
                        if (!pdfUrl) {
                            const foundPdf = extractPdfUrlFromString(content);
                            if (foundPdf) pdfUrl = foundPdf;
                        }
                        if (content) {
                            const secTitle = sec.title ? `## ${sec.title}\n` : '';
                            const clean = htmlToCleanText(content);
                            if (clean) parts.push(secTitle + clean);
                        }
                    }
                    textStatement = parts.join('\n\n').trim();
                } catch (e) {
                    console.warn('[VJ AI Exporter] 解析 data-json-container 失败，回退 DOM 提取', e);
                }
            }

            if (!pdfUrl && !textStatement) {
                const article = doc.querySelector('.uoj-article') || doc.querySelector('#description-container');
                if (article) {
                    textStatement = htmlToCleanText(article.innerHTML);
                }
            }
        }

        if (!pdfUrl && Array.isArray(problem.properties)) {
            for (const prop of problem.properties) {
                if (prop.title === 'statement') {
                    const found = extractPdfUrlFromString(prop.content, true);
                    if (found) {
                        pdfUrl = found;
                        break;
                    }
                }
            }
        }

        if (pdfUrl) {
            onProgress('下载并解析 PDF 题面...');
            return await downloadPdfAsBase64(pdfUrl, true);
        }

        if (textStatement) {
            const limits = (problem.properties || [])
                .filter(p => p.title === 'time_limit' || p.title === 'mem_limit')
                .map(p => `${p.title}: ${p.content}`)
                .join(', ');
            const header = limits ? `[限制] ${limits}\n\n` : '';
            return {
                type: 'text',
                text: header + textStatement
            };
        }

        throw new Error('未能提取到题面内容（文字或 PDF 均为空）');
    }

    // ==================== 3. 调用 AI API（支持 OpenAI 兼容 / Gemini 原生） ====================

    const API_REQUEST_INTERVAL_MS = 3000;
    let nextApiSlotTime = 0;

    async function waitForApiSlot() {
        const now = Date.now();
        const scheduledTime = Math.max(now, nextApiSlotTime);
        nextApiSlotTime = scheduledTime + API_REQUEST_INTERVAL_MS;
        const waitMs = scheduledTime - now;
        if (waitMs > 0) {
            await sleep(waitMs);
        }
    }

    function buildOpenAiEndpoint(baseUrl) {
        const clean = (baseUrl || PROVIDER_DEFAULTS.openai.baseUrl).replace(/\/+$/, '');
        if (/\/chat\/completions$/i.test(clean)) return clean;
        if (/\/v\d+$/i.test(clean)) return `${clean}/chat/completions`;
        return `${clean}/v1/chat/completions`;
    }

    async function callOpenAiApi(config, contentParts, extraPayload = {}) {
        const url = buildOpenAiEndpoint(config.baseUrl);
        const model = config.model || PROVIDER_DEFAULTS.openai.model;

        const payload = {
            model,
            temperature: 0.3,
            messages: [
                {
                    role: 'user',
                    content: contentParts
                }
            ],
            ...extraPayload
        };

        await waitForApiSlot();
        const res = await gmRequest({
            method: 'POST',
            url,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${config.apiKey}`
            },
            data: JSON.stringify(payload),
            responseType: 'text'
        });

        let data;
        try {
            data = JSON.parse(res.responseText);
        } catch (e) {
            throw new Error(`OpenAI 兼容接口响应解析失败 (HTTP ${res.status}): ${res.responseText?.slice(0, 200)}`);
        }

        if (res.status < 200 || res.status >= 300 || data.error) {
            const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
            throw new Error(`API 错误: ${msg}`);
        }

        const rawContent = data.choices?.[0]?.message?.content;
        const text = Array.isArray(rawContent)
            ? rawContent.map(c => c.text || '').join('').trim()
            : String(rawContent || '').trim();

        if (!text) {
            throw new Error('API 返回内容为空');
        }
        return text;
    }

    async function callGeminiApi(config, parts, extraGenConfig = {}) {
        const baseUrl = (config.baseUrl || PROVIDER_DEFAULTS.gemini.baseUrl).replace(/\/+$/, '');
        const model = config.model || PROVIDER_DEFAULTS.gemini.model;
        const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

        const payload = {
            contents: [{ role: 'user', parts }],
            generationConfig: {
                temperature: 0.3,
                ...extraGenConfig
            }
        };

        await waitForApiSlot();
        const res = await gmRequest({
            method: 'POST',
            url,
            headers: {
                'Content-Type': 'application/json'
            },
            data: JSON.stringify(payload),
            responseType: 'text'
        });

        let data;
        try {
            data = JSON.parse(res.responseText);
        } catch (e) {
            throw new Error(`Gemini 响应解析失败 (HTTP ${res.status}): ${res.responseText?.slice(0, 200)}`);
        }

        if (res.status < 200 || res.status >= 300 || data.error) {
            const msg = data?.error?.message || `HTTP ${res.status}`;
            throw new Error(`Gemini API 错误: ${msg}`);
        }

        const text = (data.candidates?.[0]?.content?.parts || [])
            .map(p => p.text || '')
            .join('')
            .trim();

        if (!text) {
            throw new Error('Gemini API 返回内容为空');
        }
        return text;
    }

    function buildEditorialPrompt(problem, acCode, useWebSearch) {
        const probLabel = `${problem.title || problem.probNum} (${problem.oj}-${problem.probNum})`;
        const originLink = getOriginLink(problem);

        let introLine = '';
        if (useWebSearch && acCode) {
            introLine = `请结合上面的题面与提供的 AC 正解代码，并调用联网搜索工具搜索该题目（原题链接：${originLink} ）的官方或高赞题解进行补充印证，写一份简短的中文题解。`;
        } else if (useWebSearch && !acCode) {
            introLine = `目前暂未获取到 AC 代码。请结合上面的题面，使用联网搜索工具搜索该题目（原题链接：${originLink} ）的题解资料，整理并写出一份简短的中文题解。`;
        } else if (acCode && acCode.source === 'qoj-shortest') {
            introLine = '请结合上面的题面与下方从 QOJ 获取的最短 AC 提交代码，分析其核心算法与关键实现思路，写一份简短的中文题解。（注意：该代码为按长度排序的最短提交，可能包含紧凑写法或宏定义，请直接提炼核心解题逻辑并用通俗语言说明。）';
        } else {
            introLine = '请结合上面的题面与 AC 正解代码，写一份简短的中文题解。';
        }

        return [
            `题目：${probLabel}`,
            introLine,
            '要求：',
            '1. 只需要写出解题的关键步骤和核心思路即可；',
            '2. 无需任何数学证明或正确性证明；',
            '3. 尽可能多地使用通俗易懂的自然语言而不是复杂公式；',
            '4. 篇幅简短精炼，不要贴出原代码；',
            '5. 如需写数学公式，请务必使用 $...$（行内）或 $$...$$（块级）包裹，不要使用 \\(...\\) 或 \\[...\\]。',
            '6. 不要使用大量的列表，将段数控制在三段以内，越少越好。如果有需要推导的内容，请使用自然语言为主的方式提供过程'
        ].join('\n');
    }

    async function generateSummaryAndEditorial(config, problem, statement, acCode, onProgress) {
        const probLabel = `${problem.title || problem.probNum} (${problem.oj}-${problem.probNum})`;

        const summaryPrompt = [
            `题目：${probLabel}`,
            '请阅读上面的算法竞赛题面，在不影响题意和核心约束的前提下，尽可能用简洁的几句中文在一行内把题意说明白。注意要提供数据范围。',
            '要求：直接说明给定什么、要求什么以及关键限制条件，不要输出多余标题或寒暄；如需写数学公式，请使用 $...$（行内）或 $$...$$（块级）包裹，不要使用 \\(...\\) 或 \\[...\\]。'
        ].join('\n');

        const canUseWebSearch = Boolean(
            config.deepseekWebSearch &&
            isDeepSeekConfig(config) &&
            isSearchSupportedOj(problem)
        );

        const editorialPrompt = buildEditorialPrompt(problem, acCode, canUseWebSearch);

        if (config.provider === 'gemini') {
            const statementPart = statement.type === 'pdf'
                ? { inlineData: { mimeType: statement.mimeType, data: statement.base64 } }
                : { text: `【题目内容】\n${statement.text}` };

            if (!acCode) {
                onProgress('未获取到 AC 代码，仅调用 Gemini API 生成题意...');
                const summary = await callGeminiApi(config, [statementPart, { text: summaryPrompt }], { thinkingConfig: { thinkingLevel: 'LOW' } });
                return { summary, editorial: null, editorialError: null, usedWebSearch: false };
            }

            const codeLabel = acCode.source === 'qoj-shortest' ? 'QOJ 最短 AC 代码' : 'AC 正解代码';
            const codePart = acCode.type === 'image'
                ? { inlineData: { mimeType: acCode.mimeType, data: acCode.base64 } }
                : { text: `【${codeLabel} (${acCode.language || ''})】\n\`\`\`\n${acCode.code}\n\`\`\`` };

            onProgress('并行调用两个 Gemini API（生成题意与题解）...');
            const [sumRes, edRes] = await Promise.allSettled([
                callGeminiApi(config, [statementPart, { text: summaryPrompt }], { thinkingConfig: { thinkingLevel: 'LOW' } }),
                callGeminiApi(config, [statementPart, codePart, { text: editorialPrompt }])
            ]);
            if (sumRes.status === 'rejected') throw sumRes.reason;
            return {
                summary: sumRes.value,
                editorial: edRes.status === 'fulfilled' ? edRes.value : null,
                editorialError: edRes.status === 'rejected' ? (edRes.reason?.message || String(edRes.reason)) : null,
                usedWebSearch: false
            };
        }

        // OpenAI 兼容格式
        const stmtText = statement.type === 'pdf'
            ? (statement.text ? `【PDF 题面提取文本】\n${statement.text}` : `【PDF 题面链接】${statement.pdfUrl}（未能提取到文本）`)
            : `【题目内容】\n${statement.text}`;

        if (!acCode && !canUseWebSearch) {
            onProgress('未获取到 AC 代码，仅调用 OpenAI 兼容 API 生成题意...');
            const summary = await callOpenAiApi(config, [
                { type: 'text', text: `${stmtText}\n\n${summaryPrompt}` }
            ], { reasoning_effort: 'low' });
            return { summary, editorial: null, editorialError: null, usedWebSearch: false };
        }

        const editorialExtraPayload = canUseWebSearch
            ? { tools: [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }] }
            : {};

        let editorialContentParts;
        if (!acCode) {
            editorialContentParts = [
                { type: 'text', text: `${stmtText}\n\n${editorialPrompt}` }
            ];
        } else {
            const codeLabel = acCode.source === 'qoj-shortest' ? 'QOJ 最短 AC 代码' : 'AC 正解代码';
            const codePart = acCode.type === 'image'
                ? {
                    type: 'image_url',
                    image_url: {
                        url: `data:${acCode.mimeType};base64,${acCode.base64}`
                    }
                }
                : {
                    type: 'text',
                    text: `【${codeLabel} (${acCode.language || ''})】\n\`\`\`\n${acCode.code}\n\`\`\``
                };
            editorialContentParts = [
                { type: 'text', text: `${stmtText}\n\n请参考下方 ${codeLabel} 图片/文本完成题解：\n${editorialPrompt}` },
                codePart
            ];
        }

        const modeHint = canUseWebSearch
            ? (acCode ? 'AC代码+DeepSeek联网搜索' : 'DeepSeek联网搜索')
            : 'AC代码';
        onProgress(`并行调用 OpenAI 兼容 API（题意 + ${modeHint}题解）...`);

        const [sumRes, edRes] = await Promise.allSettled([
            callOpenAiApi(config, [
                { type: 'text', text: `${stmtText}\n\n${summaryPrompt}` }
            ], { reasoning_effort: 'low' }),
            callOpenAiApi(config, editorialContentParts, editorialExtraPayload)
        ]);

        if (sumRes.status === 'rejected') throw sumRes.reason;
        return {
            summary: sumRes.value,
            editorial: edRes.status === 'fulfilled' ? edRes.value : null,
            editorialError: edRes.status === 'rejected' ? (edRes.reason?.message || String(edRes.reason)) : null,
            usedWebSearch: canUseWebSearch
        };
    }

    // ==================== 4. 生成适合打印的 HTML ====================

    function renderSimpleMarkdown(md) {
        const mathStore = [];
        const saveMath = (expr) => {
            const token = `@@MATH_TOKEN_${mathStore.length}@@`;
            mathStore.push(expr);
            return token;
        };

        let preprocessed = String(md || '').replace(/\r\n/g, '\n');
        preprocessed = preprocessed
            .replace(/\\\[([\s\S]*?)\\\]/g, (_, body) => saveMath(`$$${body}$$`))
            .replace(/\\\(([\s\S]*?)\\\)/g, (_, body) => saveMath(`$${body}$`))
            .replace(/\$\$([\s\S]*?)\$\$/g, (m) => saveMath(m))
            .replace(/\$([^\n$]+?)\$/g, (m) => saveMath(m));

        const lines = preprocessed.split('\n');
        const html = [];
        let inUl = false;
        let inOl = false;

        function closeLists() {
            if (inUl) { html.push('</ul>'); inUl = false; }
            if (inOl) { html.push('</ol>'); inOl = false; }
        }

        function restoreMath(htmlStr) {
            return htmlStr.replace(/@@MATH_TOKEN_(\d+)@@/g, (_, i) => escapeHtml(mathStore[Number(i)] || ''));
        }

        function formatInline(text) {
            const formatted = escapeHtml(text)
                .replace(/`([^`]+)`/g, '<code>$1</code>')
                .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
                .replace(/\*([^*]+)\*/g, '<em>$1</em>');
            return restoreMath(formatted);
        }

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) {
                closeLists();
                continue;
            }
            const ulMatch = line.match(/^[-*•]\s+(.+)$/);
            if (ulMatch) {
                if (inOl) { html.push('</ol>'); inOl = false; }
                if (!inUl) { html.push('<ul>'); inUl = true; }
                html.push(`<li>${formatInline(ulMatch[1])}</li>`);
                continue;
            }
            const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
            if (olMatch) {
                if (inUl) { html.push('</ul>'); inUl = false; }
                if (!inOl) { html.push('<ol>'); inOl = true; }
                html.push(`<li>${formatInline(olMatch[1])}</li>`);
                continue;
            }
            closeLists();
            const hMatch = line.match(/^#{1,4}\s+(.+)$/);
            if (hMatch) {
                html.push(`<h4>${formatInline(hMatch[1])}</h4>`);
            } else {
                html.push(`<p>${formatInline(line)}</p>`);
            }
        }
        closeLists();
        return html.join('\n');
    }

    function buildPrintableHtml(contestData, results) {
        const title = contestData.title || 'VJudge 比赛题解';
        const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
        const activeResults = results.filter(r => r.summary || r.error);

        const cardsHtml = activeResults.map((item) => {
            const p = item.problem;
            const letter = p.num || getLetter(item.index);
            const pTitle = p.title || p.probNum || '未知题目';
            const originLink = getOriginLink(p);
            const ojTag = `${p.oj || ''}-${p.probNum || ''}`;

            if (item.error) {
                return `
                <section class="problem-card error-card">
                    <div class="problem-header">
                        <div class="problem-title">
                            <span class="prob-letter">${escapeHtml(letter)}</span>
                            <a href="${escapeHtml(originLink)}" target="_blank">${escapeHtml(pTitle)}</a>
                        </div>
                        <span class="prob-badge">${escapeHtml(ojTag)}</span>
                    </div>
                    <div class="error-box">处理失败：${escapeHtml(item.error)}</div>
                </section>`;
            }

            const codeMetaParts = [];
            if (item.acCode) {
                const sourceLabel = item.acCode.source === 'qoj-shortest' ? 'QOJ 最短提交' : 'AC 参考提交';
                codeMetaParts.push(
                    `${sourceLabel} #${escapeHtml(item.acCode.runId)}${item.acCode.author ? ` · ${escapeHtml(item.acCode.author)}` : ''}${item.acCode.language ? ` · ${escapeHtml(item.acCode.language)}` : ''}`
                );
            }
            if (item.usedWebSearch) {
                codeMetaParts.push('DeepSeek 联网搜索');
            }
            const codeMeta = codeMetaParts.join(' | ');

            const editorialHtml = item.editorial
                ? renderSimpleMarkdown(item.editorial)
                : `<p style="color:#888;font-style:italic;">暂无题解（${escapeHtml(item.codeError || item.editorialError || '未获取到可用 AC 代码')}）</p>`;

            return `
            <section class="problem-card">
                <div class="problem-header">
                    <div class="problem-title">
                        <span class="prob-letter">${escapeHtml(letter)}</span>
                        <a href="${escapeHtml(originLink)}" target="_blank">${escapeHtml(pTitle)}</a>
                    </div>
                    <div class="problem-meta">
                        <span class="prob-badge">${escapeHtml(ojTag)}</span>
                        ${codeMeta ? `<span class="code-meta">${codeMeta}</span>` : ''}
                    </div>
                </div>
                <div class="block summary-block">
                    <div class="block-label">简明题意</div>
                    <div class="block-content">${renderSimpleMarkdown(item.summary)}</div>
                </div>
                <div class="block editorial-block">
                    <div class="block-label">简短题解</div>
                    <div class="block-content">${editorialHtml}</div>
                </div>
            </section>`;
        }).join('\n');

        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)} - 题意与题解</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"></script>
<script>
    window.addEventListener('DOMContentLoaded', function () {
        function tryRenderMath() {
            if (typeof renderMathInElement === 'function') {
                renderMathInElement(document.body, {
                    delimiters: [
                        { left: '$$', right: '$$', display: true },
                        { left: '$', right: '$', display: false },
                        { left: '\\[', right: '\\]', display: true },
                        { left: '\\(', right: '\\)', display: false }
                    ],
                    throwOnError: false
                });
            }
        }
        tryRenderMath();
        window.addEventListener('load', tryRenderMath);
    });
</script>
<style>
    @page {
        size: A4;
        margin: 14mm 15mm;
    }
    * {
        box-sizing: border-box;
    }
    body {
        margin: 0;
        padding: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        color: #1a1a1a;
        background: #f5f6f8;
        font-size: 14px;
        line-height: 1.65;
    }
    .toolbar {
        position: sticky;
        top: 0;
        z-index: 100;
        background: #ffffff;
        border-bottom: 1px solid #e0e3e8;
        padding: 10px 20px;
        display: flex;
        justify-content: space-between;
        align-items: center;
    }
    .toolbar-info {
        font-size: 13px;
        color: #555;
    }
    .print-btn {
        background: #1a73e8;
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 7px 16px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    .print-btn:hover {
        background: #1558b0;
    }
    .page-container {
        max-width: 860px;
        margin: 20px auto 40px;
        background: #ffffff;
        padding: 28px 34px;
        border-radius: 8px;
        box-shadow: 0 2px 10px rgba(0,0,0,0.06);
    }
    .doc-header {
        border-bottom: 2px solid #222;
        padding-bottom: 12px;
        margin-bottom: 20px;
    }
    .doc-header h1 {
        margin: 0 0 6px;
        font-size: 22px;
        font-weight: 700;
        color: #111;
    }
    .doc-subtitle {
        font-size: 12.5px;
        color: #666;
        display: flex;
        flex-wrap: wrap;
        gap: 14px;
    }
    .problem-card {
        border: 1px solid #d9dee5;
        border-radius: 6px;
        padding: 14px 16px;
        margin-bottom: 16px;
        background: #fff;
    }
    .problem-header {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 8px;
        border-bottom: 1px solid #ebeff5;
        padding-bottom: 8px;
        margin-bottom: 10px;
        break-after: avoid;
        page-break-after: avoid;
    }
    .problem-title {
        font-size: 16px;
        font-weight: 700;
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .problem-title a {
        color: #111;
        text-decoration: none;
    }
    .problem-title a:hover {
        text-decoration: underline;
    }
    .prob-letter {
        display: inline-block;
        background: #222;
        color: #fff;
        font-size: 12px;
        font-weight: 700;
        padding: 1px 7px;
        border-radius: 4px;
    }
    .problem-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: #666;
    }
    .prob-badge {
        background: #f0f2f5;
        border: 1px solid #dce1e7;
        padding: 1px 7px;
        border-radius: 4px;
        font-family: Consolas, Monaco, monospace;
        color: #333;
    }
    .block {
        margin-top: 8px;
    }
    .block-label {
        display: inline-block;
        font-size: 12px;
        font-weight: 700;
        color: #1a56db;
        background: #eff6ff;
        border-left: 3px solid #1a56db;
        padding: 1px 8px;
        margin-bottom: 4px;
        break-after: avoid;
        page-break-after: avoid;
    }
    .editorial-block .block-label {
        color: #0f766e;
        background: #f0fdfa;
        border-left-color: #0f766e;
    }
    .block-content p {
        margin: 4px 0;
    }
    .block-content ul, .block-content ol {
        margin: 4px 0;
        padding-left: 20px;
    }
    .block-content li {
        margin: 2px 0;
    }
    .block-content code {
        font-family: Consolas, Monaco, monospace;
        background: #f3f4f6;
        padding: 1px 4px;
        border-radius: 3px;
        font-size: 0.92em;
    }
    .error-card {
        border-color: #f5c2c7;
        background: #fff5f5;
    }
    .error-box {
        color: #b02a37;
        font-size: 13px;
    }
    @media print {
        body {
            background: #fff;
            font-size: 11.5pt;
            line-height: 1.55;
        }
        .no-print {
            display: none !important;
        }
        .page-container {
            max-width: none;
            margin: 0;
            padding: 0;
            box-shadow: none;
            border-radius: 0;
        }
        .problem-card {
            border-color: #bbb;
            margin-bottom: 12px;
            padding: 10px 13px;
        }
        a {
            color: #000 !important;
        }
    }
</style>
</head>
<body>
    <div class="toolbar no-print">
        <div class="toolbar-info">共 ${activeResults.length} 道题目 · 已按打印排版优化</div>
        <button class="print-btn" onclick="window.print()">打印 / 另存为 PDF</button>
    </div>
    <div class="page-container">
        <header class="doc-header">
            <h1>${escapeHtml(title)}</h1>
            <div class="doc-subtitle">
                <span>导出题数：${activeResults.length} / ${results.length} 题</span>
                <span>生成时间：${escapeHtml(nowStr)}</span>
                <span>来源：${escapeHtml(location.href)}</span>
            </div>
        </header>
        ${cardsHtml}
    </div>
</body>
</html>`;
    }

    // ==================== 5. 界面渲染与交互 ====================

    function renderPanel(contestData) {
        const problems = contestData.problems;
        const old = document.getElementById(PANEL_ID);
        if (old) old.remove();

        const results = problems.map((p, i) => ({ problem: p, index: i, status: 'pending' }));
        const rowRunning = new Array(problems.length).fill(false);
        let generatedHtml = '';
        let isBatchRunning = false;

        const panel = document.createElement('div');
        panel.id = PANEL_ID;
        Object.assign(panel.style, {
            position: 'fixed',
            left: '0',
            right: '0',
            bottom: '0',
            zIndex: '99999',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: '#1e1e1e',
            color: '#d4d4d4',
            borderTop: '2px solid #007bff',
            boxShadow: '0 -4px 14px rgba(0,0,0,0.35)',
            fontFamily: 'Consolas, Menlo, Monaco, "Courier New", monospace',
            fontSize: '13px',
            lineHeight: '1.5'
        });

        // 标题栏
        const header = document.createElement('div');
        Object.assign(header.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 14px',
            backgroundColor: '#252526',
            borderBottom: '1px solid #333',
            fontWeight: 'bold',
            color: '#4fc3f7',
            flex: '0 0 auto'
        });

        const titleSpan = document.createElement('span');
        titleSpan.textContent = `📋 比赛题目（共 ${problems.length} 道）`;

        const btnGroup = document.createElement('div');
        Object.assign(btnGroup.style, { display: 'flex', gap: '8px', alignItems: 'center' });

        function makeBtn(text, bg) {
            const btn = document.createElement('button');
            btn.textContent = text;
            Object.assign(btn.style, {
                padding: '3px 11px',
                fontSize: '12px',
                color: '#ffffff',
                backgroundColor: bg,
                border: 'none',
                borderRadius: '10px',
                cursor: 'pointer',
                outline: 'none'
            });
            return btn;
        }

        const copyBtn = makeBtn('复制链接', '#28a745');
        const runBtn = makeBtn('生成全部题解 HTML', '#e67e22');
        const openHtmlBtn = makeBtn('打开打印页', '#6c757d');
        const downloadHtmlBtn = makeBtn('下载 HTML', '#6c757d');
        const toggleBtn = makeBtn('展开', '#007bff');

        openHtmlBtn.disabled = true;
        downloadHtmlBtn.disabled = true;

        btnGroup.append(copyBtn, runBtn, openHtmlBtn, downloadHtmlBtn, toggleBtn);
        header.append(titleSpan, btnGroup);

        // 内容区（默认折叠）
        const body = document.createElement('div');
        Object.assign(body.style, {
            padding: '10px 14px 14px',
            overflow: 'auto',
            maxHeight: '50vh',
            display: 'none',
            flex: '0 0 auto'
        });

        // 配置栏
        const configBar = document.createElement('div');
        Object.assign(configBar.style, {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            alignItems: 'center',
            marginBottom: '10px',
            padding: '8px 10px',
            backgroundColor: '#2d2d30',
            borderRadius: '6px',
            border: '1px solid #3e3e42'
        });

        function makeInput(labelText, storageKey, defaultVal, type = 'text', width = '220px') {
            const wrap = document.createElement('label');
            Object.assign(wrap.style, { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' });
            wrap.textContent = labelText;

            const input = document.createElement('input');
            input.type = type;
            input.value = GM_getValue(storageKey, defaultVal);
            Object.assign(input.style, {
                width,
                padding: '3px 7px',
                backgroundColor: '#1e1e1e',
                color: '#fff',
                border: '1px solid #555',
                borderRadius: '4px',
                fontSize: '12px'
            });
            input.addEventListener('change', () => {
                GM_setValue(storageKey, input.value.trim());
            });
            wrap.appendChild(input);
            return { wrap, input };
        }

        const savedProvider = GM_getValue(STORAGE_KEYS.provider, 'openai');
        const providerWrap = document.createElement('label');
        Object.assign(providerWrap.style, { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' });
        providerWrap.textContent = '接口格式:';
        const providerSelect = document.createElement('select');
        Object.assign(providerSelect.style, {
            padding: '3px 7px',
            backgroundColor: '#1e1e1e',
            color: '#fff',
            border: '1px solid #555',
            borderRadius: '4px',
            fontSize: '12px'
        });
        [
            { value: 'openai', label: 'OpenAI 兼容' },
            { value: 'gemini', label: 'Gemini 原生' }
        ].forEach(opt => {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            if (opt.value === savedProvider) o.selected = true;
            providerSelect.appendChild(o);
        });
        providerWrap.appendChild(providerSelect);

        const defaults = PROVIDER_DEFAULTS[savedProvider] || PROVIDER_DEFAULTS.openai;
        const apiKeyField = makeInput('API Key:', STORAGE_KEYS.apiKey, '', 'password', '210px');
        const modelField = makeInput('模型:', STORAGE_KEYS.model, defaults.model, 'text', '150px');
        const baseUrlField = makeInput('API Base URL:', STORAGE_KEYS.baseUrl, defaults.baseUrl, 'text', '240px');

        const webSearchWrap = document.createElement('label');
        Object.assign(webSearchWrap.style, {
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            fontSize: '12px',
            cursor: 'pointer',
            userSelect: 'none'
        });
        webSearchWrap.title = '仅对 DeepSeek 相关模型且题目为洛谷、AtCoder 或 CodeForces 时生效';
        const webSearchCheckbox = document.createElement('input');
        webSearchCheckbox.type = 'checkbox';
        webSearchCheckbox.checked = Boolean(GM_getValue(STORAGE_KEYS.deepseekWebSearch, false));
        webSearchCheckbox.addEventListener('change', () => {
            GM_setValue(STORAGE_KEYS.deepseekWebSearch, webSearchCheckbox.checked);
        });
        const webSearchLabel = document.createElement('span');
        webSearchLabel.textContent = 'DeepSeek 联网搜索(洛谷/AT/CF)';
        webSearchWrap.append(webSearchCheckbox, webSearchLabel);

        providerSelect.addEventListener('change', () => {
            const nextProvider = providerSelect.value;
            const prevProvider = nextProvider === 'openai' ? 'gemini' : 'openai';
            GM_setValue(STORAGE_KEYS.provider, nextProvider);

            const curModel = modelField.input.value.trim();
            if (!curModel || curModel === PROVIDER_DEFAULTS[prevProvider].model) {
                modelField.input.value = PROVIDER_DEFAULTS[nextProvider].model;
                GM_setValue(STORAGE_KEYS.model, modelField.input.value);
            }
            const curBase = baseUrlField.input.value.trim();
            if (!curBase || curBase === PROVIDER_DEFAULTS[prevProvider].baseUrl) {
                baseUrlField.input.value = PROVIDER_DEFAULTS[nextProvider].baseUrl;
                GM_setValue(STORAGE_KEYS.baseUrl, baseUrlField.input.value);
            }
        });

        configBar.append(providerWrap, apiKeyField.wrap, modelField.wrap, baseUrlField.wrap, webSearchWrap);

        // 题目状态列表
        const listWrap = document.createElement('div');
        Object.assign(listWrap.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px'
        });

        const rowElements = problems.map((p, i) => {
            const row = document.createElement('div');
            Object.assign(row.style, {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '4px 8px',
                backgroundColor: '#252526',
                borderRadius: '4px',
                gap: '10px'
            });

            const left = document.createElement('span');
            left.textContent = `${p.num || getLetter(i)}. ${p.title || p.probNum} [${p.oj} ${p.probNum}]`;

            const right = document.createElement('div');
            Object.assign(right.style, { display: 'flex', alignItems: 'center', gap: '8px', flexShrink: '0' });

            const statusText = document.createElement('span');
            statusText.textContent = '待处理';
            statusText.style.color = '#aaa';
            statusText.style.fontSize = '12px';

            const actionBtn = makeBtn('生成', '#007bff');
            actionBtn.addEventListener('click', () => processSingleProblem(i));

            right.append(statusText, actionBtn);
            row.append(left, right);
            listWrap.appendChild(row);
            return { statusText, actionBtn };
        });

        body.append(configBar, listWrap);
        panel.append(header, body);
        document.body.appendChild(panel);

        function setRowButtonState(idx, label, bg, disabled) {
            const btn = rowElements[idx].actionBtn;
            btn.textContent = label;
            btn.style.backgroundColor = bg;
            btn.disabled = disabled;
            btn.style.cursor = disabled ? 'not-allowed' : 'pointer';
            btn.style.opacity = disabled ? '0.65' : '1';
        }

        function updateRowStatus(idx, text, color) {
            rowElements[idx].statusText.textContent = text;
            rowElements[idx].statusText.style.color = color;
        }

        function refreshOutputButtons() {
            const doneCount = results.filter(r => r.summary || r.error).length;
            if (doneCount > 0) {
                generatedHtml = buildPrintableHtml(contestData, results);
                openHtmlBtn.disabled = false;
                openHtmlBtn.style.backgroundColor = '#17a2b8';
                downloadHtmlBtn.disabled = false;
                downloadHtmlBtn.style.backgroundColor = '#28a745';
                if (!isBatchRunning) {
                    titleSpan.textContent = `📋 比赛题目（已生成 ${doneCount} / ${problems.length} 道）`;
                }
            }
        }

        function getConfig() {
            const provider = providerSelect.value || 'openai';
            const defs = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.openai;
            const apiKey = apiKeyField.input.value.trim();
            const model = modelField.input.value.trim() || defs.model;
            const baseUrl = baseUrlField.input.value.trim() || defs.baseUrl;
            const deepseekWebSearch = Boolean(webSearchCheckbox.checked);
            GM_setValue(STORAGE_KEYS.provider, provider);
            GM_setValue(STORAGE_KEYS.apiKey, apiKey);
            GM_setValue(STORAGE_KEYS.model, model);
            GM_setValue(STORAGE_KEYS.baseUrl, baseUrl);
            GM_setValue(STORAGE_KEYS.deepseekWebSearch, deepseekWebSearch);
            return { provider, apiKey, model, baseUrl, deepseekWebSearch };
        }

        async function processSingleProblem(idx) {
            if (rowRunning[idx]) return;

            const config = getConfig();
            if (!config.apiKey) {
                body.style.display = 'block';
                toggleBtn.textContent = '折叠';
                alert('请先在下方填写 API Key！');
                apiKeyField.input.focus();
                return;
            }

            rowRunning[idx] = true;
            setRowButtonState(idx, '处理中...', '#666', true);

            const p = problems[idx];
            const letter = p.num || getLetter(idx);
            const onProgress = msg => {
                updateRowStatus(idx, msg, '#4fc3f7');
            };

            try {
                const statement = await fetchProblemStatement(p, onProgress);

                let acCode = null;
                let codeError = null;
                const isQoj = (p.oj || '').toLowerCase() === 'qoj';

                if (isQoj) {
                    try {
                        acCode = await fetchQojShortestCode(p, onProgress);
                    } catch (qojErr) {
                        console.warn(`[VJ AI Exporter] 题目 ${letter} QOJ 最短解获取失败，尝试回退 VJudge AC:`, qojErr.message);
                        try {
                            acCode = await fetchAcCode(p, onProgress);
                        } catch (vjErr) {
                            codeError = `QOJ: ${qojErr.message}; VJ: ${vjErr.message}`;
                        }
                    }
                } else {
                    try {
                        acCode = await fetchAcCode(p, onProgress);
                    } catch (codeErr) {
                        codeError = codeErr.message || String(codeErr);
                        console.warn(`[VJ AI Exporter] 题目 ${letter} 未获取到 AC 代码:`, codeError);
                    }
                }

                const { summary, editorial, editorialError, usedWebSearch } = await generateSummaryAndEditorial(
                    config, p, statement, acCode, onProgress
                );

                results[idx] = {
                    problem: p,
                    index: idx,
                    acCode,
                    statement,
                    summary,
                    editorial,
                    usedWebSearch,
                    codeError,
                    editorialError,
                    error: null
                };

                if (editorial) {
                    const tags = [];
                    if (acCode) {
                        tags.push(acCode.source === 'qoj-shortest' ? `QOJ最短 #${acCode.runId}` : `AC #${acCode.runId}`);
                    }
                    if (usedWebSearch) {
                        tags.push('联网搜索');
                    }
                    updateRowStatus(idx, `✅ 完成 (${tags.join(' + ')})`, '#4caf50');
                } else {
                    const reason = codeError || editorialError || '无题解';
                    updateRowStatus(idx, `⚠️ 仅生成题意 (${reason})`, '#ffb74d');
                }
                setRowButtonState(idx, '重新生成', '#2b6cb0', false);
            } catch (err) {
                console.error(`[VJ AI Exporter] 题目 ${letter} 处理失败:`, err);
                results[idx] = { problem: p, index: idx, error: err.message || String(err) };
                updateRowStatus(idx, `❌ ${err.message}`, '#f44336');
                setRowButtonState(idx, '重试', '#b83227', false);
            } finally {
                rowRunning[idx] = false;
            }
            refreshOutputButtons();
        }

        // 事件绑定
        copyBtn.addEventListener('click', () => {
            const text = generateCopyText(problems);
            if (typeof GM_setClipboard !== 'undefined') {
                GM_setClipboard(text);
            } else {
                navigator.clipboard.writeText(text).catch(err => console.error('[VJ Exporter] 复制失败：', err));
            }
            copyBtn.textContent = '已复制!';
            setTimeout(() => { copyBtn.textContent = '复制链接'; }, 2000);
        });

        runBtn.addEventListener('click', async () => {
            if (isBatchRunning) return;
            const config = getConfig();
            if (!config.apiKey) {
                body.style.display = 'block';
                toggleBtn.textContent = '折叠';
                alert('请先在下方填写 API Key！');
                apiKeyField.input.focus();
                return;
            }

            isBatchRunning = true;
            runBtn.disabled = true;
            runBtn.textContent = '处理中...';
            runBtn.style.backgroundColor = '#888';

            if (body.style.display === 'none') {
                body.style.display = 'block';
                toggleBtn.textContent = '折叠';
            }

            let finishedCount = 0;
            titleSpan.textContent = `⏳ 并行处理中（已完成 0 / ${problems.length} 道）`;
            await Promise.all(problems.map(async (_, i) => {
                await processSingleProblem(i);
                finishedCount++;
                titleSpan.textContent = `⏳ 并行处理中（已完成 ${finishedCount} / ${problems.length} 道）`;
            }));

            isBatchRunning = false;
            runBtn.disabled = false;
            runBtn.textContent = '重新生成全部 HTML';
            runBtn.style.backgroundColor = '#e67e22';
            titleSpan.textContent = `✅ 处理完成（共 ${problems.length} 道）`;
            refreshOutputButtons();
        });

        openHtmlBtn.addEventListener('click', () => {
            if (!generatedHtml) return;
            const blob = new Blob([generatedHtml], { type: 'text/html;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            window.open(url, '_blank');
        });

        downloadHtmlBtn.addEventListener('click', () => {
            if (!generatedHtml) return;
            const blob = new Blob([generatedHtml], { type: 'text/html;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const safeTitle = (contestData.title || 'vjudge-editorial').replace(/[\\/:*?"<>|]/g, '_');
            a.href = url;
            a.download = `${safeTitle}-题解.html`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
        });

        toggleBtn.addEventListener('click', () => {
            const isHidden = body.style.display === 'none';
            body.style.display = isHidden ? 'block' : 'none';
            toggleBtn.textContent = isHidden ? '折叠' : '展开';
        });
    }

    function tryRender() {
        const contestData = parseContestData();
        if (!contestData) return false;
        renderPanel(contestData);
        return true;
    }

    if (!tryRender()) {
        let count = 0;
        const timer = setInterval(() => {
            count++;
            if (tryRender() || count >= POLL_MAX) {
                clearInterval(timer);
                if (count >= POLL_MAX) {
                    console.warn('[VJ AI Exporter] 未找到题目数据，放弃等待。');
                }
            }
        }, POLL_INTERVAL);
    }
})();