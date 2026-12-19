// ==UserScript==
// @name         洛谷推广图替换为 Bilibili 播放器
// @namespace    http://tampermonkey.net/
// @version      1.1
// @description  将洛谷“洛谷推荐”广告位替换为可切换 bvid 的 Bilibili iframe 播放器
// @match        https://www.luogu.com.cn/*
// @match        https://www.luogu.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const DEFAULT_BVID = 'BV1AGmZzTEWR';
    const STORAGE_KEY = 'luogu_bili_replace_bvid';

    function getSavedBvid() {
        try {
            return localStorage.getItem(STORAGE_KEY) || DEFAULT_BVID;
        } catch {
            return DEFAULT_BVID;
        }
    }

    function saveBvid(bvid) {
        try {
            localStorage.setItem(STORAGE_KEY, bvid);
        } catch {
            // 忽略存储异常
        }
    }

    function extractBvid(raw) {
        const value = raw.trim();
        const match = value.match(/BV[0-9A-Za-z]+/);
        return match ? match[0] : value;
    }

    function buildPlayerUrl(bvid) {
        return `//player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}`;
    }

    function findTargetAnchors() {
        // 1. 优先精确匹配属性
        const byAttr = document.querySelectorAll(
            'a[data-v-12b24cc3][data-v-04a8de04][target="_blank"][disabled="false"]:has(> img[data-v-04a8de04])'
        );
        if (byAttr.length > 0) return Array.from(byAttr);

        // 2. 兜底：匹配带有“洛谷推荐”广告图标 (rectangle-ad) 的父容器里的图片链接
        const result = [];
        document.querySelectorAll('svg[data-icon="rectangle-ad"]').forEach((svg) => {
            const container = svg.closest('div');
            if (!container) return;
            const anchor = container.querySelector('a[target="_blank"]:has(> img)');
            if (anchor) result.push(anchor);
        });
        return result;
    }

    function replaceTarget(anchor) {
        if (!anchor || anchor.dataset.biliReplaced === 'true') return;
        anchor.dataset.biliReplaced = 'true';

        const currentBvid = getSavedBvid();

        const wrapper = document.createElement('div');
        wrapper.className = 'lg-bili-wrapper';
        wrapper.style.cssText = 'width: 100%; display: flex; flex-direction: column; gap: 6px;';

        const iframe = document.createElement('iframe');
        iframe.src = buildPlayerUrl(currentBvid);
        iframe.setAttribute('scrolling', 'no');
        iframe.setAttribute('border', '0');
        iframe.setAttribute('frameborder', 'no');
        iframe.setAttribute('framespacing', '0');
        iframe.setAttribute('allowfullscreen', 'true');
        iframe.style.cssText =
            'width: 100%; aspect-ratio: 16 / 9; display: block; border: 0; border-radius: 4px;';

        const input = document.createElement('input');
        input.type = 'text';
        input.value = currentBvid;
        input.placeholder = '输入 bvid 或 B站视频链接';
        input.style.cssText = [
            'width: 100%',
            'padding: 4px 8px',
            'font-size: 13px',
            'line-height: 1.4',
            'border: 1px solid #d9d9d9',
            'border-radius: 4px',
            'background: #fff',
            'color: #333',
            'outline: none',
            'box-sizing: border-box',
        ].join(';');

        const applyBvid = () => {
            const bvid = extractBvid(input.value);
            if (!bvid) return;
            input.value = bvid;
            saveBvid(bvid);
            iframe.src = buildPlayerUrl(bvid);
        };

        input.addEventListener('change', applyBvid);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                applyBvid();
            }
        });

        wrapper.appendChild(iframe);
        wrapper.appendChild(input);

        anchor.replaceWith(wrapper);
    }

    function scan() {
        findTargetAnchors().forEach(replaceTarget);
    }

    scan();

    const observer = new MutationObserver(scan);
    observer.observe(document.body, {
        childList: true,
        subtree: true,
    });
})();