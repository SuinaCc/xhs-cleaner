// ==UserScript==
// @name         小红书内容净化器（去广告 / 低质 / 旧帖 / 评论软广）
// @namespace    https://github.com/workbuddy/xhs-cleaner
// @version      1.4.0
// @description  在小红书网页版自动识别并遮盖变相广告、低质水文、陈旧笔记与评论区软广。v1.4 修复控制台成片报错与页面加载异常：仅在顶层框架执行，延迟到水合完成后介入；v1.3 改为布局零侵入遮罩。纯本地过滤，不上传任何数据。
// @author       WorkBuddy
// @match        https://www.xiaohongshu.com/*
// @match        https://xiaohongshu.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @updateURL    https://raw.githubusercontent.com/SuinaCc/xhs-cleaner/main/xhs-cleaner.user.js
// @downloadURL  https://raw.githubusercontent.com/SuinaCc/xhs-cleaner/main/xhs-cleaner.user.js
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  // v1.4：仅在顶层框架执行。小红书页面内含大量 iframe（埋点、AI Agent、广告等），
  // 在每个 iframe 里重写 fetch/XHR 会破坏其内嵌 SDK，表现为控制台成片 VMxxx Error。
  try {
    if (window.top !== window.self) return;
  } catch (e) {
    return; // 跨域访问 top 抛错时同样退出
  }

  /* ==================== 默认配置 ==================== */
  const DEFAULT_CONFIG = {
    enabled: true,
    rules: { ad: true, low: true, old: true, comment: true },
    maxAgeDays: 180,
    minLikes: 10,
    whitelistBypassAll: true,
    adKeywords: [
      '私信', '私聊', '丝信', '加我', '加v', '+v', 'vx', 'v信', '微信', 'wechat',
      '扫码', '二维码', '长按识别', '进群', '群聊', '主页简介', '看主页', '个人简介',
      '滴滴我', '扣1', '全网最低', '史上最', '秒杀', '清仓', '返场', '限时', '抢购',
      '白菜价', '骨折价', '一分钱', '0元', '免费领', '包邮', '定金', '预售', '优惠券',
      '领券', '下单', '购买链接', '点击链接', '橱窗', '小黄车', '一手货源', '厂家直供',
      '源头工厂', '批发', '招募', '代理', '副业', '兼职', '日入', '暴富', '稳赚',
      '旗舰店', '专卖店', '官方店', '代购', '淘宝', '拼多多', '京东', '微商'
    ],
    lowKeywords: [
      '震惊', '必看', '不看后悔', '谁能想到', '竟然', '惊呆', '万万没想到',
      '细思极恐', '速看', '删前速看', '收藏这一篇就够了', '我不允许还有人不知道',
      '离谱', '家人们谁懂', '谁懂啊', '求赞', '求关注', '互赞', '互关', '蹭热度',
      '水一下', '随便发发', '凑图', '绝绝子', '破防了'
    ],
    // ===== 评论区软广专用配置 =====
    commentKeywords: [
      '私信我', '私聊我', '私我', '丝我', '加我', '加v', '+v', 'vx', 'v信', '薇信',
      '威信', '微信', 'wechat', '扫码', '二维码', '进群', '看我主页', '看主页',
      '主页有', '主页简介', '滴滴我', '扣1', '联系我', '找我买', '我发你',
      '下单', '购买链接', '小黄车', '橱窗', '领券', '优惠券'
    ],
    commentShillKeywords: [
      '亲测', '亲测有效', '真的好用', '巨好用', '无限回购', '已回购', '回购了',
      '姐妹们冲', '冲冲冲', '闭眼入', '已入手', '入手了', '安利', '强烈推荐',
      '这个牌子', '同款', '我用的这个', '用了一个月', '用了半年', '真的会谢',
      '谁用谁知道', '挖到宝', '太好用了', '宝藏'
    ],
    commentAuthorPatterns: [
      '旗舰店', '官方', '专营店', '专卖店', '代理', '代购', '好物', '严选',
      '优选', '折扣', '特价', '工厂', '批发', '优选官'
    ],
    commentSpamThreshold: 3, // 相同内容指纹重复达到该次数视为刷屏
    whitelist: [] // 作者昵称，完全放行（笔记与评论均生效）
  };

  const STORE_KEY = 'xhs_cleaner_config_v1';
  const ALLOW_KEY = 'xhs_cleaner_allowed_session_v1';

  function loadConfig() {
    try {
      const raw = (typeof GM_getValue === 'function' && GM_getValue(STORE_KEY)) ||
        localStorage.getItem(STORE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
      const saved = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const merged = Object.assign(JSON.parse(JSON.stringify(DEFAULT_CONFIG)), saved, {
        rules: Object.assign({}, DEFAULT_CONFIG.rules, saved.rules || {})
      });
      return merged;
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    }
  }

  function saveConfig(cfg) {
    const raw = JSON.stringify(cfg);
    try { if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, raw); } catch (e) {}
    try { localStorage.setItem(STORE_KEY, raw); } catch (e) {}
  }

  let config = loadConfig();
  const metaMap = new Map();             // noteId -> {title, author, likes, time}
  const processedCards = new WeakSet();
  const processedComments = new WeakSet();
  const hiddenIds = new Set();
  const commentFingerprints = new Map(); // 评论内容指纹 -> 出现次数
  const stats = {
    scanned: 0, commentScanned: 0,
    ad: 0, low: 0, old: 0, comment: 0, unknownTime: 0
  };
  let allowed = new Set();
  try { allowed = new Set(JSON.parse(sessionStorage.getItem(ALLOW_KEY) || '[]')); } catch (e) {}
  function persistAllowed() {
    try { sessionStorage.setItem(ALLOW_KEY, JSON.stringify([...allowed])); } catch (e) {}
  }

  /* ==================== 工具函数 ==================== */
  function parseCount(text) {
    if (text == null) return 0;
    const s = String(text).trim();
    if (!s || /赞|收藏|分享|评论/.test(s) && !/\d/.test(s)) return 0;
    let m = s.match(/([\d.]+)\s*万/);
    if (m) return Math.round(parseFloat(m[1]) * 10000);
    m = s.match(/([\d.]+)\s*亿/);
    if (m) return Math.round(parseFloat(m[1]) * 1e8);
    m = s.match(/\d+/);
    return m ? parseInt(m[0], 10) : 0;
  }

  function parseTime(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number') {
      let n = value;
      if (n < 1e12) n *= 1000;
      return n;
    }
    const s = String(value).trim();
    if (/^\d{10,13}$/.test(s)) {
      let n = Number(s);
      if (n < 1e12) n *= 1000;
      return n;
    }
    const now = Date.now();
    if (/刚刚|just now/i.test(s)) return now;
    if (/昨天/.test(s)) return now - 864e5;
    if (/前天/.test(s)) return now - 1728e5;
    const unitMap = { '分钟': 6e4, '分': 6e4, 'min': 6e4, '小时': 36e5, '时': 36e5, 'h': 36e5,
      '天': 864e5, '周': 6048e5, '个月': 2592e6, '月': 2592e6, '年': 31536e6 };
    const m = s.match(/(\d+)\s*(分钟|个月|小时|周|天|分|时|月|年|min|h)/i);
    if (m) {
      const key = Object.keys(unitMap).find(k => k.toLowerCase() === m[2].toLowerCase());
      return now - Number(m[1]) * (unitMap[key] || 864e5);
    }
    let dm = s.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (dm) return new Date(+dm[1], +dm[2] - 1, +dm[3]).getTime();
    dm = s.match(/(\d{1,2})[-/.月](\d{1,2})[日号]?/);
    if (dm) {
      const d = new Date();
      d.setMonth(+dm[1] - 1, +dm[2]);
      if (d.getTime() > now) d.setFullYear(d.getFullYear() - 1);
      return d.getTime();
    }
    return null;
  }

  function splitWords(text) {
    return String(text || '').split(/[,，\n\r;；、]+/).map(s => s.trim()).filter(Boolean);
  }

  // 评论内容指纹：去掉所有非字母数字（含中文汉字保留），用于识别复制粘贴式刷屏
  function fingerprint(s) {
    try {
      return String(s || '').replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 18);
    } catch (e) {
      return String(s || '').replace(/[^\w\u4e00-\u9fa5]+/g, '').slice(0, 18);
    }
  }

  /* ==================== 网络层：被动采集元数据 ==================== */
  function ingest(obj, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 14) return;
    if (Array.isArray(obj)) {
      for (const item of obj) ingest(item, (depth || 0) + 1);
      return;
    }
    const nc = obj.noteCard || obj.note_card;
    if (nc) {
      const id = obj.id || obj.note_id || obj.noteId || nc.note_id || nc.noteId;
      if (id) {
        const user = nc.user || obj.user || {};
        const interact = nc.interactInfo || nc.interact_info || {};
        const prev = metaMap.get(String(id)) || {};
        const next = {
          title: nc.displayTitle || nc.display_title || nc.title || obj.title || prev.title || '',
          desc: nc.desc || nc.description || prev.desc || '',
          author: nc.user?.nickname || nc.user?.nickName || user.nickname || user.nickName || prev.author || '',
          likes: parseCount(interact.likedCount || interact.liked_count || interact.liked || prev.likes),
          time: parseTime(nc.time || nc.createTime || nc.create_time || obj.time || obj.create_time || obj.posted_at || prev.time)
        };
        metaMap.set(String(id), next);
      }
    }
    for (const k of Object.keys(obj)) {
      if (k !== 'noteCard' && k !== 'note_card') ingest(obj[k], (depth || 0) + 1);
    }
  }

  function tryIngestText(text) {
    if (!text || typeof text !== 'string') return;
    if (text.length > 3_000_000) return; // 超大响应直接跳过，避免解析阻塞主线程
    if (!/noteCard|note_card|displayTitle|display_title/.test(text)) return;
    try { ingest(JSON.parse(text), 0); } catch (e) {}
  }

  const U = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // v1.2 关键修复：仅对 API 响应做处理，彻底跳过图片/视频/字体等静态资源
  // 判断依据：请求 URL 含 /api/ 或响应 Content-Type 为 json。避免 clone().text() 拖垮图片加载。
  function isApiCall(url, res) {
    try {
      if (url && /\/api\//.test(url)) return true;
      if (res && res.headers && typeof res.headers.get === 'function') {
        const ct = res.headers.get('content-type') || '';
        return /json/i.test(ct);
      }
    } catch (e) {}
    return false;
  }

  // fetch：仅克隆 API 响应，静态资源零开销放行
  try {
    const origFetch = U.fetch;
    if (typeof origFetch === 'function') {
      U.fetch = function (...args) {
        const p = origFetch.apply(this, args);
        try {
          const reqUrl = typeof args[0] === 'string' ? args[0]
            : (args[0] && args[0].url) || '';
          // 只对完成的响应做轻量判断；clone().text() 仅留给 API/JSON 响应。
          // 图片/视频等静态资源不会产生 clone 或文本读取，零额外开销。
          Promise.resolve(p).then(res => {
            if (res && typeof res.clone === 'function' && isApiCall(reqUrl, res)) {
              res.clone().text().then(tryIngestText).catch(() => {});
            }
            return res;
          }).catch(() => {});
        } catch (e) {}
        return p;
      };
      U.fetch.__xcHooked = true;
    }
  } catch (e) {}

  // XHR：先装 open 记录 URL，再装 send 判断是否为 API
  try {
    const origOpen = U.XMLHttpRequest.prototype.open;
    U.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__xhsUrl = typeof url === 'string' ? url : '';
      return origOpen.call(this, method, url, ...rest);
    };
    const origSend = U.XMLHttpRequest.prototype.send;
    U.XMLHttpRequest.prototype.send = function (...args) {
      const url = this.__xhsUrl || '';
      if (isApiCall(url, null)) {
        this.addEventListener('load', function () {
          try {
            const ct = (this.getResponseHeader && this.getResponseHeader('content-type')) || '';
            if (!/json/i.test(ct)) return;
            tryIngestText(this.responseText || (typeof this.response === 'string' ? this.response : ''));
          } catch (e) {}
        });
      }
      return origSend.apply(this, args);
    };
  } catch (e) {}

  /* ==================== 笔记规则判定 ==================== */
  function checkNote(note) {
    if (!config.enabled) return null;
    const id = note.id;
    if (id && allowed.has(id)) return null;

    const author = note.author || '';
    const wl = config.whitelist.map(s => s.trim()).filter(Boolean);
    if (wl.some(name => author && (author.includes(name) || name.includes(author)))) return null;

    const text = ((note.title || '') + ' ' + (note.desc || '')).toLowerCase();
    const adWords = config.adKeywords.map(s => s.toLowerCase());
    const lowWords = config.lowKeywords.map(s => s.toLowerCase());
    const strongContact = ['私信', '私聊', '丝信', '加我', '加v', '+v', 'vx', 'v信', '微信', 'wechat',
      '扫码', '二维码', '长按识别', '进群', '主页简介', '看主页', '购买链接', '点击链接', '小黄车'];

    const hitAdStrong = strongContact.filter(w => text.includes(w));
    const hitAd = adWords.filter(w => text.includes(w));
    const hitLow = lowWords.filter(w => text.includes(w));
    const likes = note.likes == null ? -1 : note.likes;

    if (config.rules.ad && (hitAdStrong.length >= 1 || hitAd.length >= 2)) {
      return { category: 'ad', reason: '广告营销' + (hitAdStrong[0] || hitAd[0] ? '·' + (hitAdStrong[0] || hitAd[0]) : '') };
    }
    if (config.rules.low && hitLow.length >= 2 && likes >= 0 && likes < config.minLikes) {
      return { category: 'low', reason: '低质水文·' + hitLow[0] };
    }
    if (config.rules.low && /求赞|求关注|互赞|互关|蹭热度|水一下|随便发发|凑图/.test(text)) {
      return { category: 'low', reason: '低质水文' };
    }
    if (config.rules.low && likes === 0 && (note.title || '').trim().length <= 4) {
      return { category: 'low', reason: '低质水文·无互动' };
    }
    if (config.rules.old) {
      const t = parseTime(note.time);
      if (t != null) {
        const ageDays = (Date.now() - t) / 864e5;
        if (ageDays > config.maxAgeDays) {
          return { category: 'old', reason: '陈旧内容·' + Math.floor(ageDays) + '天前' };
        }
      } else {
        stats.unknownTime++;
      }
    }
    return null;
  }

  /* ==================== 评论软广判定 ==================== */
  function checkComment(c) {
    if (!config.enabled || !config.rules.comment) return null;
    const key = c.fingerprint;
    if (key && allowed.has('c:' + key)) return null;

    const text = c.content.toLowerCase();
    const author = (c.author || '').toLowerCase();

    // 白名单用户放行
    const wl = config.whitelist.map(s => s.trim().toLowerCase()).filter(Boolean);
    if (wl.some(name => author && (author.includes(name) || name.includes(author)))) return null;

    // 1) 强信号：导流联系方式 —— 命中 1 个即判定
    const hitContact = config.commentKeywords.filter(w => text.includes(w.toLowerCase()));
    if (hitContact.length >= 1) {
      return { category: 'comment', reason: '评论软广·导流「' + hitContact[0] + '」' };
    }

    // 2) 伪体验营销话术：命中 ≥2 个，且评论较短（长篇真实体验通常不是软广）
    const hitShill = config.commentShillKeywords.filter(w => text.includes(w.toLowerCase()));
    const isAdAccount = config.commentAuthorPatterns.some(p => author.includes(p.toLowerCase()));

    if (hitShill.length >= 2 && c.content.length <= 80) {
      return { category: 'comment', reason: '评论软广·营销话术「' + hitShill[0] + '」' };
    }
    // 3) 营销号昵称 + 任一营销信号
    if (isAdAccount && hitShill.length >= 1) {
      return { category: 'comment', reason: '评论软广·营销号「' + c.author + '」' };
    }
    if (isAdAccount && /(推荐|好用|入手|同款|链接|买|试试)/.test(text)) {
      return { category: 'comment', reason: '评论软广·营销号推销' };
    }

    // 4) 重复刷屏：相同内容指纹出现多次（复制粘贴式软广）
    if (key && key.length >= 6) {
      const cnt = (commentFingerprints.get(key) || 0) + 1;
      commentFingerprints.set(key, cnt);
      if (cnt >= config.commentSpamThreshold) {
        return { category: 'comment', reason: '评论刷屏·重复' + cnt + '次' };
      }
    }

    return null;
  }

  /* ==================== DOM 层：笔记卡片 ==================== */

  // v1.3 核心修复：不再 display:none 卡片、不再插入兄弟节点。
  // 小红书首页是瀑布流布局，卡片尺寸/位置由站点 JS 计算，隐藏或插入节点会让
  // 容器高度归零 → 图片懒加载永不触发 → 页面表现为一直"加载中"。
  // 现在改为在卡片内部叠加绝对定位遮罩：卡片原尺寸不变，页面布局完全不受影响。
  function concealCard(card, verdict, note) {
    if (!card.isConnected) return;
    // 自愈：遮罩被站点重渲染清掉时重建
    const existing = card.querySelector(':scope > .xhs-cleaner-mask');
    if (card.dataset.xcConcealed === '1' && existing) return;

    card.dataset.xcConcealed = '1';
    card.dataset.xcReason = verdict.reason || '已过滤';
    card.dataset.xcNoteId = note.id || '';
    card.dataset.xcTitle = (note.title || '').slice(0, 28);
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
    if (existing) existing.remove();

    const mask = document.createElement('div');
    mask.className = 'xhs-cleaner-mask';
    const box = document.createElement('div');
    box.className = 'xc-box';
    const label = document.createElement('span');
    label.className = 'xc-label';
    label.textContent = '已隐藏：' + verdict.reason;
    const btn = document.createElement('button');
    btn.className = 'xc-btn';
    btn.textContent = '仍要查看';
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (note.id) { allowed.add(note.id); persistAllowed(); }
      card.dataset.xcConcealed = '';
      mask.remove();
    };
    box.appendChild(label);
    if (note.title) {
      const sub = document.createElement('span');
      sub.className = 'xc-sub';
      sub.textContent = note.title.slice(0, 28);
      box.appendChild(sub);
    }
    box.appendChild(btn);
    mask.appendChild(box);
    // 阻断点击穿透到卡片链接
    mask.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
    card.appendChild(mask);
  }
  function extractFromCard(card) {
    const link = card.querySelector('a[href*="/explore/"], a[href*="/discovery/item/"], a.cover');
    let id = '';
    if (link) {
      const href = link.getAttribute('href') || '';
      const m = href.match(/\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/);
      if (m) id = m[1];
    }
    const titleEl = card.querySelector('.title span, .title, .footer .title, .title content');
    const authorEl = card.querySelector('.author .name, .author-wrapper .name, .name');
    const likeEl = card.querySelector('.like-wrapper .count, .count, .interactions .like .count');
    const meta = metaMap.get(id) || {};
    const text = card.innerText || '';
    return {
      id: id || (card.getAttribute('data-note-id') || ''),
      title: (titleEl && titleEl.textContent || meta.title || '').trim(),
      author: (authorEl && authorEl.textContent || meta.author || '').trim(),
      likes: likeEl ? parseCount(likeEl.textContent) : (meta.likes != null ? meta.likes : -1),
      time: meta.time != null ? meta.time : (text.match(/\d+\s*(?:天|个月|年|周)前|昨天|前天|\d{4}-\d{1,2}-\d{1,2}/) ? text : null)
    };
  }

  function scanCards() {
    if (!config.enabled) return;
    const cards = document.querySelectorAll('section.note-item, .note-item, .feeds-page .note-item');
    cards.forEach(card => {
      // 已遮盖的卡片：只做自愈（遮罩被站点重渲染清掉时重建），不重复判定
      if (card.dataset.xcConcealed === '1') {
        if (!card.querySelector(':scope > .xhs-cleaner-mask')) {
          concealCard(card, { reason: card.dataset.xcReason || '已过滤' },
            { id: card.dataset.xcNoteId || '', title: card.dataset.xcTitle || '' });
        }
        return;
      }
      if (processedCards.has(card)) return;
      if (!card.querySelector('.title, a.cover, a[href*="/explore/"]')) return;
      processedCards.add(card);
      stats.scanned++;
      const note = extractFromCard(card);
      const verdict = checkNote(note);
      if (verdict) {
        hiddenIds.add(note.id);
        stats[verdict.category]++;
        concealCard(card, verdict, note);
      }
    });
    updateBadge();
  }

  /* ==================== DOM 层：评论区 ==================== */
  function extractFromComment(el) {
    const contentEl = el.querySelector('.note-text, .ai-comment-text-container, .text-content, .desc');
    const nameEl = el.querySelector('.name');
    const userLink = el.querySelector('a[href*="/user/"]');
    const content = (contentEl ? contentEl.textContent : '').trim();
    const fp = fingerprint(content);
    return {
      content: content,
      author: (nameEl ? nameEl.textContent : '').trim(),
      fingerprint: fp
    };
  }

  // 评论同样改为覆盖式遮罩：不 display:none，避免改变评论列表高度影响分页/懒加载。
  function concealComment(el, verdict, c) {
    if (!el.isConnected) return;
    const existing = el.querySelector(':scope > .xhs-cleaner-cmask');
    if (el.dataset.xcConcealed === '1' && existing) return;
    el.dataset.xcConcealed = '1';
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    if (existing) existing.remove();
    const key = c.fingerprint || c.content.slice(0, 16);
    const mask = document.createElement('div');
    mask.className = 'xhs-cleaner-cmask';
    const label = document.createElement('span');
    label.className = 'xc-label';
    label.textContent = '已隐藏评论：' + verdict.reason;
    const btn = document.createElement('button');
    btn.className = 'xc-btn';
    btn.textContent = '仍要看';
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (key) { allowed.add('c:' + key); persistAllowed(); }
      el.dataset.xcConcealed = '';
      mask.remove();
    };
    mask.appendChild(label);
    mask.appendChild(btn);
    mask.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
    el.appendChild(mask);
  }

  function scanComments() {
    if (!config.enabled || !config.rules.comment) return;
    const items = document.querySelectorAll('.comment-item');
    items.forEach(el => {
      if (el.dataset.xcConcealed === '1') {
        if (!el.querySelector(':scope > .xhs-cleaner-cmask')) {
          concealComment(el, { reason: '已过滤' }, { content: '', fingerprint: '' });
        }
        return;
      }
      if (processedComments.has(el)) return;
      const contentEl = el.querySelector('.note-text, .ai-comment-text-container, .text-content, .desc');
      if (!contentEl) return;
      processedComments.add(el);
      const c = extractFromComment(el);
      if (!c.content) return;
      stats.commentScanned++;
      const verdict = checkComment(c);
      if (verdict) {
        stats.comment++;
        concealComment(el, verdict, c);
      }
    });
  }

  /* ==================== UI 面板 ==================== */
  let panel = null;
  function ensureStyle() {
    if (document.getElementById('xhs-cleaner-style')) return;
    const st = document.createElement('style');
    st.id = 'xhs-cleaner-style';
    st.textContent = `
      #xhs-cleaner-fab{position:fixed;right:20px;bottom:24px;z-index:2147483000;width:46px;height:46px;border-radius:50%;
        background:#ff2e4d;color:#fff;border:none;box-shadow:0 4px 16px rgba(255,46,77,.4);font-size:16px;cursor:pointer;}
      #xhs-cleaner-fab .badge{position:absolute;top:-6px;right:-6px;background:#333;color:#fff;border-radius:10px;
        font-size:10px;min-width:18px;height:18px;line-height:18px;text-align:center;padding:0 4px;}
      #xhs-cleaner-panel{position:fixed;right:20px;bottom:80px;z-index:2147483001;width:360px;max-height:72vh;overflow:auto;
        background:#fff;color:#333;border:1px solid #eee;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.18);
        padding:14px;font-size:13px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}
      #xhs-cleaner-panel h3{margin:0 0 10px;font-size:15px;}
      #xhs-cleaner-panel label{display:block;margin:7px 0;cursor:pointer;}
      #xhs-cleaner-panel textarea{width:100%;height:58px;box-sizing:border-box;font-size:12px;padding:6px;border:1px solid #ddd;border-radius:6px;resize:vertical;}
      #xhs-cleaner-panel input[type=number]{width:80px;padding:4px 6px;border:1px solid #ddd;border-radius:6px;}
      #xhs-cleaner-panel .row{display:flex;gap:8px;align-items:center;margin:6px 0;}
      #xhs-cleaner-panel button{background:#ff2e4d;color:#fff;border:none;border-radius:16px;padding:6px 14px;cursor:pointer;font-size:12px;}
      #xhs-cleaner-panel button.ghost{background:#f2f2f2;color:#555;}
      #xhs-cleaner-panel .tip{color:#999;font-size:11px;line-height:1.5;margin-top:8px;}
      #xhs-cleaner-panel .stats{background:#f8f8f8;border-radius:6px;padding:8px;font-size:12px;color:#666;}
      #xhs-cleaner-panel .sec{margin-top:10px;padding-top:8px;border-top:1px solid #eee;font-weight:600;font-size:12px;color:#555;}
      /* v1.3 覆盖式遮罩：绝对定位在卡片内部，不改变卡片尺寸与文档流 */
      .xhs-cleaner-mask{position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;
        background:rgba(250,250,250,.97);border-radius:inherit;padding:12px;box-sizing:border-box;cursor:default;}
      .xhs-cleaner-mask .xc-box{display:flex;flex-direction:column;align-items:center;gap:7px;text-align:center;}
      .xhs-cleaner-mask .xc-label{color:#888;font-size:12px;line-height:1.5;}
      .xhs-cleaner-mask .xc-sub{color:#bbb;font-size:11px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .xhs-cleaner-mask .xc-btn{border:1px solid #ff2e4d;color:#ff2e4d;background:#fff;border-radius:14px;
        padding:3px 12px;cursor:pointer;font-size:12px;}
      .xhs-cleaner-cmask{position:absolute;inset:0;z-index:20;display:flex;align-items:center;gap:8px;
        background:rgba(255,245,246,.97);border-radius:4px;padding:4px 10px;box-sizing:border-box;font-size:12px;cursor:default;}
      .xhs-cleaner-cmask .xc-label{color:#999;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .xhs-cleaner-cmask .xc-btn{border:1px solid #ff2e4d;color:#ff2e4d;background:#fff;border-radius:12px;
        padding:1px 8px;cursor:pointer;font-size:11px;flex-shrink:0;}
    `;
    document.head.appendChild(st);
  }

  function updateBadge() {
    const b = document.querySelector('#xhs-cleaner-fab .badge');
    if (b) b.textContent = String(stats.ad + stats.low + stats.old + stats.comment);
  }

  function buildPanel() {
    ensureStyle();
    panel = document.createElement('div');
    panel.id = 'xhs-cleaner-panel';
    panel.style.display = 'none';
    panel.innerHTML = `
      <h3>小红书内容净化器 v1.4</h3>
      <label><input type="checkbox" id="c-en" ${config.enabled ? 'checked' : ''}> 启用过滤</label>
      <div class="row">
        <label style="margin:0"><input type="checkbox" id="c-ad" ${config.rules.ad ? 'checked' : ''}> 广告</label>
        <label style="margin:0"><input type="checkbox" id="c-low" ${config.rules.low ? 'checked' : ''}> 低质</label>
        <label style="margin:0"><input type="checkbox" id="c-old" ${config.rules.old ? 'checked' : ''}> 旧帖</label>
        <label style="margin:0"><input type="checkbox" id="c-cm" ${config.rules.comment ? 'checked' : ''}> 评论软广</label>
      </div>
      <div class="row">隐藏发布超过 <input type="number" id="c-age" min="1" value="${config.maxAgeDays}"> 天的笔记</div>
      <div class="row">低质判定：点赞 &lt; <input type="number" id="c-likes" min="0" value="${config.minLikes}"> 且命中标题党词</div>
      <div class="row">评论刷屏阈值：重复 <input type="number" id="c-spam" min="2" value="${config.commentSpamThreshold}"> 次</div>
      <div class="sec">通用</div>
      <label>作者白名单（每行一个，完全放行）
        <textarea id="c-wl">${config.whitelist.join('\n')}</textarea>
      </label>
      <div class="sec">笔记</div>
      <label>广告/营销关键词（逗号分隔）
        <textarea id="c-adkw">${config.adKeywords.join(', ')}</textarea>
      </label>
      <label>低质水文关键词（逗号分隔）
        <textarea id="c-lowkw">${config.lowKeywords.join(', ')}</textarea>
      </label>
      <div class="sec">评论区</div>
      <label>导流联系方式（逗号分隔，命中 1 个即隐藏）
        <textarea id="c-cmkw">${config.commentKeywords.join(', ')}</textarea>
      </label>
      <label>伪体验营销话术（逗号分隔，命中 2 个即隐藏）
        <textarea id="c-cmsh">${config.commentShillKeywords.join(', ')}</textarea>
      </label>
      <label>营销号昵称特征（逗号分隔）
        <textarea id="c-cmnp">${config.commentAuthorPatterns.join(', ')}</textarea>
      </label>
      <div class="stats" id="c-stats"></div>
      <div class="row" style="margin-top:10px">
        <button id="c-save">保存并应用</button>
        <button id="c-reset" class="ghost">恢复默认</button>
        <button id="c-close" class="ghost">关闭</button>
      </div>
      <div class="tip">说明：① 旧帖过滤仅在接口返回发布时间时生效，推荐流卡片通常无时间。② 评论软广为启发式判断，可能误伤，点「仍要看」可单条放行。③ 评论为懒加载，向下滚动才会扫描新评论。④ 若页面异常卡慢，取消勾选「启用过滤」即可暂停过滤（首次需刷新生效）。</div>
    `;
    document.body.appendChild(panel);

    panel.querySelector('#c-close').onclick = () => { panel.style.display = 'none'; };
    panel.querySelector('#c-save').onclick = () => {
      config.enabled = panel.querySelector('#c-en').checked;
      config.rules.ad = panel.querySelector('#c-ad').checked;
      config.rules.low = panel.querySelector('#c-low').checked;
      config.rules.old = panel.querySelector('#c-old').checked;
      config.rules.comment = panel.querySelector('#c-cm').checked;
      config.maxAgeDays = Math.max(1, Number(panel.querySelector('#c-age').value) || 180);
      config.minLikes = Math.max(0, Number(panel.querySelector('#c-likes').value) || 0);
      config.commentSpamThreshold = Math.max(2, Number(panel.querySelector('#c-spam').value) || 3);
      config.whitelist = panel.querySelector('#c-wl').value.split(/\n+/).map(s => s.trim()).filter(Boolean);
      config.adKeywords = splitWords(panel.querySelector('#c-adkw').value);
      config.lowKeywords = splitWords(panel.querySelector('#c-lowkw').value);
      config.commentKeywords = splitWords(panel.querySelector('#c-cmkw').value);
      config.commentShillKeywords = splitWords(panel.querySelector('#c-cmsh').value);
      config.commentAuthorPatterns = splitWords(panel.querySelector('#c-cmnp').value);
      saveConfig(config);
      location.reload();
    };
    panel.querySelector('#c-reset').onclick = () => {
      config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
      saveConfig(config);
      location.reload();
    };
    updateStatsPanel();
  }

  function updateStatsPanel() {
    const el = document.getElementById('c-stats');
    if (!el) return;
    el.textContent = `扫描 笔记${stats.scanned}/评论${stats.commentScanned} · 广告${stats.ad} · 低质${stats.low} · 旧帖${stats.old} · 评论软广${stats.comment} · 时间未知${stats.unknownTime}`;
  }

  function initUI() {
    ensureStyle();
    const fab = document.createElement('button');
    fab.id = 'xhs-cleaner-fab';
    fab.title = '小红书内容净化器';
    fab.textContent = '净';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = '0';
    fab.appendChild(badge);
    fab.onclick = () => {
      if (!panel) buildPanel();
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      updateStatsPanel();
    };
    document.body.appendChild(fab);
  }

  /* ==================== 自诊断 ==================== */
  // 在页面控制台执行 __xhsCleanerDiag() 可查看：执行帧、钩子状态、卡片数、
  // 媒体总数与已加载数（mediaLoaded 远小于 media 说明图片确实没加载）。
  function exposeDiagnostics() {
    try {
      U.__xhsCleanerDiag = function () {
        const cards = document.querySelectorAll('.note-item');
        const media = document.querySelectorAll('.note-item img, .note-item video, .cover img');
        let loaded = 0;
        media.forEach(el => {
          if (el.tagName === 'IMG') { if (el.complete && el.naturalWidth > 0) loaded++; }
          else if (el.readyState >= 2) loaded++;
        });
        return {
          version: '1.4.0',
          frame: window.top === window.self ? 'top' : 'iframe',
          enabled: config.enabled,
          rules: Object.assign({}, config.rules),
          hooks: { fetch: !!(U.fetch && U.fetch.__xcHooked) },
          dom: {
            noteItems: cards.length,
            concealedCards: document.querySelectorAll('.xhs-cleaner-mask').length,
            commentItems: document.querySelectorAll('.comment-item').length,
            concealedComments: document.querySelectorAll('.xhs-cleaner-cmask').length,
            media: media.length,
            mediaLoaded: loaded
          },
          stats: Object.assign({}, stats)
        };
      };
      U.__xhsCleanerOff = function () {
        try {
          config.enabled = false;
          document.querySelectorAll('.xhs-cleaner-mask, .xhs-cleaner-cmask').forEach(n => n.remove());
          document.querySelectorAll('[data-xc-concealed]').forEach(n => { n.dataset.xcConcealed = ''; });
        } catch (e) {}
        return '已临时关闭过滤（刷新页面即恢复原状）';
      };
    } catch (e) {}
  }

  /* ==================== 启动 ==================== */
  // 扫描调度：节流合并 + 后台标签页跳过 + 忽略自身节点引起的 DOM 变动，
  // 避免扫描 → 插入遮罩 → 再次触发扫描的自我循环。
  let scanScheduled = false;

  function isOurNode(node) {
    if (!node || node.nodeType !== 1) return true;
    const cls = node.classList;
    if (cls && (cls.contains('xhs-cleaner-mask') || cls.contains('xhs-cleaner-cmask'))) return true;
    return node.id === 'xhs-cleaner-fab' || node.id === 'xhs-cleaner-panel' || node.id === 'xhs-cleaner-style';
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      if (document.hidden) return;
      try { scanCards(); scanComments(); } catch (e) {}
    }, 500);
  }

  function start() {
    exposeDiagnostics();
    initUI();
    try { ingest(U.__INITIAL_STATE__, 0); } catch (e) {}
    setTimeout(() => {
      try { ingest(U.__INITIAL_STATE__, 0); } catch (e) {}
      scheduleScan();
    }, 1500);
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const nodes = m.addedNodes.length ? m.addedNodes : m.removedNodes;
        for (const node of nodes) {
          if (!isOurNode(node)) { scheduleScan(); return; }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
    // 低频兜底：5 秒一次（替代 3 秒），配合 500ms 节流
    setInterval(scheduleScan, 5000);
    setInterval(updateStatsPanel, 3000);
  }

  // 延迟介入：等首屏 SSR 水合完成后再扫描与添加遮罩，避免 "Hydration ... mismatches"。
  function boot() {
    setTimeout(() => {
      try { start(); } catch (e) {}
    }, 1800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
