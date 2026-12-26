/* 摘星积木 —— 纯前端、离线可玩，不依赖任何外部资源
 *
 * 玩法：积木在塔顶上方左右摇摆，点一下松手，它按重力落到塔顶。
 * 放偏了会晃一晃；只要上面所有积木的重心超出了和下面那块的接触范围，这一段就会翻倒，塔倒了游戏结束。
 * 对得准（精准）从 +3 分起，连着对准依次 +3、+4、+5、+6、+8，之后都是 +8，断了从 +3 重来；
 * 其余接住了 +2 分；连续精准每满 3 次，刚放的积木变宽；每满 10 次再送 15 分。
 *
 * 性能约定（保证丝滑）：
 * - 每帧的 update / render 里不新建对象、数组、字符串和渐变，避免垃圾回收造成的周期性卡顿；
 * - 积木、天空、太阳、月亮、云、浮空岛、飘字都预先画成离屏位图，每帧只做 drawImage；
 * - 积木位图按需生成、每帧限量；塔很高时下面的积木释放位图，改用简化画法；
 * - 画布分辨率最高 2 倍，超大屏按总像素封顶；窗口尺寸变化合并到下一帧处理。
 */
(() => {
  'use strict';

  // ---------- 玩法参数（世界坐标：画面宽 400，y 朝上） ----------
  const LOGIC_W = 400;
  const CX = LOGIC_W / 2;
  const TAU = Math.PI * 2;
  const KX = 0.36, KY = 0.26;    // 斜视角：纵深方向在屏幕上往右上偏
  const CYL_E = 0.22;            // 圆柱顶面椭圆的扁度（录屏里约 0.2）
  const BEVEL = 6;               // 积木棱角的圆角半径
  const PAD = 2;                 // 积木位图四周留白
  const AMP = 106;               // 左右摇摆的幅度（录屏约为屏幕宽度的 0.27，一致）
  const GAP = 120;               // 摇摆时积木底部离塔顶的高度（录屏约 120 像素）
  const G_FALL = 1060;           // 松手后的下落重力（照录屏：约 0.48 秒落到塔顶）
  const G_FREE = 1060;           // 翻倒掉下去时的重力（和下落同一个重力，录屏如此）
  // 翻倒：照录屏量的——绕边缘往外转，落地后约 0.25 秒转到 30°、0.5 秒转到 90°，
  // 一边转一边贴着边缘往下滑，转到约 75° 脱离，之后约 3.3 弧度/秒边转边掉
  const TIP_W0 = 2.0, TIP_A = 4.4, TIP_OFF = 1.3, TIP_SLIDE_X = 6, TIP_SLIDE_Y = 8;
  const TIP_RUB = 0.3;           // 脱离后这段时间还蹭着下面那块的侧面，下落慢一半
  const FAIL_CUE = 0.42;         // 翻倒时，落地声之后多久响失败音（录屏约 0.4 秒）
  const OVER_UI = 0.8;           // 翻倒后多久收起分数栏、镜头拉远
  // 过关提示（照录屏）：暗幕亮 2 秒，0.25 秒收掉，然后镜头上移，3.15 秒出下一块
  const REWARD_HOLD = 3, REWARD_DUR = REWARD_HOLD + 0.22;   // 奖励弹窗：亮 3 秒自动关，再用 0.22 秒收掉；收完才出下一块（或接着弹过关横幅）
  const BANNER_DUR = 3.15, BANNER_HOLD = 2.0, BANNER_PAN = 2.25;
  const SETTLE = 0.72;           // 落地后停多久才计分、镜头上移、出下一块（录屏 0.7～1 秒）
  const DIP_DUR = 0.3;           // 落地时往下一沉再弹回的时长
  const PREP_AT = 0.4;           // 离计分还剩这么久时（落地那一沉已经弹完）开始提前生成位图，一帧只生成一张
  const PRECISE_TOL = 6;         // 误差在这个范围内算“精准”（录屏里精准的落地偏差都在 5 像素内）
  const PRECISE_PTS = [3, 4, 5, 6, 8];   // 连着第 1、2、3…次精准各加几分，超出的都按最后一个；断了从头算
  const BONUS_EVERY = 10, BONUS_PTS = 15;   // 连着精准每满 10 次，除了这一块的分，再送 15 分
  const TURN_TIME = 10;          // 每块积木的倒计时（秒），到 0 自动松手
  const WIDEN_EVERY = 3;         // 连续精准每满 3 次，刚放的积木变宽
  // 放偏后的晃动（照录屏）：只有压在圆柱上、又探出圆柱边缘时才晃。
  // 绕圆柱边缘慢慢往探出的一边歪过去，约 0.36 秒歪到最大（录屏量到 6°～8°），再约 0.42 秒摆回来，之后还有两下很小的余晃
  const WOB_K = 0.36, WOB_MAX = 0.21;   // 歪多少（弧度）：探出越多歪得越多，封顶约 12°
  const WOB_UP = 0.36, WOB_DOWN = 0.42, WOB_REB1 = 0.2, WOB_REB2 = 0.33;
  const WOB_DUR = 1.5;           // 晃动最长持续多久（含余晃）
  // 整座塔的摇晃（录屏里没有，是我们加的）：叠得越高、重心越靠边，塔顶左右晃得越大，落点跟着动。
  // 只影响落点和画面，倒不倒仍然只按重心算。塔弯成一条平滑的弧：某个高度挪开多少 ∝ (高度 / 塔高)²，每块顺着弧转一点
  const SWAY_FROM = 6;           // 叠到第几层开始晃
  const SWAY_FULL = 36;          // 叠到这一层晃到 SWAY_A
  const SWAY_A = 15;             // 塔顶往左右各晃多少（世界单位，不算重心靠边多出来的）
  const SWAY_LEAN = 1;           // 重心快要超出接触范围时，晃动再大这么多倍（1 = 翻一倍）
  const SWAY_T0 = 2.2, SWAY_DT = 0.025;   // 晃一个来回的秒数：塔越高摆得越慢
  const SWAY_EASE = 0.8;         // 幅度往新目标靠拢的快慢（每秒）
  const GROUND_HALF = 168;       // 浮空岛顶面能承重的半宽
  const ISLAND_DEPTH = 200;      // 浮空岛底部到草地的深度
  const RESTART_GUARD = 600;     // 结算卡片出现后多久才允许重开（防止连点误触）
  const MEND_DUR = 0.55;         // 复活：从点按钮到出下一块要多久
  const MEND_WAIT = 0.15;        // 其中先等弹窗收掉这么久，倒掉的积木再立回去
  const MEND_LEAN = 0.7;         // 复活后在塔顶正中再放一块，重心离翻倒至少留三成余量；不够就把塔扶正一些
  const KEEP_SPRITES = 40;       // 只给最上面这么多块保留位图

  const DPR_MAX = 2;
  const MAX_PIXELS = 3.2e6;      // 画布总像素上限

  // 积木大小：方块宽、圆柱宽、高，都在 [最小, 最大] 里随机取。第 1～30 层用大的，到星夜以后（31 层起）用小的
  const SIZE_BIG = { box: [76, 120], cyl: [90, 136], high: [58, 66] };
  const SIZE_SMALL = { box: [50, 90], cyl: [70, 109], high: [50, 66] };
  // 每一站：从第几层开始、名字、特殊规则、积木大小；sky 是到站时天空走到哪（对应 SKY_LEVELS），icon 是关卡牌上的小积木（形状、这一站的第几种颜色）
  const ZONES = [
    { from: 0, name: '浮岛', desc: '', g: 1, size: SIZE_BIG, sky: 0, icon: ['box', 0] },
    { from: 15, name: '彩霞', desc: '晚风吹来：积木越摆越快', g: 1, size: SIZE_BIG, sky: 21, icon: ['band', 1] },
    { from: 30, name: '星夜', desc: '星光点点：积木变小了', g: 1, size: SIZE_SMALL, sky: 44, icon: ['stripe', 1] },
    { from: 50, name: '太空', desc: '进入失重：积木慢慢飘落', g: 0.45, size: SIZE_SMALL, sky: 70, icon: ['cyl', 1] },
  ];
  // 关卡牌上的高度：第几层是多少米，中间每层涨同样的倍数。前两段照录屏（第 0～23 层数字一致），
  // 和过关层数无关；第 50 层到太空时正好 100 千米。再往上每层涨 ALT_LAST 倍
  const ALT_FLOORS = [0, 12, 25, 50], ALT_M = [10, 2000, 13900, 100000];
  const ALT_LAST = 1.15;
  const ALT_UNITS = [[1e4, ' 万 km'], [1e8, ' 亿 km'], [9.46e12, ' 光年'], [9.46e16, ' 万光年'], [9.46e20, ' 亿光年']];   // 每个单位等于多少千米
  // 摇摆一个来回的秒数：照录屏量的，每叠一层快约 1%
  // （第 0 层约 3.4 秒，第 12 层约 3.1 秒，第 24 层约 2.8 秒），最快 2.4 秒
  const SWING_F0 = 0.2915, SWING_DF = 0.00276, SWING_MIN = 2.4;
  const SPAWN_LEAD = 0.45;       // 新积木出现在离端点还差一点的地方，先往外走到头再折回（录屏如此）

  // ---------- 小红书容器的接口（window.xhs；普通浏览器里没有） ----------
  // 平台规定：调用前先核对客户端版本、方法在不在；版本不知道的一律当作不支持
  const VER_STORAGE = 9460, VER_WINDOW = 9490, VER_VIBRATE = 9500;   // 各接口要求的最低客户端版本，9460 就是 9.46.0
  const mini = () => (window.xhs && window.xhs.miniTool) || null;
  const launchEnv = (launch) => (launch && launch.miniToolEnv) || {};
  let clientVer = 0;               // 0 是不知道
  // buildVersion 末三位是编译序号，去掉才是版本：9462004 → 9462
  function readVersion(launch) {
    const v = String(launchEnv(launch).buildVersion);
    if (/^[1-9]\d{6,12}$/.test(v)) clientVer = Math.floor(Number(v) / 1000);
  }
  // 能直接读到最好，读不到再问一次
  async function askVersion() {
    if (!clientVer) readVersion(window.xhs && window.xhs.launchOptions);
    const m = mini();
    if (!clientVer && m && typeof m.getLaunchOptions === 'function') {
      try { readVersion(await m.getLaunchOptions()); } catch (e) { /* 还是不知道 */ }
    }
  }
  function can(ver, name) {
    const m = mini();
    return clientVer >= ver && !!m && typeof m[name] === 'function';
  }

  // ---------- 存档：最佳分数、最远层数、静音 ----------
  // 只存在容器的 Storage 里。平台规定：没有这个接口、版本不知道、调用失败时，都不许改存浏览器自带的存储，
  // 纪录只留在内存里，并写明没存上。普通浏览器里就是这样，关掉页面纪录就没了
  const SAVE_KEY = 'airblocks.v2';
  let savedBest = 0, savedFar = 0;    // 确认已经存住的纪录
  let saveLoaded = false;             // 旧存档读到了，或确认没有。在这之前不写，免得盖掉更高的纪录
  let saveBusy = false, saveDirty = false;
  let muteTouched = false;            // 旧存档还没读到，玩家就动过声音开关：以玩家的为准
  const unsaved = () => best > savedBest || far > savedFar;

  async function readSave() {
    await askVersion();
    if (!can(VER_STORAGE, 'getStorage') || !can(VER_STORAGE, 'setStorage')) throw new Error('storage unavailable');
    let text;
    try { text = (await mini().getStorage({ key: SAVE_KEY })).data; } catch (e) {
      // 从没存过时，有的客户端会报错。确认真的没有这个 key 才当作新玩家，否则就是没读到
      const info = await mini().getStorageInfo();
      if (!Array.isArray(info.keys) || info.keys.indexOf(SAVE_KEY) >= 0) throw e;
    }
    return (text && JSON.parse(text)) || {};
  }

  function mergeSave(d) {
    const num = (v) => (v > 0 && v < Infinity ? Math.floor(v) : 0);
    savedBest = num(d.best); savedFar = num(d.far);
    best = Math.max(best, savedBest); far = Math.max(far, savedFar);
    runBest = Math.max(runBest, savedBest);
    if (!muteTouched && d.muted === true) { sound.muted = true; syncMute(); }
  }

  // 读旧存档、写新存档都走这里，一次只做一件；写的时候又有变化，写完接着写最新的
  async function syncSave(write) {
    if (write) saveDirty = true;
    if (saveBusy) return;
    saveBusy = true;
    try {
      if (!saveLoaded) { mergeSave(await readSave()); saveLoaded = true; }
      while (saveDirty) {
        saveDirty = false;
        const d = { best, far, muted: sound.muted };
        const res = await mini().setStorage({ key: SAVE_KEY, data: JSON.stringify(d) });
        if (!res || res.errMsg !== 'setStorage:ok') throw new Error('setStorage not confirmed');
        savedBest = d.best; savedFar = d.far;
      }
    } catch (e) { /* 没读到或没存上：纪录还在内存里，下次存的时候再试 */ }
    saveBusy = false;
    showRecord();
  }

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const canvas = $('stage');
  // ?debug&soft 时强制用 CPU 绘制，用来测最坏情况下每帧的真实绘制耗时
  const softRender = /[?&]debug\b/.test(window.location.search) && /[?&]soft\b/.test(window.location.search);
  const ctx = canvas.getContext('2d', softRender ? { alpha: false, willReadFrequently: true } : { alpha: false });
  const ui = {
    hud: $('hud'), tagIcon: $('tagIcon'), tagName: $('tagName'), tagAlt: $('tagAlt'), score: $('score'), hudBest: $('hudBest'), combo: $('combo'),
    mute: $('muteBtn'), pauseBtn: $('pauseBtn'),
    timer: $('timer'), timerArc: $('timerArc'), timerNum: $('timerNum'),
    reward: $('reward'), rewardText: $('rewardText'), rewardNum: $('rewardNum'), rewardBurst: $('rewardBurst'),
    zone: $('zone'), zoneKicker: $('zoneKicker'), zoneName: $('zoneName'), zoneDesc: $('zoneDesc'), zoneNext: $('zoneNext'), confetti: $('confetti'),
    start: $('startScreen'), title: $('gameTitle'), startBest: $('startBest'), startBtn: $('startBtn'),
    pauseScreen: $('pauseScreen'), pauseInfo: $('pauseInfo'), resumeBtn: $('resumeBtn'), homeBtn: $('homeBtn'),
    reviveScreen: $('reviveScreen'), revivePic: $('revivePic'), reviveInfo: $('reviveInfo'), reviveBtn: $('reviveBtn'), skipBtn: $('skipBtn'),
    result: $('result'), card: document.querySelector('.result-card'), resultHome: $('resultHome'), resultLabel: $('resultLabel'),
    resultScore: $('resultScore'), statFloors: $('statFloors'),
    statPerfect: $('statPerfect'), statCombo: $('statCombo'), resultBest: $('resultBest'),
    restartBtn: $('restartBtn'), tapHint: $('tapHint'),
  };

  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ---------- 声音：用 WebAudio 现场合成，不需要音频文件 ----------
  const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
  const DING = [523.25, 587.33, 659.25, 783.99, 880];   // 落地音的五个音
  const BONUS_NOTES = [659.25, 783.99, 1046.5], BONUS_AT = [0, 0.115, 0.225];
  const ZONE_NOTES = [659.25, 783.99, 1046.5, 523.25, 659.25, 783.99, 1046.5];
  const ZONE_AT = [0, 0.11, 0.22, 0.384, 0.474, 0.569, 0.688];
  const sound = {
    ac: null,
    muted: false,                  // 上次关过声音的话，读到存档时改过来（mergeSave）
    unlock() {
      if (this.muted) return null;
      if (!this.ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try { this.ac = new AC(); } catch (e) { return null; }
      }
      if (this.ac.state !== 'running' && this.ac.resume) this.ac.resume().catch(() => {});
      return this.ac;
    },
    tone(freq, dur, type, vol, delay, slideTo, slideDur, atk) {
      if (this.muted || !this.ac) return;
      const ac = this.ac;
      const t = ac.currentTime + (delay || 0);
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + (slideDur || dur));
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(vol, t + (atk || 0.008));
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    },
    // 以下都照录屏的音轨：
    // 松手：很轻的一声下滑短音（约 860→520 赫兹，0.08 秒）。
    // 照录屏的节奏：这一声到落地的“叮”只隔约 0.42 秒，比积木下落（0.48 秒）短，所以松手声晚 0.05 秒响
    release(later) { this.tone(860, 0.22, 'sine', 0.022, 0.05 + (later || 0), 520, 0.09, 0.02); },
    // 落地：清脆的“叮”，起音略高、约 0.06 秒滑到音上，0.3 秒左右收掉；音高在 do re mi sol la 里随机
    ding(f, vol, fifth, delay) {
      const d = delay || 0;
      this.tone(f * 1.18, 0.52, 'sine', vol, d, f, 0.06, 0.03);
      this.tone(f * 2.36, 0.3, 'sine', vol * 0.05, d, f * 2, 0.06, 0.03);
      if (fifth) this.tone(f * 1.5, 0.4, 'sine', vol * 0.3, d, 0, 0, 0.03);
    },
    // 一串“叮”，音色和落地音一样，音量小约 4 分贝（录屏量出来的）
    arp(notes, at) {
      for (let i = 0; i < notes.length; i++) this.ding(notes[i], 0.15, false, at[i]);
    },
    place() { this.ding(DING[(Math.random() * DING.length) | 0], 0.24, false); },
    // 连击（照录屏）：落地照常是普通的“叮”，等计分那一刻再响一个高八度、带五度泛音的音；
    // 录屏里连击 3 是 re（1175 赫兹），连击 2 是 do，往上越连越高
    combo(n) {
      if (n < 2) return;
      this.ding(1046.5 * Math.pow(2, PENTA[Math.min(n - 2, 5)] / 12), 0.22, true);
    },
    // 平台变宽（照录屏「长桥展开」）：计分那一刻 mi → sol → 高音 do，每个隔约 0.11 秒
    bonus() { this.arp(BONUS_NOTES, BONUS_AT); },
    tick() { this.tone(1046.5, 0.05, 'square', 0.03, 0); },
    // 过关（照录屏）：先是和变宽一样的 mi → sol → 高音 do，停一下，再 do → mi → sol → 高音 do
    zone() { this.arp(ZONE_NOTES, ZONE_AT); },
    miss(delay) {
      const d = delay || 0;
      this.tone(221, 0.5, 'sine', 0.16, d);        // 低沉的“咚”（录屏 221 赫兹，约 0.2 秒）
      this.tone(293, 0.4, 'sine', 0.045, d);
    },
  };

  // iOS 要在 touchend / click 里 resume 才算解锁，这里统一补一次
  function resumeAudio() {
    if (!sound.muted && sound.ac && sound.ac.state !== 'running') sound.ac.resume().catch(() => {});
  }
  document.addEventListener('pointerup', resumeAudio, { passive: true });
  document.addEventListener('touchend', resumeAudio, { passive: true });
  document.addEventListener('keyup', resumeAudio, { passive: true });

  // 震动分轻、中、重三档。小红书里用平台的接口，安卓和 iPhone 都能震；普通浏览器用网页自带的，换成相近的毫秒数
  const VIB_MS = { light: 12, medium: 25, heavy: 40 };
  function vibrate(type) {
    try {
      if (can(VER_VIBRATE, 'vibrateShort')) { mini().vibrateShort({ type }).catch(() => {}); return; }
      const ua = navigator.userActivation;
      if (navigator.vibrate && (!ua || ua.hasBeenActive)) navigator.vibrate(VIB_MS[type]);
    } catch (e) { /* 忽略 */ }
  }

  // ---------- 颜色工具（只在启动和重建位图时用） ----------
  const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
  const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const easeOut = (t) => 1 - (1 - t) * (1 - t) * (1 - t);
  const hex2 = (v) => { const h = Math.round(Math.max(0, Math.min(255, v))).toString(16); return h.length < 2 ? '0' + h : h; };
  const hex = (c) => '#' + hex2(c[0]) + hex2(c[1]) + hex2(c[2]);
  const mixArr = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  function rgba(c, a) { return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`; }

  // 关键帧查找：结果写进复用的对象，每帧调用也不产生垃圾
  const seg = { i: 0, t: 0 };
  function findSeg(levels, x) {
    const n = levels.length;
    if (x <= levels[0]) { seg.i = 0; seg.t = 0; return seg; }
    if (x >= levels[n - 1]) { seg.i = n - 2; seg.t = 1; return seg; }
    for (let i = 1; i < n; i++) {
      if (x <= levels[i]) {
        const t = (x - levels[i - 1]) / (levels[i] - levels[i - 1]);
        seg.i = i - 1;
        seg.t = t * t * (3 - 2 * t);
        return seg;
      }
    }
    return seg;
  }

  // 高度 → 天空上下两端的颜色：白天 → 黄昏 → 夜晚 → 太空
  const SKY_LEVELS = [0, 14, 28, 42, 58, 78];
  const SKY_TOP = [[108, 195, 247], [112, 172, 240], [236, 132, 140], [72, 64, 132], [20, 24, 64], [6, 7, 26]];
  const SKY_BOTTOM = [[227, 246, 255], [255, 232, 204], [255, 206, 152], [204, 122, 152], [60, 48, 108], [22, 26, 68]];
  const CLOUD_LEVELS = [0, 14, 28, 42, 58, 68];
  const CLOUD_COLORS = [[255, 255, 255], [255, 246, 238], [255, 216, 204], [178, 148, 196], [96, 96, 146], [96, 96, 146]];
  const CLOUD_ALPHA = [0.95, 0.95, 0.9, 0.6, 0.3, 0];
  const SKY_PER_FLOOR = 1.75;    // 到了最后一站以后，每叠一层天空往后走多少（前面几站按 ZONES 的 sky 匀着走）

  // 积木配色（照录屏：每一关一套）。每套都按那一关的天空挑过，保证看得清；
  // 启动时一次算好各个面的颜色字符串
  const ZONE_PALETTES = [
    // 浮岛（浅蓝天）：偏深、偏土 —— 砖红、炭灰、芥末黄、宝蓝、米色、灰绿、驼色
    [[200, 106, 90], [64, 70, 78], [228, 184, 104], [54, 94, 204], [230, 216, 190], [122, 156, 134], [198, 154, 84]],
    // 彩霞（橙粉晚霞）：浅色 —— 白、粉、淡黄、浅灰、薄荷、淡蓝、淡紫
    [[252, 252, 252], [246, 164, 198], [240, 230, 164], [226, 228, 234], [178, 228, 202], [176, 210, 248], [204, 190, 248]],
    // 星夜（紫到深蓝）：明亮 —— 奶白、亮黄、青、玫红、天蓝、薄荷、橙
    [[255, 244, 220], [255, 214, 102], [96, 214, 214], [240, 110, 150], [120, 190, 255], [140, 226, 176], [255, 170, 104]],
    // 太空（近黑）：冷而亮 —— 银白、冰蓝、淡紫、浅绿、柠黄、粉
    [[236, 240, 250], [150, 210, 255], [196, 176, 255], [170, 240, 170], [255, 232, 120], [255, 160, 200]],
  ];
  const PALETTE = [], ZONE_FROM = [], ZONE_N = [];
  for (let z = 0; z < ZONE_PALETTES.length; z++) {
    ZONE_FROM.push(PALETTE.length); ZONE_N.push(ZONE_PALETTES[z].length);
    for (let i = 0; i < ZONE_PALETTES[z].length; i++) PALETTE.push(ZONE_PALETTES[z][i]);
  }
  const FIRST_COLOR = 0;           // 第一块用砖红色（录屏如此），在浅色天空上醒目
  const WHITE = [255, 255, 255], DARK = [44, 34, 70], BAND_DARK = [128, 100, 86];
  // 一种颜色朝六个方向时的明暗（参照录屏：顶面约为正面的 1.2 倍亮，侧面约 0.8 倍）。
  // 光从左上前方来：朝左的圆角略亮，朝下的圆角略暗，朝后的只在轮廓边上露一点。
  // cube 按 前、上、右、左、下、后 的顺序排，每个方向 RGB 三个数，逐像素上色时用
  function shadeSet(c) {
    const cube = new Float64Array(18);
    const dirs = [c, mixArr(c, WHITE, 0.26), mixArr(c, DARK, 0.25), mixArr(c, WHITE, 0.1), mixArr(c, DARK, 0.2), mixArr(c, DARK, 0.1)];
    for (let i = 0; i < 6; i++) cube.set(dirs[i], i * 3);
    // base / top / side 给镜头拉远时的简化画法用
    return { base: hex(c), top: hex(dirs[1]), side: hex(dirs[2]), cube };
  }
  const COLORS = PALETTE.map((c) => {
    const set = shadeSet(c);
    // 宽条纹（照录屏）：深色积木用浅一号的同色，浅色积木用深一号的，这样在哪种底色上都看得清
    const lum = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    set.band = shadeSet(lum > 185 ? mixArr(c, BAND_DARK, 0.38) : mixArr(c, WHITE, 0.55));
    set.groove = shadeSet(mixArr(c, DARK, 0.16));  // 细纹用深一号的同色
    return set;
  });

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  function pathRoundRect(c, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r);
    c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  // 水平圆在斜视角下的投影（一个斜椭圆），按参数角 t 取点连线
  function ellPath(c, ox, rx, rz, y, t0, t1, n, move) {
    for (let i = 0; i <= n; i++) {
      const t = t0 + (t1 - t0) * (i / n);
      const sn = Math.sin(t);
      const px = ox + rx * Math.cos(t) + KX * rz * sn;
      const py = y + KY * rz * sn;
      if (i === 0 && move) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
  }

  // ---------- 天空色带：每 0.25 个高度单位一列，每帧只取一列拉伸铺满 ----------
  const SKY_STEP = 0.25;
  const SKY_MAX = 80;
  const SKY_COLS = Math.round(SKY_MAX / SKY_STEP) + 1;
  const SKY_H = 256;
  const skyAtlas = makeCanvas(SKY_COLS * 3, SKY_H);
  (function buildSkyAtlas() {
    const c = skyAtlas.getContext('2d');
    for (let i = 0; i < SKY_COLS; i++) {
      const sg = findSeg(SKY_LEVELS, i * SKY_STEP);
      const top = mixArr(SKY_TOP[sg.i], SKY_TOP[sg.i + 1], sg.t);
      const bottom = mixArr(SKY_BOTTOM[sg.i], SKY_BOTTOM[sg.i + 1], sg.t);
      const g = c.createLinearGradient(0, 0, 0, SKY_H);
      g.addColorStop(0, hex(top));
      g.addColorStop(1, hex(bottom));
      c.fillStyle = g;
      c.fillRect(i * 3, 0, 3, SKY_H);   // 每列 3 像素宽，取中间那一列，避免和相邻列混色
    }
  })();

  // ---------- 画布尺寸与离屏位图 ----------
  let W = 1, H = 1, DPR = 1, s = 1;
  let spriteK = 1;                 // 当前积木位图的像素密度（世界单位 → 物理像素）
  let resizePending = true;
  let resizedFrame = false;        // 刚改过尺寸：这一帧多给一些重建积木位图的额度
  let pausedDirty = false;
  const sprites = {
    sun: [null, null], moon: null, planet: null, dot: null,
    clouds: [[], []],            // [形状][颜色]
    cloudR: 1,
    island: null, rock: null,
  };
  const textSprites = new Map(); // 飘字位图，按文字缓存

  function resize(force) {
    const w = window.innerWidth, h = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
    if (w * h * dpr * dpr > MAX_PIXELS) dpr = Math.max(1, Math.sqrt(MAX_PIXELS / (w * h)));
    watchDpr();
    if (sprites.island && !force) {
      if (!w || !h) return;                                               // 页面藏起来时有的客户端会报 0
      if (w === W && h === H && dpr === DPR) { remeasure(); return; }     // 尺寸其实没变，不重建画布和位图
    }
    W = Math.max(1, w); H = Math.max(1, h); DPR = dpr;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    s = Math.min(W / LOGIC_W, H / 640);
    spriteK = s * DPR;
    buildSprites();
    textSprites.clear();
    prewarm();
    if (current) ensureSprite(current);
    remeasure();
    if (mode !== 'dying' && mode !== 'over') viewX = W / 2;     // 游戏中改变窗口大小直接居中，不做滑动
    resizedFrame = true;
    pausedDirty = true;
  }

  // 界面上的字和按钮挪了位置以后，重新量积木能用的地方
  function remeasure() {
    measureReady();
    if (mode === 'dying' || mode === 'over' || mode === 'revive') measureOverArea();
  }

  // ---------- 让开容器右上角的按钮 ----------
  // 小红书在页面右上角盖着「更多 / 关闭」胶囊（老版本是返回、作者、分享几个单独的按钮），位置用 getWindowInfo 问。
  // 左右分开算：暂停、声音、倒计时排到胶囊下面；左边没有按钮的话，关卡牌就和胶囊并排
  let barKnown = false;
  function setBar(hud, btn, bar, side) {
    app.style.setProperty('--hud-top', hud);
    app.style.setProperty('--btn-top', btn);
    app.style.setProperty('--bar', bar);
    app.style.setProperty('--side', side);
  }
  function applyBar(info) {
    const mb = info.menuButtons || {};
    const shown = (b) => !!b && b.width > 0 && b.height > 0 && b.bottom > 0 && b.left >= 0;
    const cap = shown(mb.capsule) ? mb.capsule : null;
    const w = info.windowWidth || window.innerWidth, safe = info.safeArea || {};
    const top = safe.top || 0, right = safe.right ? w - safe.right : 0;
    let l = 0, r = 0, side = right + 62;      // 左半边、右半边的按钮到哪里为止；右边的按钮占多宽（至少是我们自己那列按钮的宽度）
    (cap ? [cap] : [mb.back, mb.me, mb.share].filter(shown)).forEach((b) => {
      if (b.left < w / 2) l = Math.max(l, b.bottom);
      else { r = Math.max(r, b.bottom); side = Math.max(side, w - b.left + 8); }
    });
    const hud = l ? Math.max(top + 14, l + 8) : cap ? Math.max(top + 8, cap.bottom - cap.height / 2 - 15) : top + 14;   // 关卡牌高 30
    const btn = r ? Math.max(top + 14, r + 8) : top + 14;
    setBar(`${hud}px`, `${btn}px`, `${l || r ? Math.max(l, r) + 18 : 0}px`, `${side}px`);
    barKnown = true;
  }
  async function askBar() {
    if (!mini()) return;
    await askVersion();
    if (can(VER_WINDOW, 'getWindowInfo')) {
      try { applyBar(await mini().getWindowInfo()); } catch (e) { /* 没问到 */ }
    }
    // 在容器里却问不到位置（客户端太老）：顶上先空出一行按钮
    if (!barKnown) setBar('calc(var(--sat) + 56px)', 'calc(var(--sat) + 56px)', 'calc(var(--sat) + 66px)', 'calc(var(--sar) + 110px)');
    remeasure();
    if (mode === 'ready') snapHome();
  }

  let dprQuery = null;
  function onDprChange() { resizePending = true; }
  function watchDpr() {
    if (!window.matchMedia) return;
    if (dprQuery) {
      if (dprQuery.removeEventListener) dprQuery.removeEventListener('change', onDprChange);
      else if (dprQuery.removeListener) dprQuery.removeListener(onDprChange);
    }
    dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (dprQuery.addEventListener) dprQuery.addEventListener('change', onDprChange);
    else if (dprQuery.addListener) dprQuery.addListener(onDprChange);
  }

  function glowDiskSprite(r, color, glowAlpha, extra) {
    const R = r * 2.8;
    const cv = makeCanvas(R * 2 * DPR, R * 2 * DPR);
    const c = cv.getContext('2d');
    c.scale(DPR, DPR);
    const g = c.createRadialGradient(R, R, r * 0.6, R, R, R);
    g.addColorStop(0, rgba(color, glowAlpha));
    g.addColorStop(1, rgba(color, 0));
    c.fillStyle = g;
    c.beginPath(); c.arc(R, R, R, 0, TAU); c.fill();
    c.fillStyle = hex(color);
    c.beginPath(); c.arc(R, R, r, 0, TAU); c.fill();
    if (extra) extra(c, R, r);
    return cv;
  }

  function cloudSprite(R, color, variant) {
    const w = R * 3.6, h = R * 2.2, ox = R * 1.75, oy = R * 1.1;
    const cv = makeCanvas(w * DPR, h * DPR);
    const c = cv.getContext('2d');
    c.scale(DPR, DPR);
    c.translate(ox, oy);
    c.fillStyle = hex(color);
    c.beginPath();
    if (variant === 0) {
      c.arc(0, 0, R, 0, TAU);
      c.moveTo(-0.25 * R, 0.25 * R); c.arc(-0.95 * R, 0.25 * R, 0.7 * R, 0, TAU);
      c.moveTo(1.75 * R, 0.2 * R); c.arc(1.0 * R, 0.2 * R, 0.75 * R, 0, TAU);
    } else {
      c.arc(-0.2 * R, 0.05 * R, 0.85 * R, 0, TAU);
      c.moveTo(1.4 * R, 0.1 * R); c.arc(0.75 * R, 0.1 * R, 0.65 * R, 0, TAU);
      c.moveTo(-0.6 * R, 0.35 * R); c.arc(-1.1 * R, 0.35 * R, 0.5 * R, 0, TAU);
    }
    pathRoundRect(c, -1.55 * R, 0.15 * R, 3.3 * R, 0.75 * R, 0.37 * R);
    c.fill();
    return cv;
  }

  // 浮空岛（世界坐标，草地顶面中心在 (CX, 0)），画进离屏位图
  const ISL_X0 = 0, ISL_X1 = 400, ISL_TOP = 34, ISL_BOTTOM = -ISLAND_DEPTH - 6;
  const ISL_RX = 184, ISL_RZ = 88;   // 草地顶面：左右半径、纵深半径
  function drawIslandShape(c) {
    // 泥土（藏在草地前沿下面）
    c.save();
    c.translate(0, -20);
    c.fillStyle = '#c78f5f';
    c.beginPath();
    c.moveTo(24, -8);
    c.bezierCurveTo(26, -58, 95, -94, 145, -120);
    c.bezierCurveTo(178, -138, 192, -164, 204, -176);
    c.bezierCurveTo(215, -154, 238, -130, 280, -106);
    c.bezierCurveTo(330, -80, 376, -54, 376, -8);
    c.closePath();
    c.fill();
    c.clip();
    c.fillStyle = '#b37b4e';
    c.fillRect(0, -54, LOGIC_W, 8);
    c.fillRect(0, -100, LOGIC_W, 7);
    c.fillStyle = '#a06c43';
    c.beginPath();
    c.arc(92, -30, 5, 0, TAU);
    c.moveTo(258, -70); c.arc(252, -70, 6, 0, TAU);
    c.moveTo(187, -128); c.arc(182, -128, 5, 0, TAU);
    c.moveTo(310, -36); c.arc(306, -36, 4, 0, TAU);
    c.fill();
    c.restore();

    // 草地的厚度：把顶面往下压一点再画一遍深色
    c.fillStyle = '#4fae66';
    c.beginPath(); ellPath(c, CX, ISL_RX, ISL_RZ, -12, 0, TAU, 72, true); c.closePath(); c.fill();
    // 草地前沿的小草丛
    c.beginPath();
    for (let t = Math.PI + 0.35; t < TAU - 0.3; t += 0.17) {
      const sn = Math.sin(t);
      const px = CX + ISL_RX * Math.cos(t) + KX * ISL_RZ * sn;
      const py = -12 + KY * ISL_RZ * sn;
      c.moveTo(px + 6, py);
      c.arc(px, py, 6, 0, TAU);
    }
    c.fill();
    // 草地顶面
    c.fillStyle = '#7fd68c';
    c.beginPath(); ellPath(c, CX, ISL_RX, ISL_RZ, 0, 0, TAU, 72, true); c.closePath(); c.fill();
    c.fillStyle = '#8fdf9a';
    c.beginPath(); ellPath(c, CX - 20, ISL_RX * 0.62, ISL_RZ * 0.55, 4, 0, TAU, 48, true); c.closePath(); c.fill();

    // 后排的灌木和小花
    c.fillStyle = '#4caf6a';
    c.beginPath();
    c.arc(52, 12, 13, 0, TAU);
    c.moveTo(79, 14); c.arc(70, 14, 9, 0, TAU);
    c.moveTo(362, 13); c.arc(350, 13, 12, 0, TAU);
    c.moveTo(341, 16); c.arc(333, 16, 8, 0, TAU);
    c.fill();
    c.fillStyle = '#ff9fb2';
    c.beginPath();
    c.arc(90, 12, 3, 0, TAU);
    c.moveTo(320, 16); c.arc(317, 16, 3, 0, TAU);
    c.fill();
    c.fillStyle = '#ffd866';
    c.beginPath();
    c.arc(98, 10, 2.5, 0, TAU);
    c.fill();
  }

  // 小浮石，基准大小 12，世界坐标包围盒 x[-14,14] y[-16,4]
  function drawRockShape(c) {
    const size = 12;
    c.fillStyle = '#c78f5f';
    c.beginPath();
    c.moveTo(-size, 0);
    c.lineTo(size, 0);
    c.lineTo(size * 0.35, -size * 1.3);
    c.lineTo(-size * 0.4, -size * 1.0);
    c.closePath();
    c.fill();
    c.fillStyle = '#6cc57a';
    c.beginPath(); pathRoundRect(c, -size - 1.5, -2, size * 2 + 3, 5, 2.5); c.fill();
  }

  function worldSprite(x0, x1, yTop, yBottom, draw) {
    const k = s * DPR;
    const cv = makeCanvas((x1 - x0) * k, (yTop - yBottom) * k);
    const c = cv.getContext('2d');
    c.setTransform(k, 0, 0, -k, -x0 * k, yTop * k);   // 世界坐标 y 朝上
    draw(c);
    return cv;
  }

  function buildSprites() {
    sprites.sun[0] = glowDiskSprite(30 * s, [255, 236, 150], 0.45);
    sprites.sun[1] = glowDiskSprite(30 * s, [255, 150, 92], 0.45);
    sprites.moon = glowDiskSprite(24 * s, [250, 244, 220], 0.25, (c, R, r) => {
      c.fillStyle = 'rgba(210,200,170,0.55)';
      c.beginPath();
      c.arc(R - r * 0.3, R - r * 0.2, r * 0.22, 0, TAU);
      c.moveTo(R + r * 0.5, R + r * 0.3);
      c.arc(R + r * 0.35, R + r * 0.3, r * 0.15, 0, TAU);
      c.fill();
    });
    sprites.dot = glowDiskSprite(2.6 * s, [255, 255, 255], 0.75);

    const pr = 30 * s, pw = pr * 4;
    const planet = makeCanvas(pw * DPR, pw * DPR);
    const pc = planet.getContext('2d');
    pc.scale(DPR, DPR);
    const pg = pc.createLinearGradient(pw / 2 - pr, pw / 2 - pr, pw / 2 + pr, pw / 2 + pr);
    pg.addColorStop(0, '#ffb3c7');
    pg.addColorStop(1, '#8b6cf0');
    pc.fillStyle = pg;
    pc.beginPath(); pc.arc(pw / 2, pw / 2, pr, 0, TAU); pc.fill();
    pc.strokeStyle = 'rgba(255,230,200,0.8)';
    pc.lineWidth = 3 * s;
    pc.beginPath(); pc.ellipse(pw / 2, pw / 2, pr * 1.7, pr * 0.45, -0.35, 0, TAU); pc.stroke();
    sprites.planet = planet;

    const R = 26 * s * 1.4;      // 云的最大尺寸，小的云缩小绘制
    sprites.cloudR = R;
    for (let v = 0; v < 2; v++) {
      for (let i = 0; i < CLOUD_COLORS.length; i++) sprites.clouds[v][i] = cloudSprite(R, CLOUD_COLORS[i], v);
    }

    sprites.island = worldSprite(ISL_X0, ISL_X1, ISL_TOP, ISL_BOTTOM, drawIslandShape);
    sprites.rock = worldSprite(-14, 14, 4, -16, drawRockShape);
  }

  // ---------- 积木 ----------
  // 形状（照录屏逐块数的 22 块）：方块 8、一道宽条纹的方块 5、两道细纹的方块 2、
  // 圆柱 4、一道宽条纹的圆柱 1、两道细纹的圆柱 2（代码里叫 disc）。圆柱比方块宽一些。
  // 录屏里没有单独出现的大圆饼：那块宽圆饼是普通圆柱得了奖励以后变宽的。
  // 积木几乎一样高（约为方块宽度的 0.62），靠宽窄、圆方和条纹区分
  const SHAPES = ['box', 'band', 'stripe', 'cyl', 'cylband', 'disc'];
  const SHAPE_WEIGHT = [0.36, 0.23, 0.09, 0.18, 0.05, 0.09];
  const rand = (a, b) => a + Math.random() * (b - a);
  let lastColor = -1;

  function pickShape() {
    let r = Math.random();
    for (let i = 0; i < SHAPES.length; i++) {
      r -= SHAPE_WEIGHT[i];
      if (r <= 0) return SHAPES[i];
    }
    return 'box';
  }

  // z：按第几站的大小和颜色来做
  function makeBlock(first, z) {
    const size = ZONES[z].size;
    let type, w, h, d;
    if (first) {
      type = 'box'; w = 100; h = 62; d = 88;
    } else {
      type = pickShape();
      h = rand(size.high[0], size.high[1]);
      if (type === 'cyl' || type === 'cylband' || type === 'disc') { w = rand(size.cyl[0], size.cyl[1]); d = w; }
      else { w = rand(size.box[0], size.box[1]); d = Math.min(104, w * (type === 'band' ? rand(0.84, 0.96) : rand(0.8, 0.94))); }
    }
    const c0 = ZONE_FROM[z], cn = ZONE_N[z];
    let ci = first ? FIRST_COLOR : c0 + Math.floor(Math.random() * cn);
    if (ci === lastColor) ci = c0 + (ci - c0 + 1 + Math.floor(Math.random() * (cn - 1))) % cn;
    lastColor = ci;
    const b = {
      type, w, h, d, col: COLORS[ci], cyl: false, mass: 0,
      halfX: 0, yb: 0, yt: 0, lw: 0, th: 0, ww: 0, wh: 0,
      x: CX, y: 0, vy: 0, phase: 0, fade: 0, falling: false, pinned: false,
      wob: WOB_DUR, wobA: 0, wobDir: 0, wobPx: 0,   // 落地晃动
      dip: DIP_DUR, dipA: 0,                        // 落地往下一沉再弹回
      gs: 1, gt: 1,                                 // 变宽动画
      mx: 0,                                        // 复活扶正时还差多少没移到位
      spr: null, sprK: 0, released: false,
    };
    geom(b);
    return b;
  }

  // 根据尺寸算出质量和在屏幕上占的范围（相对积木底面中心）
  function geom(b) {
    b.cyl = b.type === 'cyl' || b.type === 'cylband' || b.type === 'disc';
    if (b.cyl) {
      b.d = b.w;
      const r = b.w / 2;
      b.mass = 0.785 * b.w * b.w * b.h;
      b.halfX = r;
      b.yb = -CYL_E * r;
      b.yt = b.h + CYL_E * r;
    } else {
      b.mass = b.w * b.d * b.h;
      b.halfX = b.w / 2 + KX * b.d / 2;
      b.yb = -KY * b.d / 2;
      b.yt = b.h + KY * b.d / 2;
    }
    b.lw = b.halfX + PAD;
    b.th = b.yt + PAD;
    b.ww = b.lw * 2;
    b.wh = b.yt - b.yb + PAD * 2;
  }

  // ---------- 积木位图：圆角长方体 / 圆柱 ----------
  // 圆角处逐个像素算：顺着视线找到圆角体表面上的那一点，按那一点的朝向上色；平的面直接填色，
  // 最后按精确的圆角轮廓裁出柔和的边。棱、角、圆柱的上下圆边都用同一个上色公式，颜色连续过渡，
  // 没有拼接缝，也不描边。只在生成位图时运行，不在每帧里。
  // 世界坐标：x 向右，y 向上，z 向里（离开屏幕）。长方体投影到位图上是 (x + KX·z, y + KY·z)；
  // 圆柱照录屏是正对着看、顶面是摆正的扁椭圆，投影是 (x, y + CYL_E·z)
  const SHEEN = 0.24;                       // 朝左前上方的圆角处叠一层柔光，显得圆润
  const SHEEN_X = -0.5, SHEEN_Z = -0.866;   // 柔光偏向的水平方向：左前方
  const HIT_EPS = 0.01;                     // 离表面这么近就算打中（世界单位，远小于一个像素）
  const BANDS = { band: [0.4, 0.6], stripe: [0.3, 0.4, 0.6, 0.7], cylband: [0.38, 0.6], disc: [0.3, 0.41, 0.6, 0.71] };
  // 长方体的投影下，圆角上的球投出来是个斜椭圆；BOX_A 把单位圆变成这个椭圆（对称矩阵 [[a, b], [b, d]]）
  const BOX_A = (function () {
    const a = 1 + KX * KX, b = KX * KY, d = 1 + KY * KY;
    const sd = Math.sqrt(a * d - b * b), t = Math.sqrt(a + d + 2 * sd);
    return { a: (a + sd) / t, b: b / t, d: (d + sd) / t };
  })();
  const CYL_S = Math.sqrt(1 + CYL_E * CYL_E);   // 圆柱的投影下，球投出来竖着拉长这么多

  function boxBevel(b) {
    return Math.min(BEVEL, b.h * 0.2, b.w * 0.2, b.d * 0.2);
  }

  function cylBevel(b) {
    return Math.min(BEVEL, b.h * 0.2, b.w * 0.1);
  }

  // 当前这块积木的几何（生成位图时填一次）：长方体的内核盒子 [ax,bx]×[ay,by]×[az,bz]，
  // 圆柱的内核半径 R0、高度 [y0, y1]、外半径 R；r 是往外鼓的圆角半径
  const RG = { ax: 0, bx: 0, ay: 0, by: 0, az: 0, bz: 0, R0: 0, R: 0, y0: 0, y1: 0, r: 0 };
  // 求交结果：表面朝向 x、y、z 和命中点的高度
  const HIT = new Float64Array(4);

  // 圆角长方体 = 内核盒子往外鼓 r。视线是 (X − KX·t, Y − KY·t, t)。打在三个平面上的直接算出来；
  // 其余的先求进外包盒的 t，再用牛顿法往里推到“离内核正好 r”的那一点。
  // 离内核的距离沿视线是凸函数，从外面往里推不会冲过头
  function castBox(X, Y) {
    const g = RG, r = g.r;
    const zf = g.az - r, yt = g.by + r, xs = g.bx + r;
    let x = X - KX * zf, y = Y - KY * zf, t;
    if (x >= g.ax && x <= g.bx && y >= g.ay && y <= g.by) {
      HIT[0] = 0; HIT[1] = 0; HIT[2] = -1; HIT[3] = y;
      return true;
    }
    t = (Y - yt) / KY;
    x = X - KX * t;
    if (t >= g.az && t <= g.bz && x >= g.ax && x <= g.bx) {
      HIT[0] = 0; HIT[1] = 1; HIT[2] = 0; HIT[3] = yt;
      return true;
    }
    t = (X - xs) / KX;
    y = Y - KY * t;
    if (t >= g.az && t <= g.bz && y >= g.ay && y <= g.by) {
      HIT[0] = 1; HIT[1] = 0; HIT[2] = 0; HIT[3] = y;
      return true;
    }
    let t0 = zf, t1 = g.bz + r, a = (X - xs) / KX, c = (X - g.ax + r) / KX;
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    a = (Y - yt) / KY; c = (Y - g.ay + r) / KY;
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
    t = t0;
    for (let i = 0; i < 24; i++) {
      x = X - KX * t; y = Y - KY * t;
      const vx = x < g.ax ? x - g.ax : x > g.bx ? x - g.bx : 0;
      const vy = y < g.ay ? y - g.ay : y > g.by ? y - g.by : 0;
      const vz = t < g.az ? t - g.az : t > g.bz ? t - g.bz : 0;
      const dist = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const f = dist - r;
      if (f < HIT_EPS) {
        HIT[0] = vx / dist; HIT[1] = vy / dist; HIT[2] = vz / dist; HIT[3] = y;
        return true;
      }
      const fp = (vz - KX * vx - KY * vy) / dist;
      if (fp > -1e-9) return false;          // 已经过了离内核最近的地方还没碰到：擦边而过
      t -= f / fp;
      if (t > t1) return false;
    }
    return false;
  }

  // 圆柱 = 半径 R0、高度 [y0, y1] 的内核圆柱往外鼓 r，上下两圈边都是圆的。视线是 (X, Y − CYL_E·t, t)
  function castCyl(X, Y) {
    const g = RG, r = g.r, R = g.R, R0 = g.R0, e = CYL_E;
    const x2 = X * X;
    if (x2 >= R * R) return false;
    const zr = Math.sqrt(R * R - x2), yt = g.y1 + r;
    const a = (Y - yt) / e;
    if (x2 + a * a <= R0 * R0) {
      HIT[0] = 0; HIT[1] = 1; HIT[2] = 0; HIT[3] = yt;
      return true;
    }
    const yf = Y + e * zr;
    if (yf >= g.y0 && yf <= g.y1) {
      HIT[0] = X / R; HIT[1] = 0; HIT[2] = -zr / R; HIT[3] = yf;
      return true;
    }
    let t0 = -zr, t1 = zr;
    const c = (Y - g.y0 + r) / e;
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
    let t = t0;
    for (let i = 0; i < 24; i++) {
      const y = Y - e * t;
      const rho = Math.sqrt(x2 + t * t);
      const dr = rho > R0 ? rho - R0 : 0;
      const vy = y < g.y0 ? y - g.y0 : y > g.y1 ? y - g.y1 : 0;
      const dist = Math.sqrt(dr * dr + vy * vy);
      const f = dist - r;
      if (f < HIT_EPS) {
        const q = rho > 1e-9 ? dr / (rho * dist) : 0;
        HIT[0] = X * q; HIT[1] = vy / dist; HIT[2] = t * q; HIT[3] = y;
        return true;
      }
      const fp = ((rho > 1e-9 ? dr * t / rho : 0) - e * vy) / dist;
      if (fp > -1e-9) return false;
      t -= f / fp;
      if (t > t1) return false;
    }
    return false;
  }

  // 按表面朝向上色：前、上、右、左、下、后六个方向各一种颜色，按法线各分量的平方混合
  // （正好是平面时就是那个面的颜色，圆角处平滑过渡），朝左前上方的圆角处再叠一层柔光
  const OUT = new Float64Array(3);   // 上色结果 RGB
  function shade(cube, nx, ny, nz) {
    const ax = nx * nx, ay = ny * ny, az = nz * nz;
    const ix = nx > 0 ? 6 : 9, iy = ny > 0 ? 3 : 12, iz = nz > 0 ? 15 : 0;
    let r = ax * cube[ix] + ay * cube[iy] + az * cube[iz];
    let g = ax * cube[ix + 1] + ay * cube[iy + 1] + az * cube[iz + 1];
    let b = ax * cube[ix + 2] + ay * cube[iy + 2] + az * cube[iz + 2];
    const hh = ax + az;
    if (ny > 0 && hh > 1e-6) {
      const f = 0.5 + 0.5 * (nx * SHEEN_X + nz * SHEEN_Z) / Math.sqrt(hh);
      const sh = SHEEN * 4 * ay * hh * f * f;
      r += (255 - r) * sh; g += (255 - g) * sh; b += (255 - b) * sh;
    }
    OUT[0] = r; OUT[1] = g; OUT[2] = b;
  }

  // 视线 (X, Y) 打到积木上就算出颜色放进 OUT；条纹按命中点的高度换颜色，边界按像素大小柔化
  function sampleBlock(cyl, cube, bandCube, bands, k, X, Y) {
    if (!(cyl ? castCyl(X, Y) : castBox(X, Y))) return false;
    shade(cube, HIT[0], HIT[1], HIT[2]);
    if (bands) {
      let w = 0;
      for (let i = 0; i < bands.length; i += 2) {
        const v = Math.min(clamp01((HIT[3] - bands[i]) * k + 0.5), clamp01((bands[i + 1] - HIT[3]) * k + 0.5));
        if (v > w) w = v;
      }
      if (w > 0) {
        const r = OUT[0], g = OUT[1], b = OUT[2];
        shade(bandCube, HIT[0], HIT[1], HIT[2]);
        OUT[0] = r + (OUT[0] - r) * w; OUT[1] = g + (OUT[1] - g) * w; OUT[2] = b + (OUT[2] - b) * w;
      }
    }
    return true;
  }

  // 圆柱身子的横向渐变：按法线逐段取色，和逐像素算的颜色一致
  function cylBodyGrad(c, cube, R) {
    const g = c.createLinearGradient(-R, 0, R, 0), n = 16;
    for (let i = 0; i <= n; i++) {
      const nx = i / n * 2 - 1;
      shade(cube, nx, 0, -Math.sqrt(1 - nx * nx));
      g.addColorStop(i / n, `rgb(${Math.round(OUT[0])},${Math.round(OUT[1])},${Math.round(OUT[2])})`);
    }
    return g;
  }

  // 凸多边形（逆时针排的点）往外扩 r：每条边平移出去，拐角用圆弧连上
  function offsetPath(c, pts, r) {
    const m = pts.length;
    c.beginPath();
    for (let i = 0; i < m; i += 2) {
      const px = pts[i], py = pts[i + 1];
      const ax = pts[(i - 2 + m) % m], ay = pts[(i - 1 + m) % m];
      const bx = pts[(i + 2) % m], by = pts[(i + 3) % m];
      const a0 = Math.atan2(ax - px, py - ay);
      let a1 = Math.atan2(px - bx, by - py);
      if (a1 < a0) a1 += TAU;
      c.arc(px, py, r, a0, a1, false);
    }
    c.closePath();
  }

  // 每一行里平的面占的那几段（按 X 从小到大），这些像素直接填色，不用逐个算
  const SKIP = new Float64Array(8);
  function sortSkips(n) {
    for (let i = 2; i < n; i += 2) {
      for (let j = i; j > 0 && SKIP[j] < SKIP[j - 2]; j -= 2) {
        const a = SKIP[j], b = SKIP[j + 1];
        SKIP[j] = SKIP[j - 2]; SKIP[j + 1] = SKIP[j - 1]; SKIP[j - 2] = a; SKIP[j - 1] = b;
      }
    }
  }

  function rasterBlock(cv, b, k) {
    const g = RG, inv = 1 / k, mu = 2 * inv;   // mu：平面留出两个像素的边，交给逐像素去算
    const W2 = b.w / 2, D2 = b.d / 2, H = b.h, cyl = b.cyl;
    const r = cyl ? cylBevel(b) : boxBevel(b);
    // 求交用的圆角体往外多鼓一个像素：轮廓外那圈像素也有颜色，最后再按真实轮廓裁出柔和的边
    g.r = r + inv;
    if (cyl) {
      g.R0 = W2 - r; g.R = W2 + inv; g.y0 = r; g.y1 = H - r;
    } else {
      g.ax = -W2 + r; g.bx = W2 - r; g.ay = r; g.by = H - r; g.az = -D2 + r; g.bz = D2 - r;
    }
    const s = b.col, cube = s.cube, frac = BANDS[b.type];
    const bandSet = frac ? (b.type === 'band' || b.type === 'cylband' ? s.band : s.groove) : null;
    const bands = frac ? frac.map((f) => f * H) : null;
    const bandCube = bandSet ? bandSet.cube : null;

    const Wp = cv.width, Hp = cv.height;
    const c = cv.getContext('2d');
    const img = c.createImageData(Wp, Hp), px = img.data;
    for (let j = 0; j < Hp; j++) {
      const Y = b.th - (j + 0.5) * inv;
      let xl, xr, n = 0;
      if (cyl) {
        xl = -g.R; xr = g.R;
        const ry = CYL_E * g.R0 - mu, rx = g.R0 - mu, dy = Y - H;
        if (ry > 0 && rx > 0 && dy > -ry && dy < ry) {
          const q = rx * Math.sqrt(1 - (dy / ry) * (dy / ry));
          SKIP[n++] = -q; SKIP[n++] = q;
        }
        const slo = Math.max(0, (r + mu - Y) / CYL_E), shi = Math.min(W2, (H - r - mu - Y) / CYL_E);
        if (shi >= slo) {
          const xo = Math.sqrt(W2 * W2 - slo * slo), xi = Math.sqrt(W2 * W2 - shi * shi);
          if (xi < inv) { SKIP[n++] = -xo; SKIP[n++] = xo; }
          else { SKIP[n++] = -xo; SKIP[n++] = -xi; SKIP[n++] = xi; SKIP[n++] = xo; }
        }
      } else {
        const zlo = Math.max(-D2 - inv, (Y - H - inv) / KY), zhi = Math.min(D2 + inv, (Y + inv) / KY);
        if (zlo > zhi) continue;
        xl = -W2 - inv + KX * zlo; xr = W2 + inv + KX * zhi;
        const yf = Y + KY * D2;
        if (yf >= g.ay + mu && yf <= g.by - mu) { SKIP[n++] = g.ax - KX * D2 + mu; SKIP[n++] = g.bx - KX * D2 - mu; }
        const tt = (Y - H) / KY;
        if (tt >= g.az + mu / KY && tt <= g.bz - mu / KY) { SKIP[n++] = g.ax + KX * tt + mu; SKIP[n++] = g.bx + KX * tt - mu; }
        const tlo = Math.max(g.az + mu / KX, (Y - g.by + mu) / KY), thi = Math.min(g.bz - mu / KX, (Y - g.ay - mu) / KY);
        if (thi >= tlo) { SKIP[n++] = W2 + KX * tlo; SKIP[n++] = W2 + KX * thi; }
      }
      sortSkips(n);
      let i = Math.max(0, Math.floor((xl + b.lw) * k - 0.5));
      const iEnd = Math.min(Wp - 1, Math.ceil((xr + b.lw) * k - 0.5));
      let si = 0;
      while (i <= iEnd) {
        const X = (i + 0.5) * inv - b.lw;
        if (si < n && X >= SKIP[si]) {
          if (X <= SKIP[si + 1]) i = Math.max(i + 1, Math.floor((SKIP[si + 1] + b.lw) * k - 0.5) + 1);
          si += 2;
          continue;
        }
        if (sampleBlock(cyl, cube, bandCube, bands, k, X, Y)) {
          const o = (j * Wp + i) * 4;
          px[o] = OUT[0]; px[o + 1] = OUT[1]; px[o + 2] = OUT[2]; px[o + 3] = 255;
        }
        i++;
      }
    }
    c.putImageData(img, 0, 0);
    c.setTransform(k, 0, 0, -k, b.lw * k, b.th * k);   // 原点在积木底面中心，y 朝上

    // 平的面垫在逐像素算好的颜色后面（destination-over 只填还空着的像素），先画的在前面
    c.globalCompositeOperation = 'destination-over';
    if (cyl) {
      const R = W2, R0 = g.R0, m = 2 * inv;
      c.fillStyle = s.top;
      c.beginPath(); c.ellipse(0, H, R0, CYL_E * R0, 0, 0, TAU); c.fill();
      if (bands) {
        c.fillStyle = cylBodyGrad(c, bandCube, R);
        for (let i = 0; i < bands.length; i += 2) {
          const y0 = bands[i], y1 = bands[i + 1];
          c.beginPath();
          c.moveTo(-R - m, y0); c.lineTo(-R - m, y1); c.lineTo(-R, y1);
          c.ellipse(0, y1, R, CYL_E * R, 0, Math.PI, TAU, false);
          c.lineTo(R + m, y1); c.lineTo(R + m, y0); c.lineTo(R, y0);
          c.ellipse(0, y0, R, CYL_E * R, 0, TAU, Math.PI, true);
          c.closePath(); c.fill();
        }
      }
      c.fillStyle = cylBodyGrad(c, cube, R);
      c.fillRect(-R - m, -CYL_E * R - m, 2 * (R + m), H + CYL_E * R + m);
    } else {
      const xa = g.ax, xb = g.bx, ya = g.ay, yb = g.by, za = g.az, zb = g.bz;
      if (bands) {
        for (let i = 0; i < bands.length; i += 2) {
          const y0 = bands[i], y1 = bands[i + 1];
          c.fillStyle = bandSet.base;
          c.fillRect(xa - KX * D2, y0 - KY * D2, xb - xa, y1 - y0);
          c.fillStyle = bandSet.side;
          c.beginPath();
          c.moveTo(W2 + KX * za, y0 + KY * za); c.lineTo(W2 + KX * zb, y0 + KY * zb);
          c.lineTo(W2 + KX * zb, y1 + KY * zb); c.lineTo(W2 + KX * za, y1 + KY * za);
          c.closePath(); c.fill();
        }
      }
      c.fillStyle = s.base;
      c.fillRect(xa - KX * D2, ya - KY * D2, xb - xa, yb - ya);
      c.fillStyle = s.top;
      c.beginPath();
      c.moveTo(xa + KX * za, H + KY * za); c.lineTo(xb + KX * za, H + KY * za);
      c.lineTo(xb + KX * zb, H + KY * zb); c.lineTo(xa + KX * zb, H + KY * zb);
      c.closePath(); c.fill();
      c.fillStyle = s.side;
      c.beginPath();
      c.moveTo(W2 + KX * za, ya + KY * za); c.lineTo(W2 + KX * zb, ya + KY * zb);
      c.lineTo(W2 + KX * zb, yb + KY * zb); c.lineTo(W2 + KX * za, yb + KY * za);
      c.closePath(); c.fill();
    }

    // 按真实的圆角轮廓裁边：内核的投影往外扩一个“球的投影”（椭圆）。先把椭圆变回圆，扩完再变回来
    c.globalCompositeOperation = 'destination-in';
    c.fillStyle = '#000';
    c.save();
    let pts;
    if (cyl) {
      const R0 = g.R0, n = 24;
      pts = [];
      for (let i = 0; i <= n; i++) {
        const a = i / n * Math.PI;
        pts.push(R0 * Math.cos(a), (g.y1 + CYL_E * R0 * Math.sin(a)) / CYL_S);
      }
      for (let i = 0; i <= n; i++) {
        const a = Math.PI + i / n * Math.PI;
        pts.push(R0 * Math.cos(a), (g.y0 + CYL_E * R0 * Math.sin(a)) / CYL_S);
      }
      c.scale(1, CYL_S);
    } else {
      const A = BOX_A, det = A.a * A.d - A.b * A.b;
      const xa = g.ax, xb = g.bx, ya = g.ay, yb = g.by, za = g.az, zb = g.bz;
      const hexv = [xa, ya, za, xb, ya, za, xb, ya, zb, xb, yb, zb, xa, yb, zb, xa, yb, za];
      pts = [];
      for (let i = 0; i < 18; i += 3) {
        const X = hexv[i] + KX * hexv[i + 2], Y = hexv[i + 1] + KY * hexv[i + 2];
        pts.push((A.d * X - A.b * Y) / det, (A.a * Y - A.b * X) / det);
      }
      c.transform(A.a, A.b, A.b, A.d, 0, 0);
    }
    offsetPath(c, pts, r);
    c.fill();
    c.restore();
    c.globalCompositeOperation = 'source-over';
  }

  // 整块再叠一层很淡的光：左上亮、右下暗，面上就不是死板的平涂
  function lightOverlay(c, b) {
    const x0 = -b.halfX, x1 = b.halfX, y0 = b.yb, y1 = b.yt;
    const g = c.createLinearGradient(x0, y1, x1, y0);
    g.addColorStop(0, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.45, 'rgba(255,255,255,0)');
    g.addColorStop(1, 'rgba(26,18,52,0.13)');
    c.globalCompositeOperation = 'source-atop';
    c.fillStyle = g;
    c.fillRect(x0, y0, x1 - x0, y1 - y0);
    c.globalCompositeOperation = 'source-over';
  }

  function blockBitmap(b, k) {
    const cv = makeCanvas(b.ww * k, b.wh * k);
    rasterBlock(cv, b, k);                  // 画完后坐标系停在积木底面中心，y 朝上
    lightOverlay(cv.getContext('2d'), b);
    return cv;
  }

  function buildBlockSprite(b) {
    b.spr = blockBitmap(b, spriteK);
    b.sprK = spriteK;
    b.released = false;
  }

  // 关卡牌上的小积木：和游戏里的积木同一套画法，四站各一张，开局前画好
  const TAG_ICONS = ZONES.map((z, i) => {
    const type = z.icon[0], cyl = type === 'cyl';
    const b = { type, w: cyl ? 98 : 84, h: 62, d: 80, col: COLORS[ZONE_FROM[i] + z.icon[1]] };
    geom(b);
    const k = 0.23, px = 3;                 // 每个世界单位多少 CSS 像素；按 3 倍屏的清晰度画
    const cv = blockBitmap(b, k * px);
    cv.style.width = (cv.width / px) + 'px';
    cv.style.height = (cv.height / px) + 'px';
    return cv;
  });

  // 复活弹窗上的小图：三块叠着，最上面一块歪倒（照录屏的构图，用我们自己的积木）
  (function buildRevivePic() {
    const px = 3, k = 0.36, w = 120, h = 84;
    const cv = makeCanvas(w * px, h * px), c = cv.getContext('2d');
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
    c.scale(px, px);
    c.fillStyle = 'rgba(0, 0, 0, .28)';
    c.beginPath(); c.ellipse(60, 75, 34, 6, 0, 0, TAU); c.fill();
    const list = [[2, 56, 75, 0], [3, 60, 53, 0.04], [0, 69, 30, 0.34]];     // 第几种颜色、底面中心的位置、歪多少
    for (let i = 0; i < list.length; i++) {
      const o = list[i], b = { type: 'box', w: 96, h: 60, d: 80, col: COLORS[o[0]] };
      geom(b);
      c.save();
      c.translate(o[1], o[2]); c.rotate(o[3]);
      c.drawImage(blockBitmap(b, k * px), -b.lw * k, -b.th * k, b.ww * k, b.wh * k);
      c.restore();
    }
    ui.revivePic.appendChild(cv);
  })();

  function ensureSprite(b) {
    if (b.sprK !== spriteK) buildBlockSprite(b);
  }

  function releaseSprite(b) {
    b.spr = null;
    b.sprK = 0;
    b.released = true;
  }

  // ---------- 飘字位图：文字 + 描边一次画好 ----------
  let measureCtx = null;
  function textSprite(text, size, color) {
    const key = text + '|' + size + '|' + color;
    let sp = textSprites.get(key);
    if (sp) return sp;
    const font = `900 ${size}px ${fontFamily()}`;
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    const m = measureCtx;
    m.font = font;
    const pad = size * 0.4;
    const w = m.measureText(text).width + pad * 2;
    const h = size * 1.5;
    const cv = makeCanvas(w * DPR, h * DPR);
    const c = cv.getContext('2d');
    c.scale(DPR, DPR);
    c.font = font;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.lineWidth = Math.max(3, size * 0.22);
    c.strokeStyle = 'rgba(40,50,100,0.4)';
    c.strokeText(text, w / 2, h / 2);
    c.fillStyle = color;
    c.fillText(text, w / 2, h / 2);
    sp = { cv, w, h };
    textSprites.set(key, sp);
    return sp;
  }

  const PTS_TEXT = Array.from({ length: Math.max(...PRECISE_PTS) + 1 }, (_, n) => `+${n}`);
  const ptsSprite = (n) => textSprite(PTS_TEXT[n], Math.round(16 * s), '#ffffff');
  // 精准光圈上 6 个小白点的方向（45°、90°、135°…，上下两点稍微靠外）
  const DOT_COS = [0.707, 0, -0.707, -0.707, 0, 0.707];
  const DOT_SIN = [-0.707, -1.35, -0.707, 0.707, 1.35, 0.707];

  // 预热：提前生成常用飘字，并把所有位图先画一次（尺寸 1 像素，下一帧就被天空盖掉），
  // 让月亮、行星这些第一次出现时不用临时上传纹理，避免那一帧卡一下
  function prewarm() {
    ptsSprite(1); ptsSprite(2);
    for (let i = 0; i < PRECISE_PTS.length; i++) ptsSprite(PRECISE_PTS[i]);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    const list = [skyAtlas, sprites.sun[0], sprites.sun[1], sprites.moon, sprites.planet, sprites.dot, sprites.island, sprites.rock];
    for (let i = 0; i < list.length; i++) ctx.drawImage(list[i], 0, 0, 1, 1);
    for (let v = 0; v < 2; v++) for (let i = 0; i < sprites.clouds[v].length; i++) ctx.drawImage(sprites.clouds[v][i], 0, 0, 1, 1);
    textSprites.forEach((sp) => ctx.drawImage(sp.cv, 0, 0, 1, 1));
  }

  let fontStack = '';
  function fontFamily() {
    if (!fontStack) fontStack = getComputedStyle(document.body).getPropertyValue('font-family') || 'sans-serif';
    return fontStack;
  }

  // ---------- 背景元素（随机一次，之后固定） ----------
  const CLOUD_GAP = 85;
  const CLOUDS = [];
  for (let i = 0; i < 18; i++) {
    CLOUDS.push({
      u: Math.random(),
      y: i * CLOUD_GAP + Math.random() * 40 - 40,
      p: 0.45 + Math.random() * 0.35,
      k: (0.7 + Math.random() * 0.7) / 1.4,
      sp: 4 + Math.random() * 10,
      v: i % 2,
      off: 0,                    // 在首页要上下挪多少像素，才不压在标题文字后面
    });
  }
  const CLOUD_PERIOD = CLOUDS.length * CLOUD_GAP;
  // 云在屏幕上的高度（还没算为首页文字挪开的部分）
  function cloudY(c, cam) {
    const rel = c.y - cam * c.p;
    return H * 0.5 - (((rel % CLOUD_PERIOD) + CLOUD_PERIOD * 1.5) % CLOUD_PERIOD - CLOUD_PERIOD / 2) * s;
  }
  // 首页：和标题、副标题、最高分那几行同一高度的云，就近挪到文字上面或下面。
  // 原来压得越深挪得越远，免得几朵云排成一条线。进游戏后也留在新位置，开局时云不会多动一下
  function clearTitle(top, bottom) {
    const cam = (readyY - H / 2) / (s * readyZoom);
    for (let i = 0; i < CLOUDS.length; i++) {
      const c = CLOUDS[i], rr = sprites.cloudR * c.k, y = cloudY(c, cam);
      const hi = top - rr * 0.95, lo = bottom + rr;      // 云底不低于 top、云顶不高于 bottom 时，云心所在的高度
      const up = (hi - y) * 1.5, down = (lo - y) * 1.5;
      // 往上挪会只剩一截云底露在屏幕顶上的，改成往下挪
      c.off = y <= hi || y >= lo ? 0 : -up < down && y + up > rr * 0.3 ? up : down;
    }
  }

  const STARS = [];
  for (let i = 0; i < 110; i++) {
    STARS.push({ u: Math.random(), v: Math.random(), r: Math.random() < 0.15 ? 2 : 1.2, ph: Math.random() * TAU });
  }

  // 倒计时圆环和数字：所有可能的值提前做成字符串，每帧只比较、不拼字符串
  const RING_C = 2 * Math.PI * 19;
  const RING_STEPS = 120;
  const DASH = [];
  for (let i = 0; i <= RING_STEPS; i++) DASH.push((RING_C * (1 - i / RING_STEPS)).toFixed(2));
  const SEC = [];
  for (let i = 0; i <= TURN_TIME; i++) SEC.push(String(i));
  const COMBO_TEXT = [];
  const comboText = (n) => COMBO_TEXT[n] || (COMBO_TEXT[n] = `连击 ${n}`);

  // ---------- 游戏状态 ----------
  let mode = 'ready';            // ready | playing | dying | revive（问要不要复活）| over
  let phase = 'swing';           // swing 摇摆 / 下落中 | settle 等落稳 | banner 过站横幅
  let paused = false;
  let tower = [];                // 已经放稳的积木，从下往上
  let current = null;            // 正在摇摆或下落的积木
  const groups = [];             // 翻倒掉下去的积木（一块或一整段）
  const effects = [];            // 落地波纹、计分光圈、飘字
  let pendB = null, pendPts = 0, pendPrecise = false, pendWiden = false;   // 落地了、还没计分的那一块
  let accSound = 0;               // 计分那一刻要响的声音：1 变宽，2 连击，3 连击 + 送奖励分
  let nextB = null, wideB = null; // 等积木站稳时提前做好的：下一块、刚放的那块变宽后的样子
  let camTop = 0, camCX = CX;    // 镜头跟着的塔顶：落稳计分以后才更新
  // 整塔摇晃：塔顶此刻往右挪了多少、幅度、相位、重心靠边的程度（0～1）、弯曲用的塔高（平滑地跟着塔顶）
  let swU = 0, swA = 0, swPh = 0, swLean = 0, swH = 60;
  let score = 0, floors = 0, combo = 0, maxCombo = 0, perfects = 0;
  let best = 0, far = 0;          // 最佳分数、最远叠到过第几层（首页写“最远抵达某站”用），启动后从存档里读
  let runBest = 0;                // 这一局开始时的最佳：复活后接着玩，也要跟开局前的纪录比
  let revived = false;            // 这一局的免费复活用掉了没有
  let undo = [];                  // 跟着最后一块一起倒掉的那些积木（倒之前的样子），复活时立回去
  let mend = 0, mendFrom = 0;     // 复活动画：1 → 0；从第几块起是立回去的
  let zoneIdx = 0, spawnCount = 0;
  let settleT = 0, bannerT = 0, bannerOn = false, rewardT = 0, rewardOn = false, timeLeft = TURN_TIME;
  let camY = 0, camX = CX, zoom = 1, viewX = 0, skyAlt = 0, time = 0, dyingT = 0, overAt = 0;
  let countT = -1, countShown = -1;
  let leaving = false;           // 结算页点了回首页、卡片正在淡掉
  const LEAVE_MS = 150;          // 照录屏：点回首页 0.15 秒后切成首页（按真实时间，和卡片的淡出动画同步）
  // 提示小牌（照录屏）：每局开头跟着第一块走一遍「点一下，落下 → 落下了 → 等它站稳 → 接住了」，第二块接住再提示一次
  let hintStep = 0, hintT = 0, hintOn = false;
  let hudBestShown = null;
  let readyY = 0;                // 首页时浮空岛草地在屏幕上的高度
  let readyZoom = 1;             // 首页放不下三块积木时整体缩小一点
  let playY = 0;                 // 游戏中塔顶在屏幕上的高度

  const topSurface = () => { const n = tower.length; return n ? tower[n - 1].y + tower[n - 1].h : 0; };
  const topX = () => { const n = tower.length; return n ? tower[n - 1].x : CX; };
  // 高度 y 处被摇晃挪开了多少（往右为正）。塔上积木的 x 都按不晃时记，画的时候和比较落点时再加上这个
  const swayAt = (y) => { const r = y / swH; return swU * r * r; };
  const topViewX = () => topX() + swayAt(topSurface());   // 塔顶中心此刻在画面上的位置
  // 摇摆和镜头的中心：跟着塔顶走一半，塔歪了积木也够得着
  // 录屏里镜头从不左右移动，摇摆中心始终在屏幕中线（塔叠歪了也一样，要自己等它摆到塔顶上方）
  const swingCenter = () => CX;
  const swingPeriod = () => Math.max(SWING_MIN, 1 / (SWING_F0 + SWING_DF * floors));

  function zoneFor(f) {
    let i = 0;
    while (i + 1 < ZONES.length && f >= ZONES[i + 1].from) i++;
    return i;
  }

  // 第 f 层的天空走到哪：每一站从自己的颜色匀着走到下一站的颜色，正好过关时到位
  function skyFor(f) {
    const i = zoneFor(f), a = ZONES[i];
    if (i + 1 === ZONES.length) return Math.min(SKY_MAX, a.sky + (f - a.from) * SKY_PER_FLOOR);
    const b = ZONES[i + 1];
    return a.sky + (b.sky - a.sky) * (f - a.from) / (b.from - a.from);
  }

  // 首页：让摇摆的积木落在“开始游戏”按钮下方
  // 游戏中：塔顶一般放在屏幕 60% 高度；矮屏（手机横屏）再往下放，摇摆的积木不压住顶部分数和连击
  function measureReady() {
    // 首页（照录屏）：岛在「开始游戏」上方，岛上叠着三块，最上面一块在摆；文字和按钮之间放不下就整体缩小
    const btn = ui.startBtn;
    const textBottom = ui.startBest.offsetTop + ui.startBest.offsetHeight + 10;
    const room = btn.offsetTop - 12 - textBottom;
    const need = (HOME_H + GAP + 66 + 30 + 30) * s;       // 三块 + 空当 + 摆动的一块 + 顶面进深 + 岛的前沿
    readyZoom = Math.max(0.5, Math.min(1, room / need));
    readyY = btn.offsetTop - 12 - 30 * s * readyZoom;
    // 竖屏很窄，积木会摆到左上角那一列下面，要把提示小牌那一行也让出来；横屏摆不到那里
    const hudBottom = ui.hud.offsetTop + (W < H ? ui.tapHint.offsetTop + 28 : ui.combo.offsetTop + 30);
    playY = Math.min(H - 40 * s, Math.max(0.6 * H, hudBottom + 12 + (GAP + 85) * s));
    clearTitle(ui.title.offsetTop - 8, textBottom);
  }

  // 结束时把整座塔缩放到结算卡片旁边的空白里，方便截图
  const over = { side: false, top: 0, bottom: 0, right: 0 };
  function measureOverArea() {
    const card = ui.card;
    // offsetTop / offsetLeft 不受 transform 影响
    over.side = card.offsetLeft > W * 0.4 && card.offsetTop < H * 0.4;   // 横屏：卡片在右侧
    if (over.side) {
      over.top = H * 0.08;
      over.bottom = H * 0.92;
      over.right = card.offsetLeft - 16;
    } else {
      over.top = H * 0.06 + 8;
      over.bottom = Math.max(over.top + H * 0.3, card.offsetTop - 34);  // 减去“新纪录”角标和留白
      over.right = W;
    }
  }
  const ov = { z: 1, cam: 0, x: 0 };
  function overView() {
    const top = topSurface() + 70;
    const bottom = -ISLAND_DEPTH - 10;
    let z = Math.min(1, (over.bottom - over.top) / ((top - bottom) * s));
    if (over.side) z = Math.min(z, (over.right - 24) / (LOGIC_W * s));
    const S = s * z;
    ov.z = z;
    ov.cam = (top + bottom) / 2 + ((over.top + over.bottom) / 2 - H / 2) / S;
    ov.x = over.right / 2;
    return ov;
  }

  // 首页岛上先叠好的三块（尺寸、颜色、左右错开一点都是定死的）
  const HOME = [[104, 62, 90, 0, -3], [96, 60, 86, 2, 7], [100, 62, 88, 3, 1]];
  const HOME_H = 62 + 60 + 62;
  function homeTower() {
    let y = 0;
    for (let i = 0; i < HOME.length; i++) {
      const h = HOME[i], b = makeBlock(false, zoneIdx);
      b.type = 'box'; b.w = h[0]; b.h = h[1]; b.d = h[2]; b.col = COLORS[h[3]];
      b.x = CX + h[4]; b.y = y; b.fade = 1;
      geom(b);
      ensureSprite(b);
      tower.push(b);
      y += b.h;
    }
    lastColor = HOME[HOME.length - 1][3];
  }

  // dur 为 0 表示一直亮到下一条；plus 是奖励类提示前面的绿色加号
  function showHint(text, dur, plus) {
    ui.tapHint.textContent = text;
    if (plus) ui.tapHint.classList.add('plus'); else ui.tapHint.classList.remove('plus');
    ui.tapHint.classList.add('show');
    hintOn = true; hintT = dur;
  }
  function hideHint() {
    if (!hintOn) return;
    ui.tapHint.classList.remove('show');
    hintOn = false; hintT = 0;
  }

  function resetRun(home) {
    hintStep = 0; hideHint();
    tower = [];
    undo = []; revived = false; mend = 0; runBest = best;
    ui.reviveScreen.classList.remove('show', 'armed');
    groups.length = 0;
    effects.length = 0;
    pendB = null; nextB = null; wideB = null;
    camTop = 0; camCX = CX;
    swU = 0; swA = 0; swPh = 0; swLean = 0; swH = 60;
    score = 0; floors = 0; combo = 0; maxCombo = 0; perfects = 0;
    zoneIdx = 0; spawnCount = 0; lastColor = -1; countT = -1;
    hideBanner(); hideReward();
    updateScore(false);
    syncCombo();
    if (home) homeTower();
    spawn();
  }

  // 刚放的那块变宽后的样子（另做一份，计分那一刻再换上去）；已经够宽就不变
  function makeWide(b) {
    const nw = Math.min(165, b.w * 1.38);       // 照录屏：119 变到 164，约 1.38 倍
    if (nw <= b.w + 2) return null;
    const g = Object.assign({}, b);
    g.w = nw;
    if (!g.cyl) g.d = Math.min(g.d * 1.1, 110);
    g.spr = null; g.sprK = 0;
    geom(g);
    return g;
  }

  // 生成位图是最费时的一步。趁积木在站稳、画面几乎不动时提前做好，出新块和变宽那一帧就只剩贴图。
  // 一帧只做一张；做好后先画 1 像素（马上被天空盖掉），让浏览器把图准备好
  function prepSprites(f) {
    let b = null;
    if (pendB && pendWiden && !wideB) b = wideB = makeWide(pendB);
    if (!b && !nextB) b = nextB = makeBlock(false, zoneFor(f));   // f：出下一块时的层数，计分后可能正好过关，要用过关后的颜色和大小
    if (!b) return;
    buildBlockSprite(b);
    ctx.drawImage(b.spr, 0, 0, 1, 1);
  }

  function spawn() {
    const b = nextB || makeBlock(tower.length === 0, zoneIdx);
    nextB = null;
    const fromLeft = spawnCount % 2 === 0;
    spawnCount++;
    b.phase = fromLeft ? -Math.PI / 2 - SPAWN_LEAD : Math.PI / 2 - SPAWN_LEAD;
    b.x = swingCenter() + AMP * Math.sin(b.phase);
    b.y = topSurface() + GAP;
    ensureSprite(b);
    current = b;
    timeLeft = TURN_TIME;
    phase = 'swing';
  }

  function drop() {
    if (mode !== 'playing' || paused || phase !== 'swing' || !current || current.falling) return;
    current.falling = true;
    current.vy = 0;
    sound.release();
    if (hintStep === 1) { hintStep = 2; showHint('落下了', 0, false); }
  }

  function dropAway(list, px, py, dir, tip, vy) {
    let M = 0, MX = 0, MY = 0, top = py;
    let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;   // 这一段在画面上占的范围
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      M += b.mass; MX += b.mass * b.x; MY += b.mass * (b.y + b.h / 2);
      if (b.y + b.h > top) top = b.y + b.h;
      y0 = Math.min(y0, b.y + b.yb); y1 = Math.max(y1, b.y + b.yt);
      x0 = Math.min(x0, b.x - b.halfX); x1 = Math.max(x1, b.x + b.halfX);
    }
    const cx = MX / M, cy = MY / M;
    const k = Math.sqrt(65 / Math.max(65, top - py));   // 一整段一起倒时转得慢一些
    groups.push({
      list, dir, k, cx, cy,
      px: tip ? px : cx, py: tip ? py : cy,               // 绕边缘转；直接掉下去的绕重心转
      th: 0, om: tip ? dir * TIP_W0 * k : dir * 1.3,
      free: !tip, ft: tip ? 0 : TIP_RUB, tx: 0, ty: 0,
      vx: tip ? 0 : dir * 45, vy: tip ? 0 : -vy,
      // 转动中心总在这一段的外框里，段上任何一点离它都不超过外框的长 + 宽；整段掉出画面才删
      reach: (y1 - y0) + (x1 - x0),
    });
  }

  // 翻过边缘以后脱离：把转动中心从边缘换到重心，画面不跳；带上此刻的速度往下掉
  function detach(g) {
    const c = Math.cos(g.th), sn = Math.sin(g.th);
    const rx = g.cx - g.px, ry = g.cy - g.py;
    const vx = g.om * (-sn * rx + c * ry), vy = g.om * (-c * rx - sn * ry);
    g.tx += c * rx + sn * ry - rx;
    g.ty += -sn * rx + c * ry - ry;
    g.px = g.cx; g.py = g.cy;
    g.vx = g.dir * Math.max(Math.abs(vx), 80 * g.k);
    g.vy = vy;
    g.om *= 0.85;
    g.free = true;
  }

  function land() {
    const cur = current;
    current = null;
    const n = tower.length;
    const sup = n ? tower[n - 1] : null;
    const supX = sup ? sup.x : CX;
    const supHalf = sup ? sup.w / 2 : GROUND_HALF;
    const fallV = cur.vy;
    cur.y = sup ? sup.y + sup.h : 0;
    cur.falling = false;
    cur.pinned = false;
    cur.fade = 1;
    // 塔在晃：把落点换算成塔不晃时的坐标再比较（积木在画面上落在哪，就算落在塔顶的哪里）
    const sw = swayAt(cur.y + cur.h / 2);
    const dx = cur.x - sw - supX;

    // 完全没碰到塔顶：直接掉下去
    if (Math.abs(dx) >= supHalf + cur.w / 2 - 1) {
      combo = 0;
      undo = [];
      dropAway([cur], cur.x, cur.y, dx > 0 ? 1 : -1, false, fallV);
      gameOver();
      return;
    }
    cur.x -= sw;

    const precise = Math.abs(dx) <= PRECISE_TOL;
    // 精准不自动对正，落在哪就在哪；加分随连击递增（此刻 combo 还是放这块之前的次数）。
    // 其余只要接住都 +2；第一块放到岛上没对准只有 +1（这两条照录屏）
    const pts = precise ? PRECISE_PTS[Math.min(combo, PRECISE_PTS.length - 1)] : sup ? 2 : 1;
    tower.push(cur);

    // 稳不稳：从上往下累加重心，哪一层的重心超出它和下面那块的接触范围，这一层以上整段翻倒
    // 顺便算塔歪得多厉害：每一层的重心离接触范围中点多远（到边上为 1），按这一层以上占全塔的重量加权，取最大
    let M = 0, MX = 0, failAt = -1, failDir = 0, failPivot = 0, topLo = 0, topHi = 0, leanM = 0;
    for (let i = tower.length - 1; i >= 0; i--) {
      const b = tower[i];
      M += b.mass;
      MX += b.mass * b.x;
      const X = MX / M;
      const below = i > 0 ? tower[i - 1] : null;
      const lo = Math.max(b.x - b.w / 2, below ? below.x - below.w / 2 : CX - GROUND_HALF);
      const hi = Math.min(b.x + b.w / 2, below ? below.x + below.w / 2 : CX + GROUND_HALF);
      if (i === tower.length - 1) { topLo = lo; topHi = hi; }
      if (X < lo || X > hi) { failAt = i; failDir = X > hi ? 1 : -1; failPivot = X > hi ? hi : lo; }
      else if (hi > lo) {
        const r = Math.abs(X - (lo + hi) / 2) / ((hi - lo) / 2);
        if (r * M > leanM) leanM = r * M;
      }
    }
    if (failAt >= 0) {
      combo = 0;
      const part = tower.splice(failAt);
      undo = part.slice(0, -1).map((b) => Object.assign({}, b));     // 复活时要立回去的（刚放的这块不算）
      effects.push({ type: 2, x: cur.x, y: cur.y, w: cur.w, h: cur.h, t: 0, dur: 0.32, k: false, sp: null });
      sound.place();
      // 翻下去的这一段换回画面上的位置（带上此刻的摇晃），之后按普通物体掉下去，画面不跳
      for (let i = 0; i < part.length; i++) part[i].x += swayAt(part[i].y + part[i].h / 2);
      dropAway(part, failPivot + swayAt(part[0].y), part[0].y, failDir, true, 0);
      gameOver(FAIL_CUE);
      return;
    }
    swLean = leanM / M;

    if (precise) {
      combo++;
      perfects++;
      if (combo > maxCombo) maxCombo = combo;
    } else {
      combo = 0;
    }

    // 落地：整座塔跟着往下一沉再弹回（录屏里约 3 像素），下面那块沉得少一些
    cur.dip = 0; cur.dipA = 5;
    if (sup && sup.dip >= DIP_DUR) { sup.dip = 0; sup.dipA = 1.8; }
    effects.push({ type: 2, x: cur.x, y: cur.y, w: cur.w, h: cur.h, t: 0, dur: 0.32, k: false, sp: null });

    // 落地晃动（照录屏）：压在方块上放得再偏也不晃；压在圆柱上、探出了圆柱边缘才晃，探出越多歪得越多
    cur.wob = 0;
    const mid = (topLo + topHi) / 2, half = (topHi - topLo) / 2;
    const frac = half > 0 ? Math.abs(cur.x - mid) / half : 0;
    if (sup && sup.cyl && frac > 0.03) {
      cur.wobA = Math.min(WOB_MAX, frac * WOB_K);
      cur.wobDir = cur.x > mid ? 1 : -1;
      cur.wobPx = cur.wobDir > 0 ? topHi : topLo;
    }

    // 落地那一下只响普通的“叮”（录屏如此，精准也一样）；连击、变宽、过关的声音都等计分那一刻再响
    sound.place();
    if (precise) vibrate('light');
    if (hintStep === 2) { hintStep = 3; showHint('等它站稳', 0, false); }
    pendB = cur;
    pendPts = pts;
    pendPrecise = precise;
    pendWiden = precise && combo % WIDEN_EVERY === 0;

    // 塔很高时，最下面的积木释放位图，省内存
    const old = tower.length - 1 - KEEP_SPRITES;
    if (old >= 0 && !tower[old].released) releaseSprite(tower[old]);

    phase = 'settle';
    settleT = cur.wobA > 0 ? SETTLE + 0.28 : SETTLE;
  }

  // 落稳了：加分、飘字、光圈，镜头上移，出下一块（录屏里这几样是同一刻出现的）
  function accept() {
    const cur = pendB;
    if (!cur) return;
    pendB = null;
    floors++;
    const bonus = pendPrecise && combo % BONUS_EVERY === 0;     // 连着精准满 10、20、30…次
    score += pendPts + (bonus ? BONUS_PTS : 0);

    // 连续精准奖励：刚放的积木变宽，下一块更好放
    let widened = false;
    if (pendWiden) {
      const g = wideB || makeWide(cur);
      if (g) {
        ensureSprite(g);               // 一般早就做好了；中途改过窗口大小才会重做
        cur.gs = cur.w / g.w;
        cur.gt = 0;
        cur.w = g.w; cur.d = g.d;
        geom(cur);
        cur.spr = g.spr; cur.sprK = g.sprK;
        widened = true;
      }
    }
    wideB = null;

    // 连着来的时候旧飘字立刻开始淡出，避免几行字叠在一起
    for (let i = 0; i < effects.length; i++) {
      const f = effects[i];
      if (f.type === 1 && f.t < f.dur * 0.75) f.t = f.dur * 0.75;
    }
    effects.push({
      type: 1, x: cur.x, y: cur.y + cur.h, w: 0, h: 0, t: 0, dur: 0.63, k: false,   // 照录屏：+N 一共亮 0.63 秒
      sp: ptsSprite(pendPts),
    });
    accSound = bonus ? 3 : widened ? 1 : pendPrecise && combo >= 2 ? 2 : 0;
    if (widened) { hintStep = 0; showHint('平台变宽', 1.3, true); }
    else if (hintStep === 3) { hintStep = 4; showHint('接住了', 0.3, false); }
    else if (hintStep === 4) { hintStep = 0; showHint('又接住一块', 0.3, false); }
    effects.push({ type: 0, x: cur.x, y: cur.y + cur.h, w: cur.w, h: cur.h, t: 0, dur: 0.5, k: pendPrecise, sp: null });
    updateScore(true);
    syncCombo();
    saveRecord();
  }

  function afterSettle() {
    accept();
    if (accSound === 3) {
      // 连着对准满 10 次：先弹奖励，收掉以后再过关或出下一块
      sound.combo(combo);
      sound.bonus();
      accSound = 0;
      showReward();
      return;
    }
    goOn();
  }

  // 计分以后往下走：到站就弹过关横幅，否则出下一块
  function goOn() {
    const z = zoneFor(floors);
    if (z > zoneIdx) {
      zoneIdx = z;
      showBanner(z);
      phase = 'banner';
      bannerT = BANNER_DUR;
      // 录屏第 12 块：连击的高音和过关那串音一起响；变宽的三个音就是过关的开头，不再重复
      if (accSound === 2) sound.combo(combo);
      sound.zone();
    } else {
      if (accSound === 1) sound.bonus();
      else if (accSound === 2) sound.combo(combo);
      spawn();
    }
  }

  // 彩纸只建一次：28 片，方向、远近、转角各不相同
  (function buildConfetti() {
    const colors = ['#d9694f', '#6fa58b', '#e2b04a', '#f1e9d2'];
    for (let i = 0; i < 28; i++) {
      const el = document.createElement('i');
      const a = -Math.PI / 2 + (i / 27 - 0.5) * 2.7 + (Math.random() - 0.5) * 0.2;
      const r = 46 + Math.random() * 74;
      el.style.background = colors[i % 4];
      el.style.setProperty('--x', `${(Math.cos(a) * r * 1.25).toFixed(0)}px`);
      el.style.setProperty('--y', `${(Math.sin(a) * r * 0.75 - 6).toFixed(0)}px`);
      el.style.setProperty('--f', `${(50 + Math.random() * 60).toFixed(0)}px`);
      el.style.setProperty('--r', `${((Math.random() - 0.5) * 300).toFixed(0)}deg`);
      el.style.animationDelay = `${(Math.random() * 0.06).toFixed(2)}s`;
      ui.confetti.appendChild(el);
    }
  })();

  function showBanner(z) {
    const zone = ZONES[z];
    ui.zoneKicker.textContent = `第 ${z + 1} 站 · ${zone.from} 层`;
    ui.zoneName.textContent = zone.name;
    ui.zoneDesc.textContent = zone.desc;
    ui.zoneNext.textContent = z + 1 < ZONES.length ? `↑ 下一站 · ${ZONES[z + 1].name}` : '';
    ui.zone.classList.add('show');
    bannerOn = true;
  }

  // 奖励弹窗上炸开的小星星和彩点，只建一次：26 片，往四周散，方向、远近、转角各不相同
  (function buildBurst() {
    const colors = ['#ffd84f', '#fff3b8', '#ff8a5c', '#8ec1ff', '#a5e8c4', '#f7a6cf'];
    for (let i = 0; i < 26; i++) {
      const el = document.createElement('i');
      const a = i / 26 * TAU + (Math.random() - 0.5) * 0.2, r = 96 + Math.random() * 74;
      el.className = i % 3 ? 'star' : 'dot';
      el.style.background = colors[i % colors.length];
      el.style.setProperty('--x', `${(Math.cos(a) * r).toFixed(0)}px`);
      el.style.setProperty('--y', `${(Math.sin(a) * r * 0.9 - 14).toFixed(0)}px`);
      el.style.setProperty('--f', `${(36 + Math.random() * 44).toFixed(0)}px`);
      el.style.setProperty('--r', `${((Math.random() - 0.5) * 260).toFixed(0)}deg`);
      ui.rewardBurst.appendChild(el);
    }
    ui.rewardNum.textContent = `+${BONUS_PTS}`;
  })();

  function showReward() {
    ui.rewardText.textContent = `连续对准 ${combo} 次`;
    ui.reward.classList.remove('out');
    ui.reward.classList.add('show');
    rewardOn = true;
    phase = 'reward';
    rewardT = REWARD_DUR;
    vibrate('medium');
  }

  function hideReward() {
    if (!rewardOn) return;
    ui.reward.classList.remove('show', 'out');
    rewardOn = false;
  }

  function hideBanner() {
    if (!bannerOn) return;
    ui.zone.classList.remove('show');
    bannerOn = false;
  }

  // 第 f 层有多高：每层涨固定的倍数，所以越往上涨得越快
  function altText(f) {
    let i = 0;
    while (i + 1 < ALT_FLOORS.length && f >= ALT_FLOORS[i + 1]) i++;
    const d = f - ALT_FLOORS[i];
    const m = ALT_M[i] * (i + 1 < ALT_M.length ? Math.pow(ALT_M[i + 1] / ALT_M[i], d / (ALT_FLOORS[i + 1] - ALT_FLOORS[i])) : Math.pow(ALT_LAST, d));
    if (m < 995) return Math.round(m / 10) * 10 + ' m';
    const km = m / 1000;
    if (km < 99.95) return km.toFixed(1) + ' km';
    if (km < 9999.5) return Math.round(km) + ' km';
    // 再高就换大单位，牌子上最多四位数：万 km → 亿 km → 光年 → 万光年 → 亿光年
    let u = ALT_UNITS.length - 1;
    while (u > 0 && km < ALT_UNITS[u][0]) u--;
    const v = Math.min(9999, km / ALT_UNITS[u][0]);
    return (v < 99.95 ? v.toFixed(1) : Math.round(v)) + ALT_UNITS[u][1];
  }

  // 关卡牌：和分数同一刻更新，过关时站名、图标一起换
  let tagZone = -1;
  function syncTag() {
    const z = zoneFor(floors);
    if (z !== tagZone) {
      tagZone = z;
      ui.tagName.textContent = ZONES[z].name;
      ui.tagIcon.textContent = '';
      ui.tagIcon.appendChild(TAG_ICONS[z]);
    }
    ui.tagAlt.textContent = altText(floors);
  }

  function updateScore(animate) {
    ui.score.textContent = String(score);
    syncTag();
    syncHudBest();
    // 录屏里分数是直接换数字，不放大弹一下
  }

  function syncHudBest() {
    // 有历史纪录时显示“最佳 N”，本局超过了就提示“新纪录！”；第一次玩不显示
    const text = runBest <= 0 ? '' : score > runBest ? '新纪录！' : `最佳 ${runBest}`;
    if (text !== hudBestShown) {
      const rowChanged = !text !== !hudBestShown;      // “最佳”这一行出现或消失，顶栏高度变了，塔的位置要重算
      ui.hudBest.textContent = text; hudBestShown = text;
      if (rowChanged) measureReady();
    }
  }

  let comboShown = -1;
  function syncCombo() {
    const n = combo >= 2 ? combo : 0;
    if (n === comboShown) return;
    comboShown = n;
    if (n) {
      ui.combo.textContent = comboText(n);
      ui.combo.classList.add('show');      // 录屏里连击牌是瞬间出现、瞬间消失的
    } else {
      ui.combo.classList.remove('show');
    }
  }

  // 倒计时圆环：只在数值变了的时候写 DOM
  let timerOn = false, timerQ = -1, timerSec = -1, timerLow = false;
  function syncTimer() {
    const on = mode === 'playing' && phase === 'swing' && !!current && !current.falling;
    if (on !== timerOn) {
      timerOn = on;
      if (on) ui.timer.classList.add('show'); else ui.timer.classList.remove('show');
    }
    if (!on) return;
    const q = Math.round(clamp01(timeLeft / TURN_TIME) * RING_STEPS);
    if (q !== timerQ) { timerQ = q; ui.timerArc.style.strokeDashoffset = DASH[q]; }
    const sec = Math.ceil(timeLeft);
    if (sec !== timerSec) {
      if (timerSec !== -1 && sec < timerSec && sec <= 3 && sec > 0) sound.tick();
      timerSec = sec;
      ui.timerNum.textContent = SEC[sec];
      const low = sec <= 3;
      if (low !== timerLow) {
        timerLow = low;
        if (low) ui.timer.classList.add('low'); else ui.timer.classList.remove('low');
      }
    }
  }

  // 存纪录。破了纪录以后每块计分时都存；塔倒、暂停（回首页要先暂停，切到后台也会自动暂停）、关掉页面时再存一次。
  // 容器的存储是异步的，只在关页面那一刻存可能来不及
  function saveRecord() {
    if (floors > far) far = floors;
    if (score > best) best = score;
    if (unsaved()) syncSave(true);
  }

  // 存档读到、存好或没存上以后，把写着纪录的几处字更新一下
  function showRecord() {
    ui.startBest.textContent = homeBestText();
    syncHudBest();
    if (mode === 'dying' || mode === 'revive' || mode === 'over') fillRecord();
  }

  function gameOver(missDelay) {
    mode = 'dying';
    dyingT = 0;
    phase = 'settle';
    sound.miss(missDelay);
    vibrate('heavy');
    hintStep = 0; hideHint();
    // 分数栏和暂停按钮都留着，0.8 秒后和结算一起瞬间切换（录屏如此）；这段时间点暂停不起作用
    saveRecord();
    hideBanner();
    syncCombo();
    fillResult();          // 先填好文字，卡片高度才准
    measureOverArea();
  }

  function fillResult() {
    ui.resultScore.textContent = String(score);
    fillRecord();
    ui.statFloors.textContent = String(floors);
    ui.statPerfect.textContent = String(perfects);
    ui.statCombo.textContent = String(maxCombo);
  }

  // 照录屏的写法：「新纪录 · 搭到某站」，下面的小牌写比之前高多少分
  const unsavedText = () => (unsaved() ? '（未保存）' : '');
  function fillRecord() {
    const isNew = score > runBest, where = `搭到${ZONES[zoneFor(floors)].name}`;
    ui.resultLabel.textContent = isNew ? `新纪录 · ${where}` : where;
    ui.resultBest.textContent = (!isNew ? `最佳纪录 ${best} 分`
      : runBest > 0 ? `新纪录 · 比之前高 ${score - runBest} 分` : '第一次纪录') + unsavedText();
  }

  // ---------- 复活：每局一次，退回到最后一块落下之前 ----------
  // 塔顶正中再放一块质量 m 的积木，整座塔离翻倒有多近：0 很稳，1 刚好要倒
  function leanWith(m) {
    let M = m, MX = m * topX(), worst = 0;
    for (let i = tower.length - 1; i >= 0; i--) {
      const b = tower[i], below = i > 0 ? tower[i - 1] : null;
      M += b.mass; MX += b.mass * b.x;
      const lo = Math.max(b.x - b.w / 2, below ? below.x - below.w / 2 : CX - GROUND_HALF);
      const hi = Math.min(b.x + b.w / 2, below ? below.x + below.w / 2 : CX + GROUND_HALF);
      if (hi <= lo) return 2;
      worst = Math.max(worst, Math.abs(MX / M - (lo + hi) / 2) / ((hi - lo) / 2));
    }
    return worst;
  }

  // 塔太歪时朝最底下那块收拢，一次收一成，收到能稳稳地再放一块为止。原来的位置记在 mx 里，动画从那里移过来
  function straighten() {
    const n = tower.length;
    const xs = tower.map((b) => b.x);
    const room = Math.max(0, GROUND_HALF - tower[0].w / 2);
    const ax = Math.max(CX - room, Math.min(CX + room, xs[0]));     // 最底下那块整个在岛上
    const m = tower[n - 1].mass;
    for (let f = 9; f >= 0 && leanWith(m) > MEND_LEAN; f--) {
      for (let i = 0; i < n; i++) tower[i].x = ax + (xs[i] - xs[0]) * f / 10;
    }
    for (let i = 0; i < n; i++) tower[i].mx = i < mendFrom ? xs[i] - tower[i].x : 0;
    swLean = Math.min(swLean, leanWith(0));
  }

  function showRevive() {
    mode = 'revive';
    overAt = performance.now();
    ui.reviveInfo.textContent = `本局 ${score} 分 · ${floors} 层`;
    ui.reviveScreen.classList.remove('armed');
    ui.reviveScreen.classList.add('show');
    setTimeout(() => { if (mode === 'revive') ui.reviveScreen.classList.add('armed'); }, RESTART_GUARD);
    try { ui.reviveBtn.focus({ preventScroll: true }); } catch (e) { ui.reviveBtn.focus(); }
  }

  const reviveReady = () => mode === 'revive' && performance.now() - overAt >= RESTART_GUARD;

  function skipRevive() {
    if (!reviveReady()) return;
    ui.reviveScreen.classList.remove('show', 'armed');
    undo = [];
    showResult();
  }

  function revive() {
    if (!reviveReady()) return;
    revived = true;
    ui.reviveScreen.classList.remove('show', 'armed');
    blurActive();
    mendFrom = tower.length;
    for (let i = 0; i < undo.length; i++) {
      const b = undo[i];
      b.wob = WOB_DUR; b.dip = DIP_DUR; b.gt = 1; b.fade = 0;
      tower.push(b);
    }
    undo = [];
    straighten();
    swH = Math.max(60, topSurface());
    const t = tower[tower.length - 1];
    effects.push({ type: 0, x: t.x, y: t.y + t.h, w: t.w, h: t.h, t: 0, dur: 0.5, k: true, sp: null });
    mend = 1;
    phase = 'mend';
    mode = 'playing';
    ui.hud.classList.remove('hide');
    ui.pauseBtn.hidden = false;
    sound.unlock();
    sound.bonus();
    showHint('复活成功', 1.3, true);
  }

  function showResult() {
    mode = 'over';
    overAt = performance.now();
    ui.result.classList.remove('armed', 'cut');
    ui.result.classList.add('show');
    // 分数从 0 滚到最终值
    countT = reduceMotion ? -1 : 0;
    countShown = reduceMotion ? score : 0;
    ui.resultScore.textContent = String(countShown);
    // 防误触期过了再把按钮变成可点的样子
    setTimeout(() => { if (mode === 'over') ui.result.classList.add('armed'); }, RESTART_GUARD);
    try { ui.restartBtn.focus({ preventScroll: true }); } catch (e) { ui.restartBtn.focus(); }
  }

  function blurActive() {
    const a = document.activeElement;
    if (a && a !== document.body && a.blur) a.blur();
  }

  function startGame() {
    if (mode !== 'ready') return;
    sound.unlock();
    sound.release(0.22);          // 录屏：进游戏约 0.27 秒后有一声和松手一样的轻响
    resetRun();                   // 首页那三块收掉，从空岛开始（录屏如此）
    mode = 'playing';
    timeLeft = TURN_TIME;
    ui.start.classList.add('cut');
    ui.start.classList.remove('show');
    ui.hud.classList.remove('hide');
    ui.pauseBtn.hidden = false;
    blurActive();
    hintStep = 1; showHint('点一下，落下', 0, false);
  }

  function restart() {
    if (mode !== 'over' || leaving || performance.now() - overAt < RESTART_GUARD) return;
    sound.unlock();
    sound.release(0.22);
    ui.result.classList.remove('show', 'armed');
    blurActive();
    resetRun();
    mode = 'playing';
    ui.hud.classList.remove('hide');
    ui.pauseBtn.hidden = false;
    hintStep = 1; showHint('点一下，落下', 0, false);
  }

  function pause() {
    if (mode !== 'playing' || paused) return;
    paused = true;
    pausedDirty = true;
    saveRecord();
    ui.pauseInfo.textContent = `${score} 分 · ${floors} 层`;
    ui.pauseScreen.classList.add('show');
    ui.zone.classList.add('under'); ui.reward.classList.add('under');
    ui.pauseBtn.hidden = true;
    try { ui.resumeBtn.focus({ preventScroll: true }); } catch (e) { ui.resumeBtn.focus(); }
  }

  function resume() {
    if (!paused) return;
    paused = false;
    ui.pauseScreen.classList.remove('show');
    ui.zone.classList.remove('under'); ui.reward.classList.remove('under');
    ui.pauseBtn.hidden = false;
    blurActive();
    sound.unlock();
  }

  const homeBestText = () => (best > 0 ? `最远抵达 · ${ZONES[zoneFor(far)].name} · 最高 ${best} 分${unsavedText()}` : '');

  // 照录屏：结算页点回首页，卡片和蓝幕在原地约 0.15 秒淡掉（后面还是倒掉的塔），然后瞬间切成首页
  function leaveResult() {
    if (mode !== 'over' || leaving || performance.now() - overAt < RESTART_GUARD) return;
    leaving = true;
    ui.result.classList.add('leaving');
    blurActive();
    setTimeout(() => { if (leaving) goHome(true); }, LEAVE_MS);
  }

  function goHome(cut) {
    leaving = false;
    paused = false;
    ui.pauseScreen.classList.remove('show');
    ui.result.classList.toggle('cut', cut === true);      // 淡到一半的卡片跟着瞬间消失，不压在首页上
    ui.result.classList.remove('show', 'armed', 'leaving');
    ui.zone.classList.remove('under'); ui.reward.classList.remove('under');
    blurActive();
    ui.startBest.textContent = homeBestText();
    resetRun(true);
    mode = 'ready';
    ui.hud.classList.add('hide');
    ui.pauseBtn.hidden = true;
    ui.start.classList.toggle('cut', cut === true);
    ui.start.classList.add('show');
  }

  // ---------- 每帧更新（不分配内存） ----------
  function update(dt) {
    time += dt;
    if (hintT > 0) { hintT -= dt; if (hintT <= 0) hideHint(); }

    // 整塔摇晃：幅度慢慢跟上目标（随层数、重心靠边的程度变大；游戏结束后慢慢停下），塔越高摆得越慢
    {
      const grow = clamp01((floors - SWAY_FROM) / (SWAY_FULL - SWAY_FROM));
      const target = mode === 'playing' ? SWAY_A * grow * (1 + SWAY_LEAN * swLean) : 0;
      swA += (target - swA) * (1 - Math.exp(-dt * (mode === 'playing' ? SWAY_EASE : 1.6)));
      if (target === 0 && swA < 0.01) swA = 0;
      swPh += dt * TAU / (SWAY_T0 + SWAY_DT * floors);
      if (swPh > TAU) swPh -= TAU;
      swU = swA * Math.sin(swPh);
      swH += (Math.max(60, topSurface()) - swH) * (1 - Math.exp(-dt * 4));
    }

    if (mode === 'ready' || mode === 'playing') {
      const cur = current;
      if (cur) {
        if (cur.fade < 1) cur.fade = Math.min(1, cur.fade + dt * 5);
        if (cur.falling) {
          cur.vy += G_FALL * ZONES[zoneIdx].g * dt;
          cur.y -= cur.vy * dt;
          const ty = topSurface();
          if (cur.y <= ty) { cur.y = ty; land(); }
        } else {
          if (!cur.pinned) {
            cur.phase += dt * TAU / swingPeriod();
            if (cur.phase > TAU) cur.phase -= TAU;
            cur.x = swingCenter() + AMP * Math.sin(cur.phase);
          }
          if (mode === 'playing') {
            timeLeft -= dt;
            if (timeLeft <= 0) { timeLeft = 0; drop(); }
          }
        }
      } else if (phase === 'settle') {
        settleT -= dt;
        if (settleT <= 0) afterSettle();
        else if (settleT < PREP_AT) prepSprites(floors + 1);
      } else if (phase === 'mend') {
        mend = Math.max(0, mend - dt / MEND_DUR);
        const a = clamp01(((1 - mend) * MEND_DUR - MEND_WAIT) / 0.3);
        for (let i = mendFrom; i < tower.length; i++) tower[i].fade = a;
        if (mend === 0) spawn(); else prepSprites(floors);
      } else if (phase === 'reward') {
        const t0 = rewardT, t1 = REWARD_DUR - REWARD_HOLD;
        rewardT -= dt;
        if (t0 > t1 && rewardT <= t1) ui.reward.classList.add('out');
        if (rewardT <= 0) { hideReward(); goOn(); }
      } else if (phase === 'banner') {
        bannerT -= dt;
        if (bannerT <= BANNER_DUR - BANNER_HOLD) hideBanner();
        if (bannerT <= 0) spawn();
      }
    }

    // 最上面几块的落地动画
    for (let i = Math.max(0, tower.length - 3); i < tower.length; i++) {
      const b = tower[i];
      if (b.wob < WOB_DUR) b.wob += dt;
      if (b.dip < DIP_DUR) b.dip += dt;
      if (b.gt < 1) b.gt = Math.min(1, b.gt + dt / 0.17);   // 录屏里约 0.17 秒就变完
    }

    // 翻倒：先绕边缘转、贴着边缘往下滑，转过约 75° 脱离，带着转速掉下去
    const lostY = camY - H / 2 / (s * zoom) - 500;
    let n = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (!g.free) {
        g.om += g.dir * TIP_A * g.k * dt;
        g.th += g.om * dt;
        const a2 = g.th * g.th * g.k;
        g.tx = -g.dir * TIP_SLIDE_X * a2;
        g.ty = -TIP_SLIDE_Y * a2;
        if (g.th * g.dir >= TIP_OFF) detach(g);
      } else {
        g.vy -= G_FREE * ZONES[zoneIdx].g * (g.ft < TIP_RUB ? 0.5 : 1) * dt;
        g.ft += dt;
        g.tx += g.vx * dt;
        g.ty += g.vy * dt;
        g.th += g.om * dt;
      }
      if (g.py + g.ty + g.reach > lostY) groups[n++] = g;   // 按整段最高可能到哪里算，塔从下面整段倒时上半截不会突然消失
    }
    groups.length = n;

    n = 0;
    for (let i = 0; i < effects.length; i++) {
      const f = effects[i];
      f.t += dt;
      if (f.t < f.dur) effects[n++] = f;
    }
    effects.length = n;

    // 镜头
    let camTarget, zoomTarget = 1, cxTarget, vxTarget = W / 2, rate = 5;
    if (mode === 'dying' || mode === 'over') {
      dyingT += dt;
      camTarget = camY; zoomTarget = zoom; cxTarget = camX; vxTarget = viewX;
      if (mode === 'dying' && dyingT > OVER_UI) {      // 录屏：落地后约 0.8 秒，分数栏一消失弹窗就出来
        ui.hud.classList.add('hide'); ui.pauseBtn.hidden = true;
        if (!revived && floors > 0) showRevive(); else showResult();     // 一块都没叠上就没什么可复活的
      }
      if (mode === 'over') {
        const v = overView();
        camTarget = v.cam; zoomTarget = v.z; cxTarget = CX; vxTarget = v.x;
      }
      rate = 3;
    } else if (mode === 'ready') {
      zoomTarget = readyZoom;
      camTarget = (readyY - H / 2) / (s * readyZoom);
      cxTarget = CX;
    } else {
      // 过关提示还亮着的时候镜头不动，暗幕收掉以后才上移（照录屏）
      if (phase !== 'settle' && !(phase === 'banner' && bannerT > BANNER_DUR - BANNER_PAN)) { camTop = topSurface(); camCX = swingCenter(); }
      camTarget = camTop + (playY - H / 2) / s;
      cxTarget = camCX;
      rate = 7;
    }
    const k = 1 - Math.exp(-dt * rate);
    camY += (camTarget - camY) * k;
    zoom += (zoomTarget - zoom) * k;
    camX += (cxTarget - camX) * k;
    viewX += (vxTarget - viewX) * k;

    const altTarget = mode === 'ready' ? 0 : skyFor(floors);
    skyAlt += (altTarget - skyAlt) * (1 - Math.exp(-dt * 1.5));


    // 结算分数滚动
    if (countT >= 0) {
      countT += dt;
      const p = Math.min(1, countT / 0.4);   // 录屏里约 0.35 秒滚完
      const v = Math.round(score * easeOut(p));
      if (v !== countShown) { countShown = v; ui.resultScore.textContent = String(v); }
      if (p >= 1) countT = -1;
    }

    syncTimer();
  }

  // ---------- 绘制（每帧只用缓存好的颜色字符串和位图） ----------
  let RS = 1, ROX = 0, ROY = 0;     // 本帧：世界单位 → 屏幕像素的缩放和原点
  let lodNow = false;               // 积木在屏幕上很小时改用简化画法
  let spriteBudget = 0;             // 本帧还能生成几张积木位图

  function drawSky() {
    const a = skyAlt < 0 ? 0 : skyAlt > SKY_MAX ? SKY_MAX : skyAlt;
    const col = Math.round(a / SKY_STEP);
    ctx.drawImage(skyAtlas, col * 3 + 1, 0, 1, SKY_H, 0, 0, W, H);
  }

  function drawStars() {
    const a = smooth(34, 54, skyAlt);
    if (a < 0.01) return;
    ctx.fillStyle = '#fff';
    const off = camY * s * 0.04;
    for (let i = 0; i < STARS.length; i++) {
      const st = STARS[i];
      let y = (st.v * H + off) % H;
      if (y < 0) y += H;
      ctx.globalAlpha = a * (0.55 + 0.45 * Math.sin(time * 2 + st.ph));
      ctx.fillRect(st.u * W, y, st.r, st.r);
    }
    ctx.globalAlpha = 1;
  }

  function drawSprite(cv, cx, cy, wCss, hCss, alpha) {
    if (alpha <= 0.005) return;
    ctx.globalAlpha = alpha;
    ctx.drawImage(cv, cx - wCss / 2, cy - hCss / 2, wCss, hCss);
  }

  function drawSunMoonPlanet() {
    const sunA = 1 - smooth(22, 36, skyAlt);
    if (sunA > 0.005) {
      const size = 30 * s * 5.6;
      const x = W * 0.22, y = H * 0.17 + smooth(0, 34, skyAlt) * H * 0.45;
      drawSprite(sprites.sun[0], x, y, size, size, sunA);
      drawSprite(sprites.sun[1], x, y, size, size, sunA * smooth(8, 30, skyAlt));
    }
    const moonA = smooth(40, 56, skyAlt);
    if (moonA > 0.005) {
      const size = 24 * s * 5.6;
      drawSprite(sprites.moon, W * 0.8, H * 0.17, size, size, moonA);
    }
    const planetA = smooth(64, 80, skyAlt);
    if (planetA > 0.005) {
      const size = 30 * s * 4;
      drawSprite(sprites.planet, W * 0.2, H * 0.3, size, size, planetA);
    }
    ctx.globalAlpha = 1;
  }

  function drawClouds() {
    const sg = findSeg(CLOUD_LEVELS, skyAlt);
    const i0 = sg.i, t = sg.t;
    const alpha = CLOUD_ALPHA[i0] + (CLOUD_ALPHA[i0 + 1] - CLOUD_ALPHA[i0]) * t;
    if (alpha < 0.02) return;
    const R = sprites.cloudR;
    const margin = 140 * s;
    const span = W + margin * 2;
    for (let i = 0; i < CLOUDS.length; i++) {
      const c = CLOUDS[i];
      const y = cloudY(c, camY) + c.off;
      const rr = R * c.k;
      if (y < -rr * 2 || y > H + rr * 2) continue;
      const x = ((c.u * span + time * c.sp * s) % span) - margin;
      const dx = x - rr * 1.75, dy = y - rr * 1.1, dw = rr * 3.6, dh = rr * 2.2;
      const set = sprites.clouds[c.v];
      ctx.globalAlpha = alpha;
      ctx.drawImage(set[i0], dx, dy, dw, dh);
      if (t > 0.01) {
        ctx.globalAlpha = alpha * t;
        ctx.drawImage(set[i0 + 1], dx, dy, dw, dh);
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawIsland() {
    const viewBottom = camY - H / 2 / RS;
    if (viewBottom > ISL_TOP) return;   // 镜头已经离岛很远
    ctx.drawImage(
      sprites.island,
      ROX + ISL_X0 * RS, ROY - ISL_TOP * RS,
      (ISL_X1 - ISL_X0) * RS, (ISL_TOP - ISL_BOTTOM) * RS,
    );
    const bob = Math.sin(time * 1.3) * 4;
    drawRock(62, -150 + bob, 1);
    drawRock(340, -128 - bob, 0.75);
    drawRock(306, -192 + bob * 0.6, 0.5);
  }

  function drawRock(x, y, k) {
    ctx.drawImage(sprites.rock, ROX + (x - 14 * k) * RS, ROY - (y + 4 * k) * RS, 28 * k * RS, 20 * k * RS);
  }

  // 简化画法：几个纯色面，不用位图（远景或位图还没生成时用）
  function drawBlockSimple(b, bx, by) {
    const col = b.col, S = RS;
    if (b.cyl) {
      const xe = b.w * 0.5 * S, ry = CYL_E * xe, h = b.h * S;
      ctx.fillStyle = col.side;
      ctx.beginPath(); ctx.ellipse(bx, by, xe, ry, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = col.base;
      ctx.fillRect(bx - xe, by - h, xe * 2, h);
      ctx.fillStyle = col.top;
      ctx.beginPath(); ctx.ellipse(bx, by - h, xe, ry, 0, 0, TAU); ctx.fill();
      return;
    }
    const D = b.d * S, Wd = b.w * S, h = b.h * S;
    const x0 = bx - Wd / 2 - KX * D / 2, x1 = x0 + Wd;
    const y0 = by + KY * D / 2, y1 = y0 - h;     // 屏幕坐标 y 朝下
    const dx = KX * D, dy = KY * D;
    ctx.fillStyle = col.side;
    ctx.beginPath(); ctx.moveTo(x1, y0); ctx.lineTo(x1 + dx, y0 - dy); ctx.lineTo(x1 + dx, y1 - dy); ctx.lineTo(x1, y1); ctx.fill();
    ctx.fillStyle = col.top;
    ctx.beginPath(); ctx.moveTo(x0, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1 + dx, y1 - dy); ctx.lineTo(x0 + dx, y1 - dy); ctx.fill();
    ctx.fillStyle = col.base;
    ctx.fillRect(x0, y1, Wd, h);
  }

  // 位图在屏幕坐标里画（不能放进翻转过的世界坐标系）；bx, by 是积木底面中心在屏幕上的位置
  function drawBlockAt(b, bx, by) {
    if (!lodNow) {
      if (b.sprK !== spriteK && !b.released && spriteBudget > 0) { buildBlockSprite(b); spriteBudget--; }
      if (b.sprK === spriteK) {
        ctx.drawImage(b.spr, bx - b.lw * RS, by - b.th * RS, b.ww * RS, b.wh * RS);
        return;
      }
    }
    drawBlockSimple(b, bx, by);
  }

  // 晃动此刻歪了多少（弧度，不带方向）：缓出歪到最大，缓入摆回来，再两下小余晃。歪得越大摆得越慢
  function wobAngle(b) {
    const a = b.wobA, k = clamp01((a - 0.105) / 0.045);
    const up = WOB_UP + 0.1 * k, down = WOB_DOWN + 0.04 * k;
    let t = b.wob;
    if (t < up) { const u = 1 - t / up; return a * (1 - u * u); }
    t -= up;
    if (t < down) { const u = t / down; return a * (1 - u * u); }
    t -= down;
    if (t < WOB_REB1) return a * 0.2 * Math.sin(t / WOB_REB1 * Math.PI);
    t -= WOB_REB1;
    if (t < WOB_REB2) return a * 0.22 * Math.sin(t / WOB_REB2 * Math.PI);
    return 0;
  }

  // 塔上积木的晃动、落地压扁、变宽动画；返回是否改了变换
  function placedTransform(b, bx, by) {
    let tf = false;
    if (b.wobA > 0 && b.wob < WOB_DUR) {
      const th = b.wobDir * wobAngle(b);
      if (th !== 0) {
        const px = ROX + b.wobPx * RS;
        ctx.translate(px, by); ctx.rotate(th); ctx.translate(-px, -by);
        tf = true;
      }
    }
    if (b.dip < DIP_DUR) {
      const t = b.dip;
      ctx.translate(0, b.dipA * Math.sin(t * 31.4) * Math.exp(-t * 12) * RS);
      tf = true;
    }
    if (b.gt < 1) {
      const gx = b.gs + (1 - b.gs) * easeOut(b.gt);
      ctx.translate(bx, by); ctx.scale(gx, 1); ctx.translate(-bx, -by);
      tf = true;
    }
    return tf;
  }

  // sway：塔上的积木跟着整塔摇晃——挪到弧上该在的位置，再顺着弧的斜率绕自己的中心转一点（最多一两度）
  function drawPlaced(b, alpha, sway) {
    const bx = ROX + (mend > 0 && sway ? b.x + b.mx * mend * mend : b.x) * RS, by = ROY - b.y * RS;
    let tf = false;
    if (sway && swU !== 0) {
      const yc = b.y + b.h * 0.5, cy = ROY - yc * RS;
      ctx.translate(bx + swayAt(yc) * RS, cy);
      ctx.rotate(2 * swU * yc / (swH * swH));
      ctx.translate(-bx, -cy);
      tf = true;
    }
    if (placedTransform(b, bx, by)) tf = true;
    if (alpha < 1) ctx.globalAlpha = alpha;
    drawBlockAt(b, bx, by);
    if (alpha < 1) ctx.globalAlpha = 1;
    if (tf) ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  function drawGroup(g) {
    const px = ROX + g.px * RS, py = ROY - g.py * RS;
    ctx.translate(px + g.tx * RS, py - g.ty * RS);
    ctx.rotate(g.th);
    ctx.translate(-px, -py);
    const list = g.list;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      drawBlockAt(b, ROX + b.x * RS, ROY - b.y * RS);
    }
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  // 瞄准辅助：塔顶中心亮点、积木投下的影子、垂下来的虚线；对准时亮点外多一圈
  function drawAim() {
    const cur = current;
    if (!cur || cur.falling || (mode !== 'playing' && mode !== 'ready')) return;
    const ty = topSurface(), tx = topViewX();
    const sy = ROY - ty * RS;
    const cxs = ROX + cur.x * RS;
    const a = cur.fade;

    // 影子（照录屏）：画在落点那一层的高度、正对积木中心，宽约积木正面的 0.6 倍，很扁、很淡；
    // 积木不在塔上方时，影子照样浮在那一层的高度上
    const rx = cur.w * 0.3 * RS;
    ctx.fillStyle = '#1e2850';
    ctx.globalAlpha = 0.08 * a;
    ctx.beginPath(); ctx.ellipse(cxs, sy, rx, rx * 0.27, 0, 0, TAU); ctx.fill();

    // 虚线：从积木底下一小段开始，一串灰色小点连到影子中心；天黑以后换成白点
    const night = smooth(30, 46, skyAlt);
    const yStart = ROY - (cur.y + cur.yb) * RS + 14 * s;
    const dot = 2.2 * s, stepY = 7 * s, dw = 1.4 * s;
    if (night < 1) {
      ctx.fillStyle = '#5a6478';
      ctx.globalAlpha = 0.32 * a * (1 - night);
      for (let y = yStart; y < sy - 2; y += stepY) ctx.fillRect(cxs - dw / 2, y, dw, dot);
    }
    if (night > 0) {
      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = 0.6 * a * night;
      for (let y = yStart; y < sy - 2; y += stepY) ctx.fillRect(cxs - dw / 2, y, dw, dot);
    }

    // 塔顶中心的白点：照录屏是压扁的小白椭圆（贴在顶面上），约 11×5 像素
    const size = 2.6 * s * 5.6;
    drawSprite(sprites.dot, ROX + tx * RS, sy, size * 2.1, size * 0.9, 1);
    if (Math.abs(cur.x - tx) <= PRECISE_TOL) {
      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(ROX + tx * RS, sy, 12 * s, 4.8 * s, 0, 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function render() {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalAlpha = 1;
    drawSky();
    drawStars();
    drawSunMoonPlanet();
    drawClouds();

    RS = s * zoom;
    ROX = viewX - camX * RS;
    ROY = H / 2 + camY * RS;
    lodNow = RS * DPR * 46 < 24;     // 普通积木在屏幕上不到 24 个物理像素高
    spriteBudget = resizedFrame ? 64 : 6;
    resizedFrame = false;

    drawIsland();

    // 只画屏幕里的那几层：先二分找到第一块露出来的
    const viewTop = camY + H / 2 / RS + 40;
    const viewBottom = camY - H / 2 / RS - 40;
    let lo = 0, hi = tower.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (tower[m].y + tower[m].yt < viewBottom) lo = m + 1; else hi = m;
    }
    for (let i = lo; i < tower.length; i++) {
      const b = tower[i];
      if (b.y + b.yb > viewTop) break;
      drawPlaced(b, b.fade, true);
    }

    drawAim();
    if (current) drawPlaced(current, current.fade, false);
    for (let i = 0; i < groups.length; i++) drawGroup(groups[i]);

    // 落地波纹（type 2）：贴着接触面的一圈淡白椭圆，只画前半圈，后半圈被积木挡住
    // 计分光圈（type 0）：从顶面中心扩散的白圈，腰上再一圈淡的；精准时圈上带 6 个小白点
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < effects.length; i++) {
      const fx = effects[i];
      if (fx.type === 1) continue;
      const p = fx.t / fx.dur;
      const e = 1 - (1 - p) * (1 - p);
      const cx = ROX + (fx.x + swayAt(fx.y)) * RS;    // 特效贴在塔上，跟着塔晃
      if (fx.type === 2) {
        const rx = fx.w * (0.56 + 0.18 * e) * RS, ry = rx * 0.28;
        const cy = ROY - fx.y * RS;
        ctx.globalAlpha = 0.5 * (1 - p);
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0.1, Math.PI - 0.1); ctx.stroke();
        // 两头各扬起两粒小灰点
        const ds = 1.3 * s, up = 6 * s * e;
        ctx.fillRect(cx - rx * 1.04 - ds, cy - up - ds, ds * 2, ds * 2);
        ctx.fillRect(cx - rx * 0.9 - ds, cy + ry * 0.4 - up * 0.6 - ds, ds * 2, ds * 2);
        ctx.fillRect(cx + rx * 1.04 - ds, cy - up - ds, ds * 2, ds * 2);
        ctx.fillRect(cx + rx * 0.9 - ds, cy + ry * 0.4 - up * 0.6 - ds, ds * 2, ds * 2);
        continue;
      }
      const cy = ROY - fx.y * RS;
      const rx = (22 + 30 * e) * RS, ry = rx * 0.28;   // 录屏里光圈大小固定，跟积木宽窄无关
      ctx.globalAlpha = 0.85 * (1 - p);
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU); ctx.stroke();
      const wx = fx.w * (0.5 + 0.1 * e) * RS;
      ctx.globalAlpha = 0.35 * (1 - p);
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.ellipse(cx, cy + fx.h * 0.5 * RS, wx, wx * 0.28, 0, 0.15, Math.PI - 0.15); ctx.stroke();
      if (fx.k) {
        ctx.globalAlpha = 0.95 * (1 - p);
        const f = 1 + 0.22 * e, dr = 2.1 * s;
        for (let j = 0; j < 6; j++) {
          const c = DOT_COS[j] * rx * f, d = DOT_SIN[j] * ry * f;
          ctx.beginPath(); ctx.arc(cx + c, cy + d, dr, 0, TAU); ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;

    // 飘字：直接贴预渲染好的文字位图
    for (let i = 0; i < effects.length; i++) {
      const fx = effects[i];
      if (fx.type !== 1) continue;
      const p = fx.t / fx.dur;
      const x = ROX + (fx.x + swayAt(fx.y)) * RS;
      // 照录屏：出现在顶面上方约 12，0.35 秒里往上飘约 22 后停住，最后 0.3 秒淡出
      const q = p < 0.55 ? p / 0.55 : 1;
      const y = ROY - fx.y * RS - (12 + 22 * (1 - (1 - q) * (1 - q))) * s;
      const alpha = p < 0.52 ? 1 : 1 - (p - 0.52) / 0.48;
      const sp = fx.sp;
      drawSprite(sp.cv, x, y, sp.w, sp.h, alpha);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- 主循环 ----------
  let last = 0;
  function frame(now) {
    if (resizePending) { resizePending = false; resize(); }
    let dt = (now - last) / 1000;
    last = now;
    // 切后台回来或长时间卡住：只走一帧，积木不会瞬移；短暂掉帧按实际时间走，节奏不乱
    if (dt > 0.1 || dt < 0) dt = 1 / 60;
    else if (dt > 0.05) dt = 0.05;
    if (!paused) {
      update(dt);
      render();
    } else if (pausedDirty) {
      pausedDirty = false;
      render();
    }
    requestAnimationFrame(frame);
  }

  // ---------- 输入 ----------
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (mode === 'playing' && !paused) {
      sound.unlock();
      drop();
    }
  }, { passive: false });

  ui.start.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    startGame();
  }, { passive: false });
  ui.startBtn.addEventListener('click', startGame);
  ui.restartBtn.addEventListener('click', restart);
  ui.resultHome.addEventListener('click', leaveResult);
  ui.reviveBtn.addEventListener('click', revive);
  ui.skipBtn.addEventListener('click', skipRevive);
  ui.pauseBtn.addEventListener('click', pause);
  ui.resumeBtn.addEventListener('click', resume);
  ui.homeBtn.addEventListener('click', () => goHome());

  ui.mute.addEventListener('click', (e) => {
    sound.muted = !sound.muted;
    muteTouched = true;
    syncSave(true);
    syncMute();
    if (!sound.muted) sound.unlock();
    // 鼠标/手指点的就把焦点还回去，免得之后按空格又触发这个按钮；键盘操作保留焦点
    if (e.detail > 0) ui.mute.blur();
  });

  function syncMute() {
    ui.mute.setAttribute('aria-pressed', sound.muted ? 'true' : 'false');
    ui.mute.setAttribute('aria-label', sound.muted ? '打开声音' : '关闭声音');
  }

  window.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    const onButton = !!active && active.tagName === 'BUTTON';

    // 弹窗里 Tab 只在弹窗的按钮之间切换
    if (e.key === 'Tab' && (mode === 'over' || mode === 'revive' || paused)) {
      if (leaving) { e.preventDefault(); return; }
      e.preventDefault();
      if (paused) (active === ui.resumeBtn ? ui.homeBtn : ui.resumeBtn).focus();
      else {
        // 结算卡片：回到首页 → 再来一局 → 声音，Shift+Tab 反过来；复活弹窗：复活 → 看成绩 → 声音
        const order = mode === 'revive' ? [ui.reviveBtn, ui.skipBtn, ui.mute] : [ui.resultHome, ui.restartBtn, ui.mute];
        const i = order.indexOf(active);
        order[(i < 0 ? (mode === 'revive' ? 0 : 1) : i + (e.shiftKey ? order.length - 1 : 1)) % order.length].focus();
      }
      return;
    }

    if ((e.key === 'Escape' || e.key === 'p' || e.key === 'P') && mode === 'playing') {
      e.preventDefault();
      if (e.repeat) return;
      if (paused) resume(); else pause();
      return;
    }

    if (e.key === 'Escape' && mode === 'revive') {
      e.preventDefault();
      if (!e.repeat) skipRevive();
      return;
    }

    const isAction = e.code === 'Space' || e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowDown';
    if (!isAction) return;
    if (onButton) return;              // 焦点在按钮上就交给按钮自己处理
    e.preventDefault();
    if (e.repeat || paused) return;
    if (mode === 'playing') { sound.unlock(); drop(); }
    else if (mode === 'ready') startGame();
    else if (mode === 'revive') revive();
    else if (mode === 'over') restart();
  });

  // 切到后台自动暂停，回来时不会错过倒计时
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('pagehide', saveRecord);
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', () => { resizePending = true; askBar(); });

  // ---------- 启动 ----------
  // 首页的镜头直接到位，不做滑动
  function snapHome() {
    zoom = readyZoom;
    camY = (readyY - H / 2) / (s * readyZoom);
    viewX = W / 2;
  }
  const bootT0 = performance.now();
  const bootInfo = launchEnv(window.xhs && window.xhs.launchOptions).windowInfo;
  if (bootInfo) applyBar(bootInfo);            // 容器打开时附带的按钮位置，第一帧就能让开；下面再问一次准的
  resize();
  resizePending = false;
  syncMute();
  resetRun(true);
  snapHome();
  syncSave(false);
  askBar();
  const bootMs = +(performance.now() - bootT0).toFixed(2);
  requestAnimationFrame((t) => { last = t; frame(t); });

  // 本地调试用：地址带 ?debug 时才暴露
  if (/[?&]debug\b/.test(window.location.search)) {
    const AB = {
      get state() {
        const t = tower.length ? tower[tower.length - 1] : null;
        return {
          mode, phase, paused, revived, mend, xs: tower.map((b) => b.x), score, floors, combo, maxCombo, perfects, best, zone: zoneIdx, timeLeft,
          tower: tower.length, groups: groups.length, effects: effects.length,
          current: current && { x: current.x, y: current.y, w: current.w, h: current.h, type: current.type, falling: current.falling, hasSprite: current.sprK === spriteK },
          top: t && { x: t.x, y: t.y, w: t.w, h: t.h, type: t.type, cyl: t.cyl, wobA: t.wobA, wob: t.wob, tilt: t.wobA > 0 && t.wob < WOB_DUR ? t.wobDir * wobAngle(t) : 0 },
          sway: { u: swU, a: swA, lean: swLean, period: SWAY_T0 + SWAY_DT * floors, topViewX: topViewX() },
          sprites: tower.reduce((n, b) => n + (b.spr ? 1 : 0), 0),
          camY, camX, zoom, viewX, skyAlt, W, H, s, DPR, over: Object.assign({}, over),
        };
      },
      drop, startGame, restart, pause, resume, goHome, revive, skipRevive, leanWith,
      sound,
      // 把摇摆中的积木停在“塔顶中心（画面上的，含整塔摇晃）+ offset”的位置
      align(offset) {
        if (!current || current.falling) return;
        current.x = topViewX() + (offset || 0);
        current.pinned = true;
      },
      // 对准 offset 放一块，一直跑到出现下一块（或游戏结束）；下落时跟着摇晃的塔顶走，保证落在 offset 上
      place(offset) {
        AB.align(offset);
        drop();
        for (let i = 0; i < 600 && mode === 'playing' && !(phase === 'swing' && current && !current.falling); i++) {
          if (current && current.falling) current.x = topX() + swayAt(topSurface() + current.h / 2) + (offset || 0);   // 和 land() 的换算一致
          update(1 / 60);
        }
        render();
        return mode === 'playing' ? 'next' : mode;
      },
      step(dt, n) { for (let i = 0; i < (n || 1); i++) update(dt); render(); },
      frame(now) { last = now - 1000 / 60; update(1 / 60); render(); },
      bench(n, flush) {
        const ts = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          const t0 = performance.now();
          update(1 / 60); render();
          if (flush) ctx.getImageData(0, 0, 1, 1);   // 等绘制真正完成再计时
          ts[i] = performance.now() - t0;
        }
        ts.sort();
        let sum = 0; for (let i = 0; i < n; i++) sum += ts[i];
        return { avg: +(sum / n).toFixed(4), p50: +ts[n >> 1].toFixed(3), p99: +ts[Math.floor(n * 0.99)].toFixed(3), max: +ts[n - 1].toFixed(3) };
      },
      spriteCost(count) {
        const t0 = performance.now();
        for (let i = 0; i < (count || 50); i++) buildBlockSprite(makeBlock(false, zoneIdx));
        return +((performance.now() - t0) / (count || 50)).toFixed(3);
      },
      // 单独生成一块积木的位图，检查画法用：type 形状，ci 颜色序号，k 每个世界单位多少像素
      blockSprite(type, ci, k, w, h, d) {
        const b = makeBlock(false, zoneIdx);
        b.type = type; b.col = COLORS[ci % COLORS.length];
        b.w = w || 100; b.h = h || 62; b.d = d || b.w * 0.88;
        geom(b);
        const old = spriteK;
        spriteK = k || 6;
        buildBlockSprite(b);
        spriteK = old;
        return b.spr;
      },
      textSpriteCount: () => textSprites.size,
      bootMs,
      resizeCost() { const t0 = performance.now(); resize(true); return +(performance.now() - t0).toFixed(2); },
    };
    window.__AB = AB;
  }
})();
