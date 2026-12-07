// ==UserScript==
// @name         小红书内容净化器（去广告 / 低质 / 旧帖 / 评论软广）
// @namespace    https://github.com/workbuddy/xhs-cleaner
// @version      1.6.0
// @description  在小红书网页版自动识别并遮盖变相广告、低质水文、陈旧笔记与评论区软广。v1.6 性能修复：去掉 innerText 强制布局、遍历加节点预算、扫描分批限流，并新增"轻量模式"排查卡顿。纯本地过滤，不上传任何数据。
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
    netHook: false, // 面板可开：持续读取接口响应（可能影响加载，默认关）
    netHookOnce: true, // 内建：仅读取首个 feed 响应获取发布时间，抓完立即还原 fetch，风险极低
    countOnly: false, // 轻量模式：只统计不遮罩，用于排查卡顿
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
  let showAll = false; // 面板临时开关：不持久化，勾选即移除全部遮罩并暂停过滤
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
  // v1.6：遍历带节点预算。__INITIAL_STATE__ / feed 响应可能有数万节点，
  // 无上限递归会直接冻结主线程（这是本轮卡顿的主因之一）。
  const INGEST_BUDGET = 4000;
  let ingestBudget = INGEST_BUDGET;

  function ingestRoot(obj) {
    ingestBudget = INGEST_BUDGET;
    ingest(obj, 0);
  }

  function ingest(obj, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 10) return;
    if (--ingestBudget < 0) return; // 预算耗尽立即收手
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
    if (text.length > 1_200_000) return; // 超大响应直接跳过
    if (!/noteCard|note_card|displayTitle|display_title/.test(text)) return;
    try { ingestRoot(JSON.parse(text)); } catch (e) {}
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

  // v1.5：网络钩子默认不安装。读取接口响应（clone + text + 深度遍历 JSON）在
  // 大数据流 / SSE 长连接场景会持续占用主线程与内存，是页面卡死的首要嫌疑。
  // 只有用户在面板显式开启「增强识别」时才挂钩；DOM 层已能覆盖绝大部分判定。
  // onceOnly = true 时：只等第一个 feed 响应，读完后立刻把 fetch 还原成原生实现，
  // 后续请求零开销；若 30 秒内没等到 feed 响应也同样还原，绝不长期挂钩。
  function installNetHooks(onceOnly) {
    // fetch：只读克隆 API 响应，静态资源零开销放行
    try {
      const origFetch = U.fetch;
      if (typeof origFetch === 'function') {
        let spent = false;
        U.fetch = function (...args) {
          const p = origFetch.apply(this, args);
          if (onceOnly && spent) return p;
          try {
            const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
            Promise.resolve(p).then(res => {
              if (!res || typeof res.clone !== 'function' || !isApiCall(reqUrl, res)) return res;
              if (onceOnly) {
                if (!/feed|recommend|homefeed|note/i.test(reqUrl)) return res;
                spent = true;
                U.fetch = origFetch; // 抓到首个 feed 响应即还原
              }
              res.clone().text().then(tryIngestText).catch(() => {});
              return res;
            }).catch(() => {});
          } catch (e) {}
          return p;
        };
        U.fetch.__xcHooked = true;
        if (onceOnly) {
          setTimeout(() => {
            if (!spent) { spent = true; try { U.fetch = origFetch; } catch (e) {} }
          }, 30000);
        }
      }
    } catch (e) {}

    if (onceOnly) return; // 一次性模式不装 XHR 钩子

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
  } // installNetHooks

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

  // v1.5：纯 CSS 遮罩。不插入任何节点、不重建、不监听重渲染 —— 零循环风险。
  // 只给卡片打一个 class + data 属性，遮罩由 CSS ::after 渲染：
  // 卡片尺寸与文档流完全不变，图片懒加载不受影响。
  // 站点重渲染最多把 class 清掉（漏遮一张），绝不会形成"清除→重建"的死循环。
  function concealCard(card, verdict, note) {
    if (!card.isConnected) return;
    if (card.classList.contains('xc-hidden')) return;
    card.classList.add('xc-hidden');
    try {
      card.dataset.xcReason = '已隐藏：' + (verdict.reason || '已过滤');
      if (note && note.id) card.dataset.xcNoteId = note.id;
      if (note && note.title) card.dataset.xcTitle = note.title.slice(0, 28);
    } catch (e) {}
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
    // textContent 而不是 innerText：innerText 会强制同步布局计算，
    // 对几百张卡片逐张调用会直接拖死主线程。
    const text = card.textContent || '';
    // 只把「匹配到的时间片段」交给 parseTime，而不是整段卡片文本；
    // 整段传参会让 parseTime 误抓标题里的数字（例如评分 4.5、价格 1999）。
    const timeText = extractTimeText(card, text);
    return {
      id: id || (card.getAttribute('data-note-id') || ''),
      title: (titleEl && titleEl.textContent || meta.title || '').trim(),
      author: (authorEl && authorEl.textContent || meta.author || '').trim(),
      likes: likeEl ? parseCount(likeEl.textContent) : (meta.likes != null ? meta.likes : -1),
      time: meta.time != null ? meta.time : timeText
    };
  }

  // 从卡片里找发布时间：优先专用时间元素，再退回全文精确匹配。
  function extractTimeText(card, text) {
    const TIME_RE = /(\d+\s*(?:秒|分钟|小时|天|周|个月|年)前|刚刚|昨天|前天|今天|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}|\d{1,2}[-/.月]\d{1,2}[日号])/;
    // 只用具体类名选择器：`[class*="time"]` 这类属性子串匹配无法走索引，
    // 每张卡都遍历整棵子树，是另一个隐形性能杀手。
    const el = card.querySelector('.time, .date, .publish-time, .bottom .time, .footer .time');
    if (el) {
      const m = (el.textContent || '').match(TIME_RE);
      if (m) return m[1];
    }
    const m = text.match(TIME_RE);
    return m ? m[1] : null;
  }

  function scanCards() {
    if (!config.enabled || showAll) return;
    const cards = document.querySelectorAll('.note-item');
    let budget = 200; // 每轮最多处理的新卡片，滚动时分批消化，避免单次长任务
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (card.classList.contains('xc-hidden')) continue;
      if (processedCards.has(card)) continue;
      if (--budget < 0) break;
      if (!card.querySelector('.title, a.cover, a[href*="/explore/"]')) continue;
      processedCards.add(card);
      stats.scanned++;
      const note = extractFromCard(card);
      const verdict = checkNote(note);
      if (verdict) {
        hiddenIds.add(note.id);
        stats[verdict.category]++;
        if (!config.countOnly) concealCard(card, verdict, note);
      }
    }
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

  // 评论同样用纯 CSS 遮罩，保留高度，不影响分页/懒加载。
  function concealComment(el, verdict, c) {
    if (!el.isConnected) return;
    if (el.classList.contains('xc-chidden')) return;
    el.classList.add('xc-chidden');
    try { el.dataset.xcReason = '已隐藏评论：' + (verdict.reason || '已过滤'); } catch (e) {}
    if (c && (c.fingerprint || c.content)) {
      try { el.dataset.xcKey = c.fingerprint || String(c.content).slice(0, 16); } catch (e) {}
    }
  }

  function scanComments() {
    if (!config.enabled || showAll || !config.rules.comment) return;
    const items = document.querySelectorAll('.comment-item');
    let budget = 300;
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      if (el.classList.contains('xc-chidden')) continue;
      if (processedComments.has(el)) continue;
      if (--budget < 0) break;
      const contentEl = el.querySelector('.note-text, .ai-comment-text-container, .text-content, .desc');
      if (!contentEl) continue;
      processedComments.add(el);
      const c = extractFromComment(el);
      if (!c.content) continue;
      stats.commentScanned++;
      const verdict = checkComment(c);
      if (verdict) {
        stats.comment++;
        concealComment(el, verdict, c);
      }
    }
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
      /* v1.5 纯 CSS 遮罩：伪元素渲染，零 DOM 插入，卡片尺寸/文档流不变 */
      .note-item.xc-hidden{position:relative!important;pointer-events:none!important;}
      .note-item.xc-hidden::after{content:attr(data-xc-reason);position:absolute;inset:0;z-index:20;
        display:flex;align-items:center;justify-content:center;text-align:center;padding:14px;
        box-sizing:border-box;background:rgba(250,250,250,.97);color:#999;font-size:12px;
        line-height:1.6;border-radius:inherit;white-space:pre-line;}
      .comment-item.xc-chidden{position:relative!important;pointer-events:none!important;}
      .comment-item.xc-chidden::after{content:attr(data-xc-reason);position:absolute;inset:0;z-index:20;
        display:flex;align-items:center;padding:4px 10px;box-sizing:border-box;
        background:rgba(255,245,246,.97);color:#999;font-size:12px;border-radius:4px;
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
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
      <h3>小红书内容净化器 v1.6</h3>
      <label><input type="checkbox" id="c-en" ${config.enabled ? 'checked' : ''}> 启用过滤</label>
      <label><input type="checkbox" id="c-showall"> 临时显示全部内容（仅本次会话）</label>
      <label><input type="checkbox" id="c-countonly" ${config.countOnly ? 'checked' : ''}> 轻量模式（只统计、不遮罩；排查卡顿时先开这个）</label>
      <label><input type="checkbox" id="c-nethook-once" ${config.netHookOnce ? 'checked' : ''}> 首屏抓取发布时间（只读一次 feed 响应，默认开）</label>
      <label><input type="checkbox" id="c-nethook" ${config.netHook ? 'checked' : ''}> 增强识别（持续读取接口响应，可能影响页面加载，默认关）</label>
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
    panel.querySelector('#c-showall').onchange = (e) => {
      showAll = e.target.checked;
      if (showAll) {
        document.querySelectorAll('.note-item.xc-hidden, .comment-item.xc-chidden').forEach(n => {
          n.classList.remove('xc-hidden', 'xc-chidden');
        });
      }
    };
    panel.querySelector('#c-save').onclick = () => {
      config.enabled = panel.querySelector('#c-en').checked;
      config.rules.ad = panel.querySelector('#c-ad').checked;
      config.rules.low = panel.querySelector('#c-low').checked;
      config.rules.old = panel.querySelector('#c-old').checked;
      config.rules.comment = panel.querySelector('#c-cm').checked;
      config.maxAgeDays = Math.max(1, Number(panel.querySelector('#c-age').value) || 180);
      config.minLikes = Math.max(0, Number(panel.querySelector('#c-likes').value) || 0);
      config.commentSpamThreshold = Math.max(2, Number(panel.querySelector('#c-spam').value) || 3);
      config.netHook = panel.querySelector('#c-nethook').checked;
      config.netHookOnce = panel.querySelector('#c-nethook-once').checked;
      config.countOnly = panel.querySelector('#c-countonly').checked;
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
    try {
      const el = document.getElementById('c-stats');
      if (!el) return;
      let text = `扫描 笔记${stats.scanned}/评论${stats.commentScanned} · 广告${stats.ad} · 低质${stats.low} · 旧帖${stats.old} · 评论软广${stats.comment} · 时间未知${stats.unknownTime}`;
      // 推荐流卡片本身通常不渲染发布时间，时间未知占比高时给出解释，避免误解为脚本失效
      if (stats.scanned > 0 && stats.unknownTime / stats.scanned > 0.6) {
        text += '\n推荐流卡片不带发布时间，「旧帖」规则请在搜索结果 / 个人主页等带日期的页面使用';
      }
      el.textContent = text;
      el.style.whiteSpace = 'pre-line';
    } catch (e) {}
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
          metaCount: metaMap.size,
          hasInitialState: !!U.__INITIAL_STATE__,
          dom: {
            noteItems: cards.length,
            concealedCards: document.querySelectorAll('.note-item.xc-hidden').length,
            commentItems: document.querySelectorAll('.comment-item').length,
            concealedComments: document.querySelectorAll('.comment-item.xc-chidden').length,
            media: media.length,
            mediaLoaded: loaded
          },
          stats: Object.assign({}, stats)
        };
      };
      U.__xhsCleanerScan = function () {
        try { scanCards(); scanComments(); } catch (e) {}
        return { scanned: stats.scanned, concealed: document.querySelectorAll('.note-item.xc-hidden').length };
      };
      U.__xhsCleanerOff = function () {
        try {
          showAll = true;
          document.querySelectorAll('.note-item.xc-hidden, .comment-item.xc-chidden').forEach(n => {
            n.classList.remove('xc-hidden', 'xc-chidden');
          });
        } catch (e) {}
        return '已临时显示全部内容（刷新页面即恢复过滤）';
      };
    } catch (e) {}
  }

  /* ==================== 启动 ==================== */
  function start() {
    exposeDiagnostics();
    initUI();
    // v1.5.1：__INITIAL_STATE__ 是页面自带全局变量，读取零网络开销，
    // 是首屏帖子发布时间的主要来源（此前误随网络钩子一起被关掉了）。
    try { ingestRoot(U.__INITIAL_STATE__); } catch (e) {}
    if (config.netHook) {
      try { installNetHooks(false); } catch (e) {}
    } else if (config.netHookOnce) {
      try { installNetHooks(true); } catch (e) {}
    }
    // v1.5：纯轮询，不使用 MutationObserver。
    // 彻底消除"扫描 → 改 class → 触发 MO → 再扫描"的自我循环风险。
    setTimeout(() => { try { scanCards(); scanComments(); } catch (e) {} }, 600);
    setInterval(() => { try { scanCards(); scanComments(); } catch (e) {} }, 3000);
    setInterval(() => { try { updateStatsPanel(); } catch (e) {} }, 3000);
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
