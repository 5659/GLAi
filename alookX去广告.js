// @namespace    betterx-lite
// @version      2.2
// @description  X：隐藏广告和黄推、自动展开“显示更多”、点推文在新标签页打开、隐藏底部标签（原生 JS，兼容 Alook）
// @match        *://x.com/*
// @match        *://twitter.com/*
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  /* ================= 开关与配置 ================= */
  const DEBUG = false;          // 左上角显示状态小黑条；确认没问题后改成 false
  const HIDE_ADS = true;       // 隐藏广告/推广帖
  const HIDE_PORN = true;      // 隐藏黄推
  const AUTO_EXPAND = true;    // 自动展开“显示更多”
  const NEW_TAB = true;        // 点推文在新标签页打开
  const HIDE_TABS = true;      // 隐藏底部标签

  const THRESHOLD = 2;         // 黄推判定分数，越小越激进
  const WHITELIST = [          // 白名单（用户名，不带 @，小写）
    // 'someone',
  ];
  const HIDDEN_TABS = ['/explore', '/i/grok', '/notifications', '/messages']; // 要隐藏的底部标签

  const STRONG = [
    '约炮', '裸聊', '空降', '楼凤', '上门服务', '同城约', '福利姬',
    'onlyfans', '做爱', '援交', '包夜', '外围', '私密群', '炮友', '无码'
  ];
  const WEAK = [
    '福利', '色色', '同城', '加v', '加微', '看我主页', '点我主页',
    '内射', '寂寞', '小姐姐', '资源', '18+', '🔞'
  ];
  const EMOJI = ['🍑', '💦', '👅', '🍆', '🥵', '😘', '🔥'];
  /* ============================================== */

  const stat = { total: 0, ads: 0, porn: 0, ev: 0, expanded: 0, last: '已运行', chain: '', err: '' };
  let adsPaused = false;

  /* ---------- 小黑条 ---------- */
  let badge = null;
  function updateBadge() {
    if (!DEBUG) return;
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText =
        'position:fixed;top:60px;left:6px;z-index:2147483647;background:rgba(0,0,0,.75);' +
        'color:#fff;font:11px/1.3 monospace;padding:3px 6px;border-radius:6px;pointer-events:none;max-width:85vw;';
      (document.body || document.documentElement).appendChild(badge);
    }
    badge.textContent =
      'BX 推文' + stat.total + ' 广告' + stat.ads + (adsPaused ? '(已暂停)' : '') +
      ' 黄推' + stat.porn + ' 展开' + stat.expanded + ' | ' + stat.last +
      (stat.chain ? ' | 隐藏层级:' + stat.chain : '') +
      (stat.err ? ' 错误:' + stat.err : '');
  }
  function say(msg) { stat.last = msg; updateBadge(); }

  /* ---------- 隐藏底部标签 ---------- */
  if (HIDE_TABS && HIDDEN_TABS.length) {
    const style = document.createElement('style');
    style.textContent =
      HIDDEN_TABS.map((h) => 'nav a[href="' + h + '"]').join(',') + '{display:none !important;}';
    (document.head || document.documentElement).appendChild(style);
  }

  /* ---------- 工具 ---------- */
  function getText(el) { return el ? (el.textContent || '') : ''; }

  // 找到要隐藏的“整条推文外壳”：从 article 往外爬，直到外层有多个兄弟为止
  function hideTarget(article) {
    let el = article;
    for (let i = 0; i < 6; i++) {
      if (el.matches('[data-testid="cellInnerDiv"]')) break;
      const p = el.parentElement;
      if (!p || p === document.body) break;
      if (p.matches('[data-testid="cellInnerDiv"]')) { el = p; break; }
      if (p.children.length > 1) break;
      if (p.matches('section, main, [role="region"], [aria-label], [data-testid="primaryColumn"]')) break;
      el = p;
    }
    return el;
  }

  function describe(article, top) {
    const parts = [];
    let el = article;
    for (let i = 0; i < 7 && el; i++) {
      const id = el.getAttribute && el.getAttribute('data-testid');
      parts.push(el.tagName.toLowerCase() + (id ? '[' + id + ']' : ''));
      if (el === top) break;
      el = el.parentElement;
    }
    return parts.join('>');
  }

  function hide(article) {
    const top = hideTarget(article);
    top.style.setProperty('display', 'none', 'important');
    const cell = article.closest('[data-testid="cellInnerDiv"]');
    if (cell) cell.style.setProperty('display', 'none', 'important');
    article.style.setProperty('display', 'none', 'important');
    article.setAttribute('data-bxl-hid', '1');
    article.setAttribute('data-bxl-done', '1');
    if (DEBUG) stat.chain = describe(article, top);
  }

  /* ---------- 广告 / 黄推判断 ---------- */
  const CTA_RE = /^(了解更多|了解详情|了解詳情|立即购买|立即購買|learn more|shop now|install|download|sign up|apply now|詳細を見る|今すぐ購入)$/i;
  const AD_RE = /的广告|的廣告|の広告|广告$|廣告$|^ad$|^promoted|^sponsored|推广$|推廣$|プロモーション/i;

  function isAd(article) {
    // 方法一：没有发布时间 = 广告（真正的推文都有 time 元素）
    if (article.querySelector('[data-testid="User-Name"]') && !article.querySelector('time')) return true;
    // 方法二、三：正文和互动栏以外，出现“广告”标记，或“了解更多”之类的行动按钮
    const nodes = article.querySelectorAll('span, div');
    for (const s of nodes) {
      if (s.children.length > 2) continue;
      if (s.closest('[data-testid="tweetText"], [role="group"]')) continue;
      const t = (s.textContent || '').trim();
      if (!t || t.length > 40) continue;
      if (AD_RE.test(t)) return true;
      if (s.children.length === 0 && CTA_RE.test(t)) return true;
    }
    return false;
  }

  function getHandle(article) {
    const a = article.querySelector('[data-testid="User-Name"] a[href^="/"]');
    if (!a) return '';
    return (a.getAttribute('href') || '').replace('/', '').split('/')[0].toLowerCase();
  }

  function pornScore(article) {
    const name = getText(article.querySelector('[data-testid="User-Name"]'));
    const body = getText(article.querySelector('[data-testid="tweetText"]'));
    const all = (name + ' ' + body).toLowerCase();
    let score = 0;
    for (const k of STRONG) if (all.includes(k.toLowerCase())) score += 2;
    for (const k of WEAK) if (all.includes(k.toLowerCase())) score += 1;
    let emojiCount = 0;
    for (const e of EMOJI) emojiCount += all.split(e).length - 1;
    if (emojiCount >= 3) score += 1;
    if (/t\.me\/|telegram\.me\//i.test(all)) score += 1;
    return score;
  }

  function filterArticle(article) {
    if (article.getAttribute('data-bxl-done')) return;

    // 每条推文最多检查 30 次，因为内容可能是慢慢渲染出来的
    const n = (parseInt(article.getAttribute('data-bxl'), 10) || 0) + 1;
    article.setAttribute('data-bxl', String(n));
    if (n >= 30) article.setAttribute('data-bxl-done', '1');

    const handle = getHandle(article);
    if (handle && WHITELIST.includes(handle)) {
      article.setAttribute('data-bxl-done', '1');
      return;
    }

    // 前两轮先等内容渲染完，避免把还没加载完的推文误判成广告
    if (HIDE_ADS && !adsPaused && n >= 3) {
      if (!article.hasAttribute('data-bxl-ev')) {
        article.setAttribute('data-bxl-ev', '1');
        stat.ev++;
      }
      if (isAd(article)) {
        hide(article);
        stat.ads++;
        // 保险：被判成广告的比例高得离谱，说明 X 改版了，自动暂停
        if (stat.ev >= 50 && stat.ads / stat.ev > 0.85) adsPaused = true;
        return;
      }
    }
    if (HIDE_PORN && pornScore(article) >= THRESHOLD) {
      hide(article);
      stat.porn++;
    }
  }

  /* ---------- 自动展开“显示更多” ---------- */
  const SM_LABEL = /^(显示更多|顯示更多|show more)$/i;
  const SM_QUICK = /显示更多|顯示更多|show more/i;

  function fire(el, type) {
    const Ev = type.indexOf('pointer') === 0 && window.PointerEvent ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ev(type, {
      bubbles: true, cancelable: true, view: window,
      pointerType: 'touch', isPrimary: true
    }));
  }
  function tap(el) {
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => fire(el, t));
  }

  function expandIn(article) {
    if (!SM_QUICK.test(article.textContent || '')) return; // 没有该文字的推文直接跳过
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return SM_LABEL.test((node.nodeValue || '').trim()) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    let node;
    while ((node = walker.nextNode())) {
      const s = node.parentElement;
      if (!s) continue;
      // 同一个按钮最多尝试 5 次，每次换一种点法，间隔 1.2 秒
      const tries = parseInt(s.getAttribute('data-bx-try'), 10) || 0;
      if (tries >= 5) continue;
      const last = parseInt(s.getAttribute('data-bx-t'), 10) || 0;
      if (Date.now() - last < 1200) continue;
      s.setAttribute('data-bx-try', String(tries + 1));
      s.setAttribute('data-bx-t', String(Date.now()));
      stat.expanded++;

      const target = s.closest('a, [role="button"], [role="link"], button') || s;
      if (tries === 0) s.click();
      else if (tries === 1) tap(target);
      else if (tries === 2) tap(s);
      else if (tries === 3) tap(s.parentElement || s);
      else target.click();
    }
  }

  /* ---------- 清理空白格子（避免多余的分隔线） ---------- */
  // 判断格子里是否还有“看得见”的内容（被隐藏的推文不算）
  function visibleContent(c) {
    if ((c.innerText || '').trim()) return true;
    const items = c.querySelectorAll('img, video, canvas, svg, article');
    for (const m of items) {
      if (m.getClientRects().length > 0) return true;
    }
    return false;
  }

  function cleanEmpty() {
    // 之前被当成空白而隐藏的格子，如果后来又有新推文出现，就恢复显示
    document.querySelectorAll('[data-bxe-hid]').forEach((c) => {
      if (c.querySelector('article:not([data-bxl-hid])')) {
        c.style.removeProperty('display');
        c.removeAttribute('data-bxe-hid');
        c.removeAttribute('data-bxe');
      }
    });

    document.querySelectorAll('[data-testid="cellInnerDiv"]').forEach((c) => {
      if (c.style.display === 'none') return;
      if (visibleContent(c)) { c.removeAttribute('data-bxe'); return; }
      const n = (parseInt(c.getAttribute('data-bxe'), 10) || 0) + 1;
      c.setAttribute('data-bxe', String(n));
      if (n >= 10) {
        c.style.setProperty('display', 'none', 'important');
        c.setAttribute('data-bxe-hid', '1');
      }
    });
  }

  /* ---------- 主循环：一个监听 + 一个定时器 ---------- */
  function scan() {
    if (HIDE_ADS || HIDE_PORN) cleanEmpty();

    const articles = document.querySelectorAll('article');
    stat.total = articles.length;
    articles.forEach((article) => {
      if (article.hasAttribute('data-bxl-hid')) return;
      if (AUTO_EXPAND) expandIn(article);
      if (HIDE_ADS || HIDE_PORN) filterArticle(article);
    });

    if (HIDE_ADS && !adsPaused) {
      document.querySelectorAll('[data-testid="placementTracking"]:not([data-bxl])').forEach((el) => {
        el.setAttribute('data-bxl', '1');
        const cell = el.closest('[data-testid="cellInnerDiv"]');
        if (cell) cell.style.setProperty('display', 'none', 'important');
      });
    }
  }

  let timer = null;
  function schedule() {
    if (timer || document.hidden) return; // 页面在后台时不做事
    timer = setTimeout(() => {
      timer = null;
      try { scan(); } catch (e) { stat.err = String((e && e.message) || e).slice(0, 40); }
      updateBadge();
    }, 300);
  }

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(schedule, 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
  schedule();

  /* ---------- 点推文在新标签页打开 ---------- */
  if (NEW_TAB) {
    const STATUS_RE = /^\/([^\/?#]+)\/status\/(\d+)/;           // 含 /analytics、/photo 等后缀
    const STATUS_EXACT = /^\/([^\/?#]+)\/status\/(\d+)\/?$/;    // 只有推文本身
    const INTERACTIVE = 'a, button, [role="button"], [role="link"], [role="group"], video, [data-testid="tweetPhoto"], [data-testid="User-Name"], input, textarea';

    // 这个 a 标签本身就是“推文链接”（透明覆盖层、时间链接等）时，返回地址
    function statusUrlOfAnchor(a) {
      let path = '';
      try { path = new URL(a.href, location.origin).pathname; } catch (e) { return ''; }
      const m = STATUS_EXACT.exec(path);
      return m ? location.origin + '/' + m[1] + '/status/' + m[2] : '';
    }

    function getStatusUrl(article) {
      const t = article.querySelector('time');
      const ta = t && t.closest('a[href*="/status/"]');
      if (ta) return ta.href;
      let best = '';
      for (const a of article.querySelectorAll('a[href]')) {
        let path = '';
        try { path = new URL(a.href, location.origin).pathname; } catch (e) { continue; }
        const m = STATUS_RE.exec(path);
        if (!m) continue;
        const url = location.origin + '/' + m[1] + '/status/' + m[2];
        if (/\/analytics\/?$/.test(path)) return url;
        if (!best) best = url;
      }
      return best;
    }

    // 找到点击位置上“真正的”可交互元素；把包住整条推文的外层链接忽略掉
    function realInteractive(target, article) {
      let el = target.closest(INTERACTIVE);
      while (el) {
        if (!article.contains(el) || el === article) return null;
        const isWrapper =
          el.querySelector('[data-testid="tweetText"]') ||
          el.querySelector('[data-testid="User-Name"]') ||
          el.querySelector('[role="group"]');
        if (!isWrapper) return el;
        el = el.parentElement ? el.parentElement.closest(INTERACTIVE) : null;
      }
      return null;
    }

    function openNew(url) {
      let w = null;
      try { w = window.open(url, '_blank'); } catch (e) { /* 忽略 */ }
      if (!w) {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    }

    function go(e, url) {
      try {
        if (new URL(url).pathname === location.pathname) { say('已在该推文页'); return; }
      } catch (err) { return; }
      e.preventDefault();
      e.stopPropagation();
      say('新标签页打开');
      openNew(url);
    }

    document.addEventListener('click', function (e) {
      if (!e.isTrusted) return; // 忽略脚本模拟的点击（比如自动展开“显示更多”）

      const target = e.target;
      if (!target || !target.closest) return;
      const article = target.closest('article');
      if (!article) return;

      // 点到“显示更多”“显示翻译”这类文字时保持原样
      const txt = (target.textContent || '').trim();
      if (txt.length <= 8 && /显示更多|顯示更多|显示翻译|显示原文|show more|show translation|show original/i.test(txt)) {
        say('点到了文字按钮，保持原样');
        return;
      }

      const hit = realInteractive(target, article);
      if (hit) {
        const a = hit.tagName === 'A' ? hit : hit.closest('a');
        const u = a ? statusUrlOfAnchor(a) : '';
        if (u) { go(e, u); return; }
        say('点到了' + hit.tagName.toLowerCase() + '，保持原样');
        return;
      }

      const url = getStatusUrl(article);
      if (!url) {
        say('没找到推文链接 (a标签' + article.querySelectorAll('a[href]').length + '个，time' + article.querySelectorAll('time').length + '个)');
        return;
      }
      go(e, url);
    }, true);
  }

  updateBadge();
})();
