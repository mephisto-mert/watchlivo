// Chat panel (Rave Chat/Message/ChatBar + onboarding chat cards: invite, quick search, select privacy).
import { h, icons, fmtTime, toast, popup } from '../ui.js?v=20261216_v402';
import { state, set, isLeader, isHostOnly, setView, getMusicHistory, sendFriendRequest, updateFriendAction } from '../store.js?v=20261216_v402';
import { avatar } from '../profile.js?v=20261216_v402';
import { api, qs, humanApiError } from '../api.js?v=20261216_v402';
import { resolveMusicItem } from './selection-kinds.js?v=20261216_v402';
import { startUniversalVoiceRecorder, buildUniversalAudioNotePlayer, stopActiveVoiceNoteGlobal } from '../voice-note.js?v=20261216_v402';
import { ensureIosPlaybackAudioSession } from '../players/audio-gain.js?v=20261216_v402';
import { SCREEN_SHARE_PROFILES } from '../voice.js?v=20261216_v402';
import {
  hashStickerId,
  preloadStickersCache,
  listStickers,
  saveSticker,
  toggleFavoriteSticker,
  touchStickerUsed,
  deleteSticker,
  isStickerFavorited,
} from './stickers-store.js?v=20261216_v402';

const REACTIONS = ['❤️', '😂', '😮', '😢', '🔥', '👏', '🍿'];
const RECENT_EMOJIS_KEY = 'wl_recent_emojis';
const MAX_RECENT_EMOJIS = 28;
const EMOJI_GROUPS = [
  {
    id: 'recent',
    label: '🕒 Son',
    items: [],
  },
  {
    id: 'popular',
    label: '✨ Popüler',
    items: [
      ['❤️', 'kalp sevgi ask favori kirmizi'], ['😂', 'gulme kahkaha komik lol'], ['🔥', 'ates efsane hot muhtesem'],
      ['😍', 'asik kalp goz bayildim'], ['😭', 'aglama uzgun husran gozyasi'], ['🤯', 'sok beyin patlama oha'],
      ['👏', 'alkis bravo tebrik harika'], ['🍿', 'misir patlamis sinema film'], ['🥳', 'parti kutlama konfeti'],
      ['🤩', 'yildiz hayran super etkileyici'], ['😎', 'havali gozluk cool karizma'], ['🥹', 'duygusal goz yasi tatli'],
      ['🫶', 'kalp el sevgi ask'], ['🫡', 'selam asker tamam okey'], ['🫠', 'erime utanma sıcak komik'],
      ['🪩', 'disko parti dans muzık'], ['🙌', 'eller havaya kutlama cosku'], ['💯', 'yuz tam puan mukemmel'],
      ['✨', 'parilti yildiz sihir'], ['⚡', 'simsek hiz enerji guc'], ['👀', 'gozler bak izle merak'],
      ['🙏', 'dua tesekkur lutfen rica'], ['💀', 'olme gulmekten iskelet kurukafa'], ['🤡', 'palyaco komik saka rezil'],
      ['💅', 'oje tirnak cool umursamaz'], ['🚀', 'roket ucus hiz uzay'], ['🎬', 'klaket film sahne sinema'],
      ['☕', 'kahve mola cay sicak'],
    ],
  },
  {
    id: 'faces',
    label: '😂 Yüzler',
    items: [
      ['😀', 'gulme gulumseme neseli mutlu'], ['😃', 'gulme mutlu sevinc nese'], ['😄', 'kahkaha mutlu neseli gulus'],
      ['😁', 'siritma dis gulme nese'], ['😆', 'kahkaha gozler kapali komik'], ['😅', 'terli gulus utanma oh'],
      ['🤣', 'yerlere yat kahkaha kopma haha'], ['😂', 'gulme kahkaha komik lol'], ['🙂', 'hafif gulumseme tamam olur'],
      ['🙃', 'ters yuz ironi saka garip'], ['🫠', 'erime utanma sıcak komik mahcup'], ['😉', 'goz kirpma ima saka flort'],
      ['😊', 'tatli gulumseme utangac mutlu'], ['😇', 'melek masum iyi niyetli'], ['🥰', 'sevgi sicak asik kalpli tatli'],
      ['😍', 'asik kalp goz bayildim hayran'], ['🤩', 'yildiz hayran super etkileyici'], ['😘', 'opucuk kalp sevgi muck'],
      ['😋', 'lezzetli nefis lezzet dil'], ['😛', 'dil cikarma saka eglence'], ['😜', 'deli dil saka cilgin'],
      ['🤪', 'cilgin komik deli sacma'], ['🤨', 'tek kas suphe ciddi emin'], ['🧐', 'monokl inceleme dedektif supheli'],
      ['🤓', 'inek gozluklu zeki bilgi'], ['😎', 'havali gozluk cool karizma'], ['🥳', 'parti kutlama konfeti eglence'],
      ['😏', 'sinsice gulus imalı kurnaz'], ['😒', 'memnuniyetsiz sıkılmis bezgin'], ['🙄', 'goz devirme of bikkinlik'],
      ['😬', 'gerilme dis sikma tuhaf mahcup'], ['😮‍💨', 'oh cekme nefes rahatlama yorgun'], ['😔', 'uzgun dusunceli moralsiz kirgin'],
      ['😴', 'uyku sikici uykulu yorgun'], ['🤤', 'agiz sulanma hayranlik lezzet'], ['🤢', 'igrenc mide bulanti kotu'],
      ['🤮', 'kusma igrenc berbat'], ['🥵', 'sicak ter yanma bunalma'], ['🥶', 'soguk donma urperme buz'],
      ['🥴', 'sarhos sersem kafasi karisik'], ['😵‍💫', 'bas donmesi hipnoz sok sersem'], ['🤯', 'sok beyin patlama oha'],
      ['🥹', 'duygusal goz yasi tatli'], ['😮', 'sasirma oha sok agzi acik'], ['😱', 'korku ciglik sok dehset'],
      ['😢', 'uzgun goz yasi aglama huzun'], ['😭', 'aglama uzgun husran sel'], ['😤', 'ofke burun sinir kararli'],
      ['😡', 'kizgin ofke sinir kirmizi'], ['🤬', 'kufur cok sinirli sansur ofke'], ['🥺', 'yalvarma masum lutfen bakis'],
      ['🤫', 'sessiz sus gizli sir'], ['🤭', 'kikir gizli utanma el agizda'], ['🫣', 'gizlice bakma utanma korku'],
      ['🤔', 'dusunce soru acaba sorgulama'], ['🫡', 'selam asker tamam okey saygi'], ['🫥', 'gorunmez silik yok olma'],
      ['💀', 'olme gulmekten iskelet kurukafa'], ['🤡', 'palyaco komik rezil saka'], ['👻', 'hayalet korku boo sakaci'],
    ],
  },
  {
    id: 'hearts',
    label: '❤️ Kalp & Aşk',
    items: [
      ['❤️', 'kalp sevgi ask favori kirmizi'], ['🩷', 'pembe kalp tatli sevgi'], ['🧡', 'turuncu kalp sicak dostluk'],
      ['💛', 'sari kalp nese arkadaslik'], ['💚', 'yesil kalp doga destek'], ['💙', 'mavi kalp guven huzur'],
      ['🩵', 'acik mavi kalp buz ferah'], ['💜', 'mor kalp asil ozel hayran'], ['🖤', 'siyah kalp karanlik cool gotik'],
      ['🤍', 'beyaz kalp saf temiz'], ['🤎', 'kahverengi kalp sicak kahve'], ['💔', 'kirik kalp ayrilik uzuntu aci'],
      ['❤️‍🔥', 'atesli kalp tutku yanma ask'], ['❤️‍🩹', 'iyilesen kalp sargili teselli'], ['💕', 'cift kalp sevgi tatli'],
      ['💞', 'donen kalpler ask heyecan'], ['💓', 'atan kalp heyecan nabiz'], ['💗', 'buyuyen kalp sevgi artan'],
      ['💖', 'parlayan kalp isiltili sevgi'], ['💘', 'ok kalp ask vurulma'], ['💝', 'hediye kalp kurdele surpriz'],
      ['🫶', 'kalp el sevgi ask destek'], ['💋', 'opucuk dudak ruj ask'], ['💌', 'ask mektubu kalp mesaj'],
      ['🌹', 'gul cicek romantik sevgi'], ['💐', 'cicek buket tebrik romantik'], ['🦋', 'kelebek guzel his heyecan'],
      ['💍', 'yuzuk elmas evlilik teklif'],
    ],
  },
  {
    id: 'hands',
    label: '🙌 Eller & Tepki',
    items: [
      ['👍', 'begeni tamam guzel onay okey'], ['👎', 'begenmedim kotu hayir red'], ['👏', 'alkis bravo tebrik harika'],
      ['🙌', 'eller havaya kutlama cosku'], ['🙏', 'dua tesekkur lutfen rica minnet'], ['🤝', 'el sikisma anlasma dostluk'],
      ['💪', 'guc kas harika basari motivasyon'], ['✌️', 'zafer baris iki el poz'], ['🤞', 'sans dileme umut parmak'],
      ['🫰', 'parmak kalp kucuk sevgi para'], ['👌', 'mukemmel tamam okey harika'], ['🤌', 'italyan el harika lezzetli ne'],
      ['🤏', 'azicik minik kucuk'], ['🤙', 'ara beni sakin chill'], ['🤘', 'rock metal muzik cosku'],
      ['🤟', 'seni seviyorum isaret rock'], ['👋', 'el sallama merhaba selam hoscakal'], ['✋', 'dur beslik el selam'],
      ['👊', 'yumruk selam bro guc'], ['✊', 'yumruk direnis zafer guc'], ['🫵', 'sen isaret parmagi tam sen'],
      ['👆', 'yukari bak isaret'], ['👇', 'asagi bak link detay'], ['👀', 'gozler bak izle dedikodu merak'],
      ['💅', 'oje tirnak umursamaz hava cool'], ['🫂', 'sarilma kucaklasma destek teselli'], ['💃', 'dans kadin eglence parti'],
      ['🕺', 'dans erkek disko parti'],
    ],
  },
  {
    id: 'cinema',
    label: '🎬 Sinema & Müzik',
    items: [
      ['🍿', 'misir patlamis sinema film izleme'], ['🎬', 'klaket film sahne yonetmen sinema'], ['🎥', 'kamera cekim film video'],
      ['📽️', 'projektor sinema gosterim film'], ['🎞️', 'film seridi sinema klasik'], ['📺', 'televizyon ekran dizi yayin'],
      ['📻', 'radyo yayin nostalji muzik'], ['🎵', 'muzik nota sarki melodi'], ['🎶', 'notalar muzik sarki ritim'],
      ['🎧', 'kulaklik ses muzik dinleme'], ['🎤', 'mikrofon sarki karaoke sesli'], ['🎙️', 'studyo mikrofon podcast yayin'],
      ['🎸', 'gitar rock muzik konser'], ['🎹', 'piyano klavye muzik melodi'], ['🥁', 'davul bateri ritim gerilim'],
      ['🎷', 'saksafon caz muzik'], ['🎺', 'trompet bando zafer fanfar'], ['🎻', 'keman klasik muzik dram'],
      ['🪩', 'disko parti dans muzık top'], ['🎭', 'tiyatro maske drama komedi'], ['🎟️', 'bilet sinema konser giris'],
      ['🏆', 'kupa odul sampiyon birinci'], ['🥇', 'altin madalya birinci kazanan'], ['🎮', 'oyun kolu konsol gamer'],
      ['🕹️', 'joystick retro oyun atari'], ['🎲', 'zar sans oyun masa'], ['🔊', 'yuksek ses hoparlor audio'],
      ['🔇', 'sessiz mute ses kapali'],
    ],
  },
  {
    id: 'food',
    label: '🍕 Yiyecek & Sembol',
    items: [
      ['☕', 'kahve mola cay sicak espresso'], ['🍵', 'cay yesil cay sicak fincan'], ['🧋', 'boba bubble tea icecek tatli'],
      ['🥤', 'icecek kola pipetli soguk'], ['🧃', 'meyve suyu kutu icecek'], ['🍺', 'bira soguk icecek pub'],
      ['🍻', 'bira kutlama serefe tokusturma'], ['🥂', 'sampanya kutlama serefe kadeh'], ['🍷', 'sarap kirmizi kadeh aksam'],
      ['🍹', 'kokteyl yaz tatil icecek'], ['🍕', 'pizza yemek dilim italyan'], ['🍔', 'burger hamburger fast food'],
      ['🍟', 'patates kizartma atistirmalik'], ['🌮', 'taco meksika yemek'], ['🍜', 'ramen noodle corba sicak'],
      ['🍣', 'sushi japon yemek'], ['🍩', 'donut tatli corek'], ['🍪', 'kurabiye tatli atistirmalik'],
      ['🎂', 'pasta dogum gunu kutlama mum'], ['🍫', 'cikolata tatli keyif'], ['🍦', 'dondurma tatli yaz'],
      ['🍓', 'cilek meyve tatli kirmizi'], ['🍒', 'kiraz meyve ikili'], ['🍉', 'karpuz yaz meyve ferah'],
      ['🔥', 'ates efsane hot muhtesem'], ['💯', 'yuz tam puan mukemmel'], ['⚡', 'simsek hiz enerji guc'],
      ['✨', 'parilti yildiz sihir guzel'], ['💥', 'patlama boom sok etki'], ['🎉', 'kutlama parti konfeti'],
      ['🎊', 'konfeti kutlama surpriz'], ['👑', 'kral tac lider efsane'], ['💎', 'elmas degerli luks parlak'],
      ['🚀', 'roket ucus hiz uzay'], ['🌙', 'ay gece hilal uyku'], ['⭐', 'yildiz favori harika'],
      ['🌟', 'parlayan yildiz super'], ['🌈', 'gokkusagi renk umut'], ['🧿', 'nazar boncuk koruma sans'],
      ['⚠️', 'uyari dikkat tehlike'], ['✅', 'onay dogru tamam tik'], ['❌', 'iptal yanlis carpi hayir'],
      ['❓', 'soru isareti anlamadim neden'], ['💤', 'uyku zzz mola uyuklama'],
    ],
  },
];
const ALL_EMOJI_ITEMS = [];
const EMOJI_KW_MAP = new Map();
for (const grp of EMOJI_GROUPS) {
  for (const [em, kw] of grp.items) {
    if (!EMOJI_KW_MAP.has(em)) {
      const entry = [em, kw];
      EMOJI_KW_MAP.set(em, entry);
      ALL_EMOJI_ITEMS.push(entry);
    } else {
      const existing = EMOJI_KW_MAP.get(em);
      if (kw && !existing[1].includes(kw)) existing[1] = `${existing[1]} ${kw}`;
    }
  }
}
function normEmojiText(s) {
  return String(s || '')
    .replace(/İ/g, 'i').replace(/I/g, 'i').replace(/ı/g, 'i')
    .replace(/Ğ/gi, 'g').replace(/Ü/gi, 'u').replace(/Ş/gi, 's').replace(/Ö/gi, 'o').replace(/Ç/gi, 'c')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}
function loadRecentEmojis() {
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_RECENT_EMOJIS);
  } catch (_) {
    return [];
  }
}
function saveRecentEmoji(em) {
  if (!em || typeof em !== 'string') return;
  try {
    const prev = loadRecentEmojis();
    const next = [em, ...prev.filter((x) => x !== em)].slice(0, MAX_RECENT_EMOJIS);
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
  } catch (_) {}
}
const SOUNDBOARD = [
  ['clap', '👏 Alkış'],
  ['laugh', '😂 Kahkaha'],
  ['suspense', '🥁 Gerilim'],
  ['fanfare', '🎉 Zafer'],
];

let _sfxAudioCtx = null;
let _sfxUnlockWired = false;
let _sfxSilentPrimed = false;
let _lastResumeBurstAt = 0;
let _nextSfxScheduleTime = 0;

function getOrCreateSfxContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!_sfxAudioCtx || _sfxAudioCtx.state === 'closed') {
    _sfxAudioCtx = new Ctx();
    _sfxSilentPrimed = false;
    try {
      _sfxAudioCtx.onstatechange = () => {
        if (_sfxAudioCtx && _sfxAudioCtx.state !== 'running') {
          _sfxSilentPrimed = false;
        }
      };
    } catch (_) {}
  }
  return _sfxAudioCtx;
}

function primeSilentSfxBuffer(ac) {
  if (!ac || ac.state !== 'running' || _sfxSilentPrimed) return;
  _sfxSilentPrimed = true;
  try {
    const silentBuf = ac.createBuffer(1, 1, Math.max(8000, ac.sampleRate || 44100));
    const src = ac.createBufferSource();
    src.buffer = silentBuf;
    src.connect(ac.destination);
    src.onended = () => { try { src.disconnect(); } catch (_) {} };
    src.start(0);
  } catch (_) {}
}

export function unlockSfxAudio() {
  try {
    ensureIosPlaybackAudioSession?.();
    const ac = getOrCreateSfxContext();
    if (!ac) return null;
    if (ac.state === 'running') {
      primeSilentSfxBuffer(ac);
      return ac;
    }
    if (ac.state === 'suspended' || ac.state === 'interrupted') {
      Promise.resolve(ac.resume()).then(() => {
        if (ac.state === 'running') {
          primeSilentSfxBuffer(ac);
        } else if (ac.state === 'interrupted') {
          try { ac.close?.().catch?.(() => {}); } catch (_) {}
          if (_sfxAudioCtx === ac) _sfxAudioCtx = null;
        }
      }).catch(() => {});
    }
    return ac;
  } catch (_) {
    return null;
  }
}

function wireGlobalSfxUnlock() {
  if (_sfxUnlockWired || typeof window === 'undefined') return;
  _sfxUnlockWired = true;
  const onGesture = () => {
    if (!_sfxAudioCtx) return;
    if (_sfxAudioCtx.state === 'running' && _sfxSilentPrimed) return;
    unlockSfxAudio();
  };
  window.addEventListener('touchend', onGesture, { capture: true, passive: true });
  window.addEventListener('pointerup', onGesture, { capture: true, passive: true });
  window.addEventListener('click', onGesture, { capture: true, passive: true });
  window.addEventListener('keydown', onGesture, { capture: true, passive: true });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && _sfxAudioCtx && _sfxAudioCtx.state !== 'running') {
        _sfxSilentPrimed = false;
      }
    }, { passive: true });
  }
}
wireGlobalSfxUnlock();

function withRunningSfxContext(renderFn) {
  if (typeof window !== 'undefined' && window.__vortexVoiceDeafened) return;
  try {
    ensureIosPlaybackAudioSession?.();
    const ac = getOrCreateSfxContext();
    if (!ac) return;
    const queuedAt = Date.now();
    const invoke = (fromResume = false) => {
      if (!ac || ac.state !== 'running') return;
      const nowMs = Date.now();
      if (fromResume) {
        if (nowMs - queuedAt > 1500) return;
        if (nowMs - _lastResumeBurstAt < 45) return;
        _lastResumeBurstAt = nowMs;
      }
      const baseNow = ac.currentTime + 0.015;
      const startAt = (!fromResume && _nextSfxScheduleTime > baseNow && _nextSfxScheduleTime - baseNow < 0.6)
        ? _nextSfxScheduleTime
        : baseNow;
      _nextSfxScheduleTime = startAt + 0.095;
      try {
        renderFn(ac, startAt);
      } catch (_) {}
    };
    if (ac.state === 'running') {
      invoke(false);
      return;
    }
    if (typeof ac.resume === 'function') {
      let fired = false;
      const runOnce = () => {
        if (fired) return;
        fired = true;
        invoke(true);
      };
      Promise.resolve(ac.resume()).then(() => {
        if (ac.state === 'running') {
          primeSilentSfxBuffer(ac);
          runOnce();
        }
      }).catch(() => {});
    }
  } catch (_) {}
}

function scheduleTone(ac, { type = 'sine', freqStart, freqEnd = null, gainPeak = 0.24, startAt, dur = 0.18 }) {
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  const f0 = Math.max(40, Number(freqStart) || 440);
  osc.frequency.setValueAtTime(f0, startAt);
  if (freqEnd && Number.isFinite(freqEnd)) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startAt + Math.max(0.02, dur * 0.85));
  }
  const peak = Math.max(0.01, Math.min(0.45, Number(gainPeak) || 0.24));
  g.gain.setValueAtTime(0.0008, startAt);
  g.gain.linearRampToValueAtTime(peak, startAt + Math.min(0.015, dur * 0.2));
  g.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
  osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch (_) {} };
  osc.connect(g).connect(ac.destination);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.02);
}

function scheduleNoiseBurst(ac, { startAt, dur = 0.065, decay = 0.02, gainPeak = 0.3, filterFreq = 1350, filterQ = 1.1 }) {
  const sr = Math.max(8000, ac.sampleRate || 44100);
  const frameCount = Math.max(64, Math.round(sr * dur));
  const buf = ac.createBuffer(1, frameCount, sr);
  const data = buf.getChannelData(0);
  for (let j = 0; j < data.length; j += 1) {
    data[j] = (Math.random() * 2 - 1) * Math.exp(-j / (sr * decay));
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  const filt = ac.createBiquadFilter();
  filt.type = 'bandpass';
  filt.frequency.setValueAtTime(filterFreq, startAt);
  filt.Q.setValueAtTime(filterQ, startAt);
  const g = ac.createGain();
  g.gain.setValueAtTime(gainPeak, startAt);
  g.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
  src.onended = () => { try { src.disconnect(); filt.disconnect(); g.disconnect(); } catch (_) {} };
  src.connect(filt).connect(g).connect(ac.destination);
  src.start(startAt);
}

export function playRoomSfx(sfx) {
  withRunningSfxContext((ac, now) => {
    if (sfx === 'clap') {
      for (let i = 0; i < 6; i += 1) {
        const jitter = (i % 2) * 0.012;
        scheduleNoiseBurst(ac, {
          startAt: now + i * 0.078 + jitter,
          dur: 0.075,
          decay: 0.022,
          gainPeak: 0.34,
          filterFreq: 1150 + i * 90,
          filterQ: 0.9,
        });
      }
    } else if (sfx === 'laugh') {
      [540, 495, 450, 410, 370].forEach((freq, i) => {
        scheduleTone(ac, {
          type: 'triangle',
          freqStart: freq,
          freqEnd: freq * 0.76,
          gainPeak: 0.28,
          startAt: now + i * 0.105,
          dur: 0.095,
        });
      });
    } else if (sfx === 'suspense') {
      [110, 116.54, 164.81].forEach((freq, idx) => {
        scheduleTone(ac, {
          type: idx < 2 ? 'sawtooth' : 'triangle',
          freqStart: freq,
          freqEnd: freq * 0.94,
          gainPeak: idx < 2 ? 0.16 : 0.12,
          startAt: now,
          dur: 0.88,
        });
      });
    } else {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        scheduleTone(ac, {
          type: 'triangle',
          freqStart: freq,
          gainPeak: 0.26,
          startAt: now + i * 0.085,
          dur: 0.25,
        });
      });
    }
  });
}

export function playEmojiSfx(emoji) {
  if (typeof window !== 'undefined' && window.__vortexVoiceDeafened) return;
  if (emoji === '👏') { playRoomSfx('clap'); return; }
  if (emoji === '😂') { playRoomSfx('laugh'); return; }
  withRunningSfxContext((ac, now) => {
    if (emoji === '❤️' || emoji === '❤') {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        scheduleTone(ac, { type: 'sine', freqStart: freq, gainPeak: 0.25, startAt: now + i * 0.06, dur: 0.22 });
      });
    } else if (emoji === '😮') {
      scheduleTone(ac, { type: 'sine', freqStart: 300, freqEnd: 760, gainPeak: 0.28, startAt: now, dur: 0.28 });
    } else if (emoji === '😢') {
      [440, 392, 329.63, 293.66].forEach((freq, i) => {
        scheduleTone(ac, { type: 'triangle', freqStart: freq, gainPeak: 0.22, startAt: now + i * 0.11, dur: 0.22 });
      });
    } else if (emoji === '🔥') {
      scheduleNoiseBurst(ac, { startAt: now, dur: 0.16, decay: 0.05, gainPeak: 0.22, filterFreq: 2100, filterQ: 0.7 });
      [587.33, 880, 1174.66].forEach((freq, i) => {
        scheduleTone(ac, { type: 'sawtooth', freqStart: freq, gainPeak: 0.17, startAt: now + i * 0.05, dur: 0.17 });
      });
    } else if (emoji === '🍿') {
      [0, 0.085, 0.16].forEach((off, i) => {
        scheduleNoiseBurst(ac, { startAt: now + off, dur: 0.045, decay: 0.012, gainPeak: 0.3, filterFreq: 950 + i * 240, filterQ: 1.6 });
        scheduleTone(ac, { type: 'sine', freqStart: 420 + i * 160, freqEnd: 880 + i * 180, gainPeak: 0.22, startAt: now + off, dur: 0.075 });
      });
    } else if (emoji === '👍') {
      [587.33, 880].forEach((freq, i) => {
        scheduleTone(ac, { type: 'sine', freqStart: freq, gainPeak: 0.24, startAt: now + i * 0.055, dur: 0.12 });
      });
    } else if (emoji === '☕') {
      [587.33, 880, 1046.5].forEach((freq, i) => {
        scheduleTone(ac, { type: 'triangle', freqStart: freq, gainPeak: 0.26, startAt: now + i * 0.085, dur: 0.23 });
      });
    } else {
      [640, 960].forEach((freq, i) => {
        scheduleTone(ac, { type: 'sine', freqStart: freq, gainPeak: 0.24, startAt: now + i * 0.055, dur: 0.12 });
      });
    }
  });
}
const PRIVACY = [
  ['public', 'Herkese Açık', 'globe', 'Herkes odaya katılabilir'],
  ['friends', 'Arkadaşlar', 'friends', 'Arkadaşlar odaya katılabilir'],
  ['private', 'Gizli', 'lock', 'Yalnızca davet edilenler katılabilir'],
];

export const inviteUrl = ({ includePwd = false } = {}) => {
  const rid = state.mesh?.id || state.route.params.id || '';
  const qp = new URLSearchParams();
  let pwd = state.route?.params?.pwd || '';
  let rtok = state.mesh?.syncToken || state.route?.params?.r_tok || '';
  if (rid) {
    try {
      if (!pwd) pwd = sessionStorage.getItem('vortex_pwd_' + rid) || '';
      if (!rtok) rtok = sessionStorage.getItem('vortex_st_' + rid) || '';
    } catch (_) {}
  }
  const m = state.mesh?.media;
  if (m?.title) qp.set('t', m.title);
  if (m?.tmdbId) qp.set('tmdbId', String(m.tmdbId));
  if (m?.mediaType) qp.set('mt', m.mediaType);
  if (m?.season) qp.set('s', String(m.season));
  if (m?.episode) qp.set('e', String(m.episode));
  const rawImg = String(m?.backdrop || m?.poster || m?.thumbnail || '').trim();
  const tmdbPathM = rawImg.match(/image\.tmdb\.org\/t\/p\/[^/]+(\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))/i);
  if (tmdbPathM?.[1]) qp.set('bg', tmdbPathM[1]);
  else if (/^https:\/\/i\.ytimg\.com\/vi\//i.test(rawImg)) qp.set('bg', rawImg);
  const myName = String(state.self?.name || '').trim();
  if (myName && !/^misafir/i.test(myName)) qp.set('by', myName.slice(0, 32));
  if (includePwd && pwd) qp.set('pwd', pwd);
  const qs = qp.toString();
  return `${location.origin}/r/${encodeURIComponent(rid)}${qs ? '?' + qs : ''}`;
};

export async function copyInvite({ includePwd = false } = {}) {
  const url = inviteUrl({ includePwd });
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      toast('Paylaşım bağlantısı panoya kopyalandı');
      return;
    }
  } catch (e) { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const copied = document.execCommand('copy');
    ta.remove();
    if (copied) {
      toast('Paylaşım bağlantısı panoya kopyalandı');
      return;
    }
  } catch (e) { /* fallback below */ }
  prompt('Davet bağlantısı', url);
}

export function buildChat(ctx) {
  const { actions } = ctx;
  const list = h('div', { class: 'chat-list', id: 'chat-list', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  const typing = h('div', { class: 'typing', 'aria-live': 'polite' });
  const input = h('textarea', { rows: '1', placeholder: 'Mesaj yaz...', maxlength: '1000', enterkeyhint: 'send', autocomplete: 'off', 'aria-label': 'Mesaj', id: 'chat-input' });
  const syncInputHeight = () => {
    if (!input.value) {
      input.style.height = '';
      input.style.overflowY = 'hidden';
      return;
    }
    input.style.height = 'auto';
    const nextH = Math.min(92, Math.max(22, input.scrollHeight || 22));
    input.style.height = `${nextH}px`;
    input.style.overflowY = (input.scrollHeight || 0) > 92 ? 'auto' : 'hidden';
  };
  const emojiToggleBtn = h('button', {
    type: 'button',
    class: 'ctl-action',
    id: 'btn-chat-emoji',
    'aria-label': 'Emojiler ve Stickerlar',
    title: 'Emoji, GIF & Kayıtlı Stickerlar',
    onpointerdown: (e) => { if (document.activeElement === input) e.preventDefault(); },
    onclick: (e) => { e.stopPropagation(); toggleEmojiPopover(trayTab === 'stickers' ? 'stickers' : 'chat'); },
  }, '😊');
  const gifBtn = h('button', { type: 'button', class: 'ctl-action', id: 'btn-chat-gif', 'aria-label': 'GIF', title: 'GIF Ara ve Gönder', onpointerdown: (e) => { if (document.activeElement === input) e.preventDefault(); }, onclick: () => toggleGif() }, h('span', { html: icons.gif, style: { display: 'contents' } }));
  const sendBtn = h('button', {
    type: 'button',
    class: 'ctl-action',
    id: 'btn-chat-send',
    'aria-label': 'Gönder',
    onpointerdown: (e) => { e.preventDefault(); send(); },
    onclick: (e) => { if (e.detail === 0) send(); },
  }, h('span', { html: icons.send, style: { display: 'contents' } }));
  let toolsPopover = null;
  let toolsBtn = null;
  const closeToolsPopover = () => {
    toolsPopover?.classList.add('hidden');
    toolsBtn?.classList.remove('active');
  };
  const pollBtn = h('button', {
    type: 'button',
    class: 'sfx-pill poll-pill',
    id: 'btn-chat-poll',
    title: 'Odada Canlı Anket Başlat',
    onclick: () => { closeToolsPopover(); openPollModal(); },
  }, h('span', { html: icons.poll, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'Anket');
  const canClearChat = () => Boolean(
    state.mesh && (
      state.mesh.host_id === state.clientId ||
      (state.mesh.co_hosts || []).includes(state.clientId) ||
      (state.self?.uid && state.mesh.creatorId === state.self.uid) ||
      isHostOnly()
    )
  );
  const clearChatBtn = h('button', {
    type: 'button',
    class: 'sfx-pill',
    id: 'btn-chat-clear',
    title: 'Oda Sohbetini Temizle (Lider)',
    onclick: () => {
      closeToolsPopover();
      if (state.mesh?.curated) {
        toast('7/24 canlı yayın odalarında sohbet temizlenemez');
        return;
      }
      if (!canClearChat()) {
        toast('⚠️ Sohbeti yalnızca oda lideri temizleyebilir');
        return;
      }
      clear();
      actions.clearChat?.();
      toast('🧹 Oda sohbeti temizlendi');
    },
  }, h('span', { html: icons.trash, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'Temizle');
  const snapSceneBtn = h('button', {
    type: 'button',
    class: 'sfx-pill',
    id: 'btn-chat-snap',
    title: 'Oynatılan Sahneden Kare Yakala ve Sohbette Paylaş',
    onclick: () => {
      closeToolsPopover();
      const cap = input.value.trim();
      const res = window.vortexCaptureSceneToChat?.(cap);
      if (res && cap) {
        input.value = '';
        syncInputHeight();
      }
    },
  }, h('span', { html: icons.cameraSnap, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'Sahne');
  const stampTimeBtn = h('button', {
    type: 'button',
    class: 'sfx-pill',
    id: 'btn-chat-ts',
    title: 'Videodaki Anlık Dakika:Saniye Damgasını Mesaja Ekle',
    onclick: () => {
      closeToolsPopover();
      const sec = Number(window.vortexGetVideoPosition?.() || 0);
      const stamp = fmtTime(sec);
      input.value = `${input.value ? input.value.trimEnd() + ' ' : ''}${stamp} `;
      syncInputHeight();
      input.focus();
    },
  }, h('span', { html: icons.clock, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'An');
  const breakBarBtn = h('button', {
    type: 'button',
    class: 'react-break-btn',
    id: 'btn-chat-break',
    'aria-label': 'Mola Zamanı',
    title: 'Mola (duraklatma) isteği gönder veya odayı duraklat',
    onclick: () => {
      unlockSfxAudio();
      if (state.mesh?.curated) {
        toast('7/24 canlı TV yayını duraklatılamaz');
        return;
      }
      if (isLeader()) {
        actions.pause?.();
        toast('☕ Mola verildi — video duraklatıldı');
        return;
      }
      actions.requestBreak?.();
    },
  }, h('span', { class: 'break-lbl-full' }, '☕ Mola Zamanı'), h('span', { class: 'break-lbl-short' }, '☕ Mola'));
  const gifToolBtn = h('button', {
    type: 'button',
    class: 'sfx-pill',
    id: 'btn-chat-tool-gif',
    title: 'Sohbete GIF Ara ve Gönder',
    onpointerdown: (e) => {
      if (document.activeElement === input) e.preventDefault();
    },
    onclick: (e) => { e.stopPropagation(); toggleGif(); },
  }, h('span', { html: icons.gif, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'GIF');
  const compressGalleryImage = async (file) => {
    const fType = String(file?.type || '').toLowerCase();
    const fName = String(file?.name || '').toLowerCase();
    const isGif = fType === 'image/gif' || fName.endsWith('.gif');
    if (isGif && file.size <= 165 * 1024) {
      return await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(String(rd.result || ''));
        rd.onerror = () => reject(new Error('GIF_READ_FAILED'));
        rd.readAsDataURL(file);
      });
    }
    const keepAlpha = fType === 'image/webp' || fType === 'image/png' || fName.endsWith('.webp') || fName.endsWith('.png');
    const encodeSource = (src, srcW, srcH, maxW, quality) => {
      const scale = srcW > maxW ? (maxW / srcW) : 1;
      const w = Math.max(1, Math.round(srcW * scale));
      const hPx = Math.max(1, Math.round(srcH * scale));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = hPx;
      try {
        const c2d = cv.getContext('2d');
        if (!c2d) throw new Error('NO_CANVAS');
        if (keepAlpha) {
          c2d.clearRect(0, 0, w, hPx);
        } else {
          c2d.fillStyle = '#000000';
          c2d.fillRect(0, 0, w, hPx);
        }
        c2d.drawImage(src, 0, 0, w, hPx);
        if (keepAlpha) {
          const webpUrl = cv.toDataURL('image/webp', quality);
          if (webpUrl && webpUrl.startsWith('data:image/webp')) return webpUrl;
          return cv.toDataURL('image/png');
        }
        return cv.toDataURL('image/jpeg', quality);
      } finally {
        cv.width = 0;
        cv.height = 0;
      }
    };
    const encodeMultiStep = (srcEl, natW, natH) => {
      const steps = keepAlpha
        ? [[360, 0.82], [280, 0.72], [220, 0.62], [180, 0.52]]
        : [[720, 0.74], [560, 0.58], [440, 0.46], [340, 0.36]];
      let outUrl = '';
      for (const [maxW, q] of steps) {
        outUrl = encodeSource(srcEl, natW, natH, maxW, q);
        if (outUrl && outUrl.length <= 145000) break;
      }
      return outUrl;
    };
    // Low-RAM native C++ downscale first (prevents Android Chrome OOM tab kill on 12-48MP camera photos)
    if (typeof createImageBitmap === 'function') {
      let bmp = null;
      try {
        bmp = await createImageBitmap(file, { resizeWidth: 720, resizeQuality: 'medium' });
        return encodeMultiStep(bmp, bmp.width || 1, bmp.height || 1);
      } catch (_) {
        // Fallback below if browser rejects resizeWidth option
      } finally {
        try { bmp?.close?.(); } catch (_) {}
      }
    }
    return await new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const natW = img.naturalWidth || img.width || 1;
          const natH = img.naturalHeight || img.height || 1;
          resolve(encodeMultiStep(img, natW, natH));
        } catch (err) {
          reject(err);
        } finally {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        }
      };
      img.onerror = () => {
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
        reject(new Error('IMG_LOAD_FAILED'));
      };
      img.src = objUrl;
    });
  };
  const compressStickerImage = async (file) => {
    const fName = String(file?.name || '').toLowerCase();
    const fType = String(file?.type || '').toLowerCase();
    if ((fType === 'image/gif' || fName.endsWith('.gif')) && file.size <= 220 * 1024) {
      return await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(String(rd.result || ''));
        rd.onerror = () => reject(new Error('GIF_READ_FAILED'));
        rd.readAsDataURL(file);
      });
    }
    const encodeStickerCanvas = (src, srcW, srcH, maxDim, quality) => {
      const scale = Math.max(srcW, srcH) > maxDim ? (maxDim / Math.max(srcW, srcH)) : 1;
      const w = Math.max(1, Math.round(srcW * scale));
      const hPx = Math.max(1, Math.round(srcH * scale));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = hPx;
      try {
        const c2d = cv.getContext('2d');
        if (!c2d) throw new Error('NO_CANVAS');
        c2d.clearRect(0, 0, w, hPx);
        c2d.drawImage(src, 0, 0, w, hPx);
        const webpUrl = cv.toDataURL('image/webp', quality);
        if (webpUrl && webpUrl.startsWith('data:image/webp')) return webpUrl;
        return cv.toDataURL('image/png');
      } finally {
        cv.width = 0;
        cv.height = 0;
      }
    };
    const encodeSteps = (srcEl, natW, natH) => {
      let outUrl = '';
      for (const [dim, q] of [[360, 0.84], [280, 0.74], [220, 0.64], [180, 0.54], [140, 0.45]]) {
        outUrl = encodeStickerCanvas(srcEl, natW, natH, dim, q);
        if (outUrl && outUrl.length <= 145000) break;
      }
      return outUrl;
    };
    if (typeof createImageBitmap === 'function') {
      let bmp = null;
      try {
        bmp = await createImageBitmap(file, { resizeWidth: 512, resizeQuality: 'medium' });
        return encodeSteps(bmp, bmp.width || 1, bmp.height || 1);
      } catch (_) {
      } finally {
        try { bmp?.close?.(); } catch (_) {}
      }
    }
    return await new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          resolve(encodeSteps(img, img.naturalWidth || img.width || 1, img.naturalHeight || img.height || 1));
        } catch (err) {
          reject(err);
        } finally {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        }
      };
      img.onerror = () => {
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
        reject(new Error('STICKER_LOAD_FAILED'));
      };
      img.src = objUrl;
    });
  };
  const sendImageOrStickerFile = async (file) => {
    if (!file) return false;
    const looksImage = (file.type && file.type.startsWith('image/'))
      || /\.(?:jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(String(file.name || ''));
    if (!looksImage) return false;
    if (file.size > 25 * 1024 * 1024) {
      toast('⚠️ Görsel 25 MB sınırını aşıyor');
      return false;
    }
    try {
      const dataUrl = await compressGalleryImage(file);
      if (!dataUrl || dataUrl.length > 225000) {
        toast('⚠️ Görsel çok büyük — lütfen daha küçük bir dosya seçin');
        return false;
      }
      actions.sendChat('', { snapshot: dataUrl });
      if (/^data:image\/(?:webp|png|gif);base64,/i.test(dataUrl)) {
        touchStickerUsed(dataUrl).then(() => {
          if (trayTab === 'stickers' && !emojiPopover.classList.contains('hidden')) renderStickerGrid();
        }).catch(() => {});
      }
      return true;
    } catch (_) {
      toast('⚠️ Görsel işlenemedi — farklı bir dosya deneyin');
      return false;
    }
  };
  let _pickerWasPlaying = false;
  let _pickerCancelTimer = null;
  let _onPickerFocusReturn = null;
  let _activeLightboxClose = null;
  const finishGalleryPicker = () => {
    clearTimeout(_pickerCancelTimer);
    _pickerCancelTimer = null;
    if (typeof window !== 'undefined') window.__wlGalleryPickerActive = false;
    const ad = ctx.host?.adapter;
    if (ad?.hls && ad._hlsStoppedForBg) {
      ad._hlsStoppedForBg = false;
      try { ad.hls.startLoad(-1); } catch (_) {}
    }
    if (_pickerWasPlaying && ad?.wantPlaying && ad?.video?.paused && !ad.video.ended) {
      try { ad.tryPlay?.(); } catch (_) {}
    }
    _pickerWasPlaying = false;
  };
  // On Android 13/14 (especially Samsung OneUI), passing image MIME types in accept invokes the
  // buggy system Photo Picker ("Medya durduruldu" crash). Omitting accept opens the stable system Files/Gallery chooser.
  const isAndroidBrowser = /Android/i.test(navigator.userAgent || '');
  const photoInputProps = {
    type: 'file',
    id: 'chat-photo-file-input',
    style: { position: 'fixed', top: '-9999px', left: '-9999px', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' },
    onchange: async () => {
      clearTimeout(_pickerCancelTimer);
      _pickerCancelTimer = null;
      const file = photoFileInput.files?.[0];
      photoFileInput.value = '';
      try {
        if (!file) return;
        const looksImage = (file.type && file.type.startsWith('image/'))
          || /\.(?:jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(String(file.name || ''));
        if (!looksImage) {
          toast('⚠️ Lütfen bir fotoğraf dosyası seçin');
          return;
        }
        if (file.size > 25 * 1024 * 1024) {
          toast('⚠️ Fotoğraf 25 MB sınırını aşıyor — lütfen daha küçük bir görsel seçin');
          return;
        }
        const dataUrl = await compressGalleryImage(file);
        if (!dataUrl || dataUrl.length > 225000) {
          toast('⚠️ Fotoğraf çok büyük — lütfen daha küçük bir görsel seçin');
          return;
        }
        actions.sendChat('', { snapshot: dataUrl });
      } catch (_) {
        toast('⚠️ Fotoğraf işlenemedi — farklı bir görsel deneyin');
      } finally {
        finishGalleryPicker();
      }
    },
  };
  if (!isAndroidBrowser) photoInputProps.accept = 'image/*';
  const photoFileInput = h('input', photoInputProps);
  try {
    document.getElementById('chat-photo-file-input')?.remove();
    document.body.appendChild(photoFileInput);
  } catch (_) {}
  const photoToolBtn = h('button', {
    type: 'button',
    class: 'sfx-pill',
    id: 'btn-chat-tool-photo',
    title: 'Galeriden Fotoğraf Gönder',
    onclick: (e) => {
      e.stopPropagation();
      closeToolsPopover();
      photoFileInput.value = '';
      const isTouchOrAndroid = Boolean(/Android|Mobi|SamsungBrowser/i.test(navigator.userAgent || '') || navigator.maxTouchPoints > 0);
      if (isTouchOrAndroid) {
        if (typeof window !== 'undefined') window.__wlGalleryPickerActive = true;
        const ad = ctx.host?.adapter;
        _pickerWasPlaying = Boolean(ad?.wantPlaying && ad?.video && !ad.video.paused);
        try { ad?.video?.pause?.(); } catch (_) {}
        if (ad?.hls) {
          try {
            ad.hls.stopLoad?.();
            ad._hlsStoppedForBg = true;
          } catch (_) {}
        }
        if (_onPickerFocusReturn) {
          window.removeEventListener('focus', _onPickerFocusReturn);
        }
        _onPickerFocusReturn = () => {
          _onPickerFocusReturn = null;
          clearTimeout(_pickerCancelTimer);
          _pickerCancelTimer = setTimeout(() => {
            if (!photoFileInput.files?.length) finishGalleryPicker();
          }, 900);
        };
        window.addEventListener('focus', _onPickerFocusReturn, { once: true });
      }
      photoFileInput.click();
    },
  }, h('span', { html: icons.camera, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'Fotoğraf');
  let _stickerImporting = false;
  const handleStickerFilesSelected = async (inputEl) => {
    if (_stickerImporting || !inputEl) return;
    const files = Array.from(inputEl.files || []);
    if (!files.length) return;
    _stickerImporting = true;
    try {
      await importStickerFiles(files);
    } finally {
      _stickerImporting = false;
      try { inputEl.value = ''; } catch (_) {}
    }
  };
  const createStickerUploadButton = (id, labelText) => {
    const inputProps = {
      type: 'file',
      id: `${id}-file`,
      class: 'wl-sticker-file-overlay',
      tabindex: '-1',
      multiple: true,
      'aria-label': labelText,
      onclick: (e) => {
        e.stopPropagation();
        try { e.currentTarget.value = ''; } catch (_) {}
      },
      onchange: (e) => handleStickerFilesSelected(e.currentTarget),
    };
    if (!isAndroidBrowser) inputProps.accept = 'image/webp,image/png,image/gif,image/*';
    const fileInput = h('input', inputProps);
    return h('div', {
      class: 'wl-sticker-add-btn',
      id,
      role: 'button',
      tabindex: '0',
      title: 'Bilgisayar veya Telefondan Sticker Kaydet',
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          try { fileInput.value = ''; } catch (_) {}
          fileInput.click();
        }
      },
    }, h('span', { class: 'wl-sticker-add-label' }, labelText), fileInput);
  };
  const stickerToolBtn = h('button', {
    type: 'button',
    class: 'sfx-pill',
    id: 'btn-chat-tool-sticker',
    title: 'Kayıtlı Stickerlarım & Sticker Ekle',
    onclick: (e) => {
      e.stopPropagation();
      closeToolsPopover();
      toggleEmojiPopover('stickers');
    },
  }, '🧩 Stickerlarım');
  const emojiMoreStripBtn = h('button', {
    type: 'button',
    class: 'react-emoji-btn react-more-emoji-btn',
    id: 'btn-bar-more-emoji',
    'aria-label': 'Tüm Emojiler',
    title: '160+ Emoji Seçicisini Aç',
    onclick: (e) => { e.stopPropagation(); toggleEmojiPopover('stage'); },
  }, '+160');
  const reactions = h('div', { class: 'reaction-bar' },
    h('div', { class: 'reaction-emoji-grid' },
      ...REACTIONS.map((e) => h('button', {
        type: 'button',
        class: 'react-emoji-btn',
        onpointerdown: () => unlockSfxAudio(),
        onclick: (ev) => {
          unlockSfxAudio();
          saveRecentEmoji(e);
          spawnReactionBurst(ev.currentTarget, e);
          spawnEmojiFountain(ev.currentTarget, e);
          actions.reaction(e);
          if (emojiCat === 'recent' && !emojiQuery && !emojiPopover.classList.contains('hidden')) {
            renderEmojiGrid();
          }
        },
        'aria-label': `Tepki ${e}`,
        title: `Sahneye ${e} gönder`,
      }, e))),
    emojiMoreStripBtn,
    breakBarBtn);

  toolsPopover = h('div', { class: 'chat-tools-popover acrylic hidden', id: 'chat-tools-popover' },
    h('div', { class: 'chat-tools-sec-title' }, '⚡ Oda Araçları & Hızlı Paylaşım'),
    h('div', { class: 'reaction-tools-row' }, photoToolBtn, stickerToolBtn, snapSceneBtn, stampTimeBtn, gifToolBtn, pollBtn, clearChatBtn),
    h('div', { class: 'chat-tools-sec-title' }, '🔊 Ses Efektleri (Soundboard)'),
    h('div', { class: 'reaction-tools-row' },
      ...SOUNDBOARD.map(([k, lbl]) => h('button', {
        type: 'button',
        class: 'sfx-pill',
        onpointerdown: () => unlockSfxAudio(),
        onclick: () => { unlockSfxAudio(); actions.soundfx?.(k); closeToolsPopover(); },
        title: `Sesli Efekt: ${lbl}`,
      }, lbl))));

  toolsBtn = h('button', {
    type: 'button',
    class: 'ctl-action chat-tools-toggle',
    id: 'btn-chat-tools',
    'aria-label': 'Oda Araçları ve Ses Efektleri',
    title: 'Oda Araçları: Anket, Sahne Paylaş, Saniye Ekle & Ses Efektleri (+)',
    onpointerdown: (e) => {
      if (document.activeElement === input) e.preventDefault();
    },
    onclick: (e) => {
      e.stopPropagation();
      gifPanel.classList.add('hidden');
      const isHidden = toolsPopover.classList.toggle('hidden');
      toolsBtn.classList.toggle('active', !isHidden);
    },
  }, h('span', { html: icons.plus, style: { display: 'contents' } }));

  const discordCallPeers = h('div', { class: 'discord-call-peers', id: 'discord-call-peers' });
  const dCallStatusBadge = h('span', { class: 'discord-call-badge', id: 'discord-call-badge' }, 'Canlı');
  const dJoinBtn = h('button', {
    type: 'button',
    class: 'discord-join-btn',
    id: 'btn-discord-call',
    'aria-label': 'Sesliye Katıl',
    onclick: () => toggleCallJoin(),
  }, h('span', { class: 'd-btn-ico', html: icons.phoneCall, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '4px' } }), h('span', { class: 'd-join-full' }, 'Sesliye Katıl'), h('span', { class: 'd-join-short' }, 'Katıl'));
  const dHeadMicBtn = h('button', {
    type: 'button',
    class: 'discord-stage-btn head-mic-btn',
    id: 'btn-discord-head-mic',
    'aria-label': 'Mikrofon',
    title: 'Oda İçi Mikrofonu Aç / Kapat',
    onclick: () => toggleMic(),
  }, h('span', { class: 'd-btn-ico', html: icons.micOff, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, 'Mikrofon'));
  const dHeadCamBtn = h('button', {
    type: 'button',
    class: 'discord-stage-btn head-cam-btn',
    id: 'btn-discord-head-cam',
    'aria-label': 'Kamera',
    title: 'Kamerayı Aç / Kapat (Yuvarlak Görüntülü Sohbet Baloncuğu)',
    onclick: () => toggleCam(),
  }, h('span', { class: 'd-btn-ico', html: icons.camera, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, 'Kamera'));
  const dShareQuickBtn = h('button', {
    type: 'button',
    class: 'discord-stage-btn share-toggle-btn',
    id: 'btn-discord-share-toggle',
    'aria-label': 'Paylaş',
    title: 'Hızlı Davet Linki, WhatsApp, QR & Oda Gizliliği',
    onclick: () => {
      onboarding = true;
      quickAccessZone.replaceChildren(quickRoomBar());
      const hiddenNow = quickAccessZone.classList.toggle('hidden');
      dShareQuickBtn.classList.toggle('on', !hiddenNow);
    },
  }, h('span', { class: 'd-btn-ico', html: icons.share, style: { display: 'inline-flex', width: '12px', height: '12px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, 'Paylaş'));
  const dSwapBtn = h('button', {
    type: 'button',
    class: 'discord-stage-btn',
    id: 'btn-discord-swap',
    'aria-label': 'Yer Değiştir',
    title: 'Kamera Ekranlarının Yerini Değiştir',
    onclick: () => { ctx.voice?.swapCameraPositions?.(); syncVoiceUi(); },
  }, h('span', { class: 'd-btn-ico', html: icons.swap, style: { display: 'inline-flex', width: '12px', height: '12px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, 'Yer Değiştir'));
  const dStripBtn = h('button', {
    type: 'button',
    class: 'discord-stage-btn',
    id: 'btn-discord-strip',
    'aria-label': 'Şerit',
    title: 'Kameraları Kanal Şeridine veya Video Köşelerine Al',
    onclick: () => { ctx.voice?.toggleStripMode?.(); syncVoiceUi(); },
  }, h('span', { class: 'd-btn-ico', html: icons.theater, style: { display: 'inline-flex', width: '12px', height: '12px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, 'Şerit'));
  const dStageBtn = h('button', {
    type: 'button',
    class: 'discord-stage-btn',
    id: 'btn-discord-stage',
    'aria-label': 'Sahne',
    title: 'Kamera ve Ekran Paylaşımlarını Sahne / Izgara Görünümünde Aç',
    onclick: () => { ctx.voice?.toggleStageGrid?.(); syncVoiceUi(); },
  }, h('span', { class: 'd-btn-ico', html: icons.layoutGrid, style: { display: 'inline-flex', width: '12px', height: '12px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, 'Sahne'));
  const dMicPill = h('button', { type: 'button', class: 'discord-ctl-pill', id: 'btn-discord-mic', onclick: () => toggleMic() }, 'Mikrofon');
  const dDeafPill = h('button', { type: 'button', class: 'discord-ctl-pill', id: 'btn-discord-deafen', onclick: () => toggleDeafen() }, 'Ses Açık');
  const dCamPill = h('button', { type: 'button', class: 'discord-ctl-pill', id: 'btn-discord-cam', onclick: () => toggleCam() }, 'Kamera');
  const dScreenPill = h('button', { type: 'button', class: 'discord-ctl-pill', id: 'btn-discord-screen', onclick: () => toggleScreen() }, 'Ekran Yansıt');
  const dStageMicPill = h('button', {
    type: 'button',
    class: 'discord-ctl-pill stage-mic-pill',
    id: 'btn-discord-stage-mic',
    onclick: () => {
      if (isLeader()) actions.toggleStageMode?.();
      else actions.raiseHand?.();
    },
  }, 'Sahne');

  const discordCallBar = h('div', { class: 'discord-call-bar', id: 'discord-call-bar' },
    h('div', { class: 'discord-call-head' },
      h('div', { class: 'discord-call-title' },
        h('span', { class: 'discord-live-dot' }),
        h('span', { html: icons.audioWave, style: { display: 'inline-flex', width: '14px', height: '14px', color: 'var(--sc-ink-2)' } }),
        h('span', { class: 'd-title-txt' }, 'Ses Kanalı'),
        dCallStatusBadge),
      h('div', { class: 'discord-call-head-actions' }, dSwapBtn, dStripBtn, dStageBtn, dShareQuickBtn, dHeadMicBtn, dHeadCamBtn, dJoinBtn)),
    discordCallPeers,
    h('div', { class: 'discord-call-controls', id: 'discord-call-controls' },
      dMicPill, dDeafPill, dCamPill, dScreenPill, dStageMicPill));

  let musicTab = 'similar';
  let lastSimKey = '';
  let cachedSimTracks = [];
  const musicStrip = h('div', { class: 'music-similar-strip', id: 'music-similar-strip' });
  const btnTabSimilar = h('button', {
    type: 'button',
    class: 'music-tab-pill active',
    id: 'btn-music-tab-similar',
    onclick: () => { musicTab = 'similar'; syncMusicSimilarUi(true); },
  }, '✨ Benzerler');
  const btnTabRecent = h('button', {
    type: 'button',
    class: 'music-tab-pill',
    id: 'btn-music-tab-recent',
    onclick: () => { musicTab = 'recent'; syncMusicSimilarUi(true); },
  }, '🕘 Son Çalınan');
  const btnVinylToggle = h('button', {
    type: 'button',
    class: 'music-tab-pill',
    id: 'btn-music-vinyl',
    title: 'Klip / Plak Görünümü Değiştir',
    onclick: () => {
      const ad = ctx.host?.adapter;
      if (ad?.toggleVinylMode) {
        const on = ad.toggleVinylMode();
        btnVinylToggle.textContent = on ? '🎬 Klip' : '💿 Plak';
        btnVinylToggle.classList.toggle('active', on);
      } else if (ad?._setMusicVisualMode) {
        const nextVinyl = !btnVinylToggle.classList.contains('active');
        ad._setMusicVisualMode(nextVinyl ? 'vinyl' : 'clip');
        btnVinylToggle.textContent = nextVinyl ? '🎬 Klip' : '💿 Plak';
        btnVinylToggle.classList.toggle('active', nextVinyl);
      } else {
        setView('left', 'Search');
        ctx.layout?.update?.();
      }
    },
  }, '💿 Plak');
  const btnNextSim = h('button', {
    type: 'button',
    class: 'music-tab-pill next-sim',
    id: 'btn-music-next',
    title: 'Benzer Sıradaki Şarkıyı Aç',
    onclick: async () => {
      const pool = cachedSimTracks.length ? cachedSimTracks : getMusicHistory();
      if (!pool.length) return;
      const pickItem = pool[Math.floor(Math.random() * Math.min(5, pool.length))];
      toast(`🎵 Benzer Şarkı Açılıyor: ${pickItem.artist} — ${pickItem.songTitle || pickItem.title}`);
      const resolved = await resolveMusicItem(pickItem);
      if (resolved) actions.pickMedia(resolved);
    },
  }, '⏭️ Benzer Aç');

  const musicSimilarBar = h('div', { class: 'music-similar-bar hidden', id: 'music-similar-bar' },
    h('div', { class: 'music-similar-head' },
      h('span', { class: 'music-similar-title', id: 'music-similar-title' }, '🎵 Diğer Müzikler'),
      h('div', { class: 'music-similar-tabs' }, btnTabSimilar, btnTabRecent, btnVinylToggle, btnNextSim)),
    musicStrip);

  const gifPanel = h('div', { class: 'gif-panel acrylic hidden' });
  let trayTab = 'emoji';
  let stickerSubTab = 'fav';
  let emojiCat = 'popular';
  let emojiMode = 'chat';
  let emojiQuery = '';
  const emojiSearchInp = h('input', {
    type: 'search',
    class: 'wl-emoji-search',
    placeholder: '160+ emoji ara (kalp, selam, disko, mısır...)',
    oninput: () => {
      emojiQuery = emojiSearchInp.value.trim();
      renderEmojiGrid();
    },
  });
  const emojiModeStageBtn = h('button', {
    type: 'button',
    class: 'wl-emoji-mode-btn',
    onclick: () => { emojiMode = 'stage'; syncEmojiHeader(); },
  }, '⚡ Sahneye At');
  const emojiModeChatBtn = h('button', {
    type: 'button',
    class: 'wl-emoji-mode-btn active',
    onclick: () => { emojiMode = 'chat'; syncEmojiHeader(); },
  }, '💬 Mesaja Ekle');
  const emojiCatsRow = h('div', { class: 'wl-emoji-cats' });
  const emojiGridBox = h('div', { class: 'wl-emoji-grid' });
  const emojiPane = h('div', { class: 'wl-emoji-pane' },
    h('div', { class: 'wl-emoji-head' },
      emojiSearchInp,
      h('div', { class: 'wl-emoji-mode' }, emojiModeChatBtn, emojiModeStageBtn)),
    emojiCatsRow,
    emojiGridBox);

  const stkTabRecentBtn = h('button', {
    type: 'button',
    class: 'wl-sticker-cat-btn',
    id: 'btn-stk-tab-recent',
    title: 'Son Kullanılan Stickerlar',
    'aria-label': 'Son Kullanılanlar',
    onclick: () => { stickerSubTab = 'recent'; renderStickerGrid(); },
  }, '🕒');
  const stkTabFavBtn = h('button', {
    type: 'button',
    class: 'wl-sticker-cat-btn active',
    id: 'btn-stk-tab-fav',
    title: 'Favori Stickerlarım',
    'aria-label': 'Favori Stickerlar',
    onclick: () => { stickerSubTab = 'fav'; renderStickerGrid(); },
  }, '⭐ Favoriler');
  const stkTabAllBtn = h('button', {
    type: 'button',
    class: 'wl-sticker-cat-btn',
    id: 'btn-stk-tab-all',
    title: 'Tüm Kayıtlı Stickerlar',
    'aria-label': 'Tüm Stickerlar',
    onclick: () => { stickerSubTab = 'all'; renderStickerGrid(); },
  }, '📦 Tümü (0)');
  const stkAddBtn = createStickerUploadButton('btn-sticker-add', '+ Sticker Ekle');
  const stickerGridBox = h('div', { class: 'wl-sticker-grid', id: 'wl-sticker-grid' });
  const stickerPane = h('div', { class: 'wl-sticker-pane hidden', id: 'chat-sticker-pane' },
    h('div', { class: 'wl-sticker-head' },
      h('div', { class: 'wl-sticker-cats' }, stkTabRecentBtn, stkTabFavBtn, stkTabAllBtn),
      stkAddBtn),
    stickerGridBox);

  const wpTabEmojiBtn = h('button', {
    type: 'button',
    class: 'wl-wp-tab-btn active',
    id: 'btn-wp-tab-emoji',
    onclick: () => switchWpTrayTab('emoji'),
  }, '😀 Emoji');
  const wpTabGifBtn = h('button', {
    type: 'button',
    class: 'wl-wp-tab-btn',
    id: 'btn-wp-tab-gif',
    onclick: () => {
      emojiPopover.classList.add('hidden');
      emojiToggleBtn.classList.remove('active');
      toggleGif();
    },
  }, 'GIF');
  const wpTabStickersBtn = h('button', {
    type: 'button',
    class: 'wl-wp-tab-btn',
    id: 'btn-wp-tab-stickers',
    onclick: () => switchWpTrayTab('stickers'),
  }, '🧩 Çıkartmalar');

  const emojiPopover = h('div', { class: 'wl-emoji-popover hidden', id: 'chat-emoji-popover' },
    emojiPane,
    stickerPane,
    h('div', { class: 'wl-wp-tray-tabs' }, wpTabEmojiBtn, wpTabGifBtn, wpTabStickersBtn));

  function syncChatStickerFavButtons(snapSrc) {
    const targetId = hashStickerId(snapSrc);
    const saved = isStickerFavorited(snapSrc);
    list.querySelectorAll('.chat-sticker-fav-btn').forEach((btn) => {
      if (btn.dataset.stkId === targetId) {
        btn.classList.toggle('is-saved', saved);
        btn.textContent = saved ? '★' : '☆';
        btn.title = saved ? 'Favorilerden çıkar' : 'Stickerı favorilere kaydet';
      }
    });
  }

  async function importStickerFiles(fileList) {
    const files = Array.from(fileList || []).slice(0, 12);
    let savedCount = 0;
    for (const f of files) {
      const fType = String(f.type || '').trim();
      if (fType && /^(?:video|audio|text|application\/pdf|application\/zip)/i.test(fType)) continue;
      if (f.size > 25 * 1024 * 1024) continue;
      try {
        const dataUrl = await compressStickerImage(f);
        if (!dataUrl || dataUrl.length > 225000) continue;
        await saveSticker(dataUrl, { favorite: true, pack: 'custom', touchUsed: false });
        syncChatStickerFavButtons(dataUrl);
        savedCount += 1;
      } catch (_) {}
    }
    if (savedCount > 0) {
      toast(`⭐ ${savedCount} sticker favorilere kaydedildi`);
      stickerSubTab = 'fav';
      if (trayTab !== 'stickers') switchWpTrayTab('stickers');
      else await renderStickerGrid();
    } else if (files.length) {
      toast('⚠️ Görsel sticker olarak işlenemedi — PNG/WebP/JPG/GIF deneyin');
    }
  }

  async function renderStickerGrid() {
    const all = await listStickers();
    if (destroyed) return;
    stkTabRecentBtn.classList.toggle('active', stickerSubTab === 'recent');
    stkTabFavBtn.classList.toggle('active', stickerSubTab === 'fav');
    stkTabAllBtn.classList.toggle('active', stickerSubTab === 'all');
    stkTabAllBtn.textContent = `📦 Tümü (${all.length})`;
    let items;
    if (stickerSubTab === 'recent') {
      items = all.filter((x) => x.lastUsedAt > 0).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    } else if (stickerSubTab === 'fav') {
      items = all.filter((x) => x.favorite).sort((a, b) => b.createdAt - a.createdAt);
    } else {
      items = [...all].sort((a, b) => Math.max(b.lastUsedAt || 0, b.createdAt || 0) - Math.max(a.lastUsedAt || 0, a.createdAt || 0));
    }
    if (!items.length) {
      const emptyTitle = stickerSubTab === 'recent'
        ? 'Henüz son kullanılan sticker yok'
        : (stickerSubTab === 'fav' ? 'Favori stickerların burada görünür' : 'Kayıtlı sticker arşivin boş');
      stickerGridBox.replaceChildren(
        h('div', { class: 'wl-sticker-empty' },
          h('div', { class: 'wl-sticker-empty-title' }, emptyTitle),
          h('div', { class: 'wl-sticker-empty-hint' }, 'Dosyadan ekle, Ctrl+V ile yapıştır veya sohbetteki bir stickera ☆ dokun.'),
          createStickerUploadButton('btn-sticker-add-empty', '+ İlk Sticker\'ını Ekle')));
      return;
    }
    stickerGridBox.replaceChildren(...items.map((st) => h('div', { class: 'wl-sticker-tile' },
      h('button', {
        type: 'button',
        class: 'wl-sticker-send-btn',
        title: 'Stickera tıkla ve gönder',
        onclick: (e) => {
          e.stopPropagation();
          actions.sendChat('', { snapshot: st.dataUrl });
          touchStickerUsed(st.dataUrl).then(() => {
            if (stickerSubTab === 'recent' && !emojiPopover.classList.contains('hidden')) renderStickerGrid();
          }).catch(() => {});
          if (window.innerWidth <= 768) {
            emojiPopover.classList.add('hidden');
            emojiToggleBtn.classList.remove('active');
          }
        },
      }, h('img', { src: st.dataUrl, alt: 'Sticker', loading: 'lazy' })),
      h('div', { class: 'wl-sticker-tile-actions' },
        h('button', {
          type: 'button',
          class: `wl-stk-act-btn is-fav${st.favorite ? ' active' : ''}`,
          'aria-label': st.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle',
          title: st.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle',
          onclick: async (e) => {
            e.stopPropagation();
            const res = await toggleFavoriteSticker(st.id);
            syncChatStickerFavButtons(st.dataUrl);
            toast(res.favorite ? '⭐ Sticker favorilere eklendi' : '☆ Favorilerden çıkarıldı');
            await renderStickerGrid();
          },
        }, st.favorite ? '★' : '☆'),
        h('button', {
          type: 'button',
          class: 'wl-stk-act-btn is-del',
          'aria-label': 'Stickerı sil',
          title: 'Stickerı sil',
          onclick: async (e) => {
            e.stopPropagation();
            await deleteSticker(st.id);
            syncChatStickerFavButtons(st.dataUrl);
            toast('🗑️ Sticker silindi');
            await renderStickerGrid();
          },
        }, '✕')))));
  }

  function switchWpTrayTab(nextTab) {
    trayTab = nextTab === 'stickers' ? 'stickers' : 'emoji';
    emojiPane.classList.toggle('hidden', trayTab !== 'emoji');
    stickerPane.classList.toggle('hidden', trayTab !== 'stickers');
    wpTabEmojiBtn.classList.toggle('active', trayTab === 'emoji');
    wpTabStickersBtn.classList.toggle('active', trayTab === 'stickers');
    emojiPopover.scrollTop = 0;
    if (trayTab === 'stickers') {
      renderStickerGrid().catch(() => {});
    } else {
      renderEmojiCats();
      renderEmojiGrid();
    }
  }

  emojiPopover.addEventListener('dragover', (e) => {
    if (trayTab === 'stickers' && e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
    }
  });
  emojiPopover.addEventListener('drop', (e) => {
    if (trayTab === 'stickers' && e.dataTransfer?.files?.length) {
      e.preventDefault();
      e.stopPropagation();
      importStickerFiles(e.dataTransfer.files);
    }
  });
  preloadStickersCache().then(() => {
    list.querySelectorAll('.chat-sticker-fav-btn').forEach((btn) => {
      const saved = btn.dataset.snapSrc ? isStickerFavorited(btn.dataset.snapSrc) : false;
      btn.classList.toggle('is-saved', saved);
      btn.textContent = saved ? '★' : '☆';
    });
  }).catch(() => {});
  const syncEmojiHeader = () => {
    emojiModeChatBtn.classList.toggle('active', emojiMode === 'chat');
    emojiModeStageBtn.classList.toggle('active', emojiMode === 'stage');
  };
  const insertEmojiIntoInput = (em) => {
    const start = Number.isInteger(input.selectionStart) ? input.selectionStart : input.value.length;
    const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : input.value.length;
    input.value = `${input.value.slice(0, start)}${em}${input.value.slice(end)}`;
    syncInputHeight();
    input.focus();
    const pos = start + em.length;
    try { input.setSelectionRange(pos, pos); } catch (_) {}
  };
  const renderEmojiCats = () => {
    emojiCatsRow.replaceChildren(...EMOJI_GROUPS.map((grp) => h('button', {
      type: 'button',
      class: `wl-emoji-cat-btn${emojiCat === grp.id ? ' active' : ''}`,
      onclick: () => { emojiCat = grp.id; renderEmojiCats(); renderEmojiGrid(); },
    }, grp.label)));
  };
  function renderEmojiGrid() {
    const rawQuery = emojiQuery.trim();
    const normQuery = normEmojiText(rawQuery);
    let filtered;
    if (rawQuery) {
      filtered = ALL_EMOJI_ITEMS.filter(([em, kw]) => em.includes(rawQuery) || normEmojiText(kw).includes(normQuery));
    } else if (emojiCat === 'recent') {
      filtered = loadRecentEmojis().map((em) => EMOJI_KW_MAP.get(em) || [em, em]);
    } else {
      filtered = EMOJI_GROUPS.find((g) => g.id === emojiCat)?.items || EMOJI_GROUPS[1].items;
    }
    if (!filtered.length) {
      const emptyMsg = (!rawQuery && emojiCat === 'recent')
        ? 'Henüz son kullanılan emoji yok'
        : 'Eşleşen emoji bulunamadı';
      emojiGridBox.replaceChildren(h('div', { class: 'wl-emoji-empty' }, emptyMsg));
      return;
    }
    emojiGridBox.replaceChildren(...filtered.map(([em, kw]) => h('button', {
      type: 'button',
      class: 'wl-emoji-btn',
      title: kw.split(' ')[0],
      onpointerdown: (e) => {
        if (emojiMode === 'chat' && document.activeElement === input) e.preventDefault();
        unlockSfxAudio();
      },
      onclick: (ev) => {
        saveRecentEmoji(em);
        if (emojiCat === 'recent') renderEmojiGrid();
        if (emojiMode === 'stage') {
          unlockSfxAudio();
          spawnReactionBurst(ev.currentTarget, em);
          spawnEmojiFountain(ev.currentTarget, em);
          actions.reaction(em);
        } else {
          insertEmojiIntoInput(em);
        }
      },
    }, em)));
  }
  const toggleEmojiPopover = (preferredMode = null) => {
    const opening = emojiPopover.classList.contains('hidden');
    let switchedTab = false;
    if (preferredMode === 'stickers' && (opening || trayTab !== 'stickers')) {
      emojiPopover.classList.remove('hidden');
      switchWpTrayTab('stickers');
      switchedTab = true;
    } else if (preferredMode && preferredMode !== 'stickers' && (opening || emojiMode !== preferredMode || trayTab !== 'emoji')) {
      emojiMode = preferredMode;
      syncEmojiHeader();
      emojiPopover.classList.remove('hidden');
      switchWpTrayTab('emoji');
      switchedTab = true;
    } else {
      emojiPopover.classList.toggle('hidden');
    }
    const isOpen = !emojiPopover.classList.contains('hidden');
    emojiToggleBtn.classList.toggle('active', isOpen);
    if (isOpen) {
      emojiPopover.scrollTop = 0;
      gifPanel.classList.add('hidden');
      closeToolsPopover();
      if (!switchedTab) {
        if (trayTab === 'stickers') {
          renderStickerGrid().catch(() => {});
        } else {
          renderEmojiCats();
          renderEmojiGrid();
        }
      }
    }
  };
  const replyDraftBar = h('div', { class: 'reply-draft-bar hidden', id: 'chat-reply-draft' });
  const quickAccessZone = h('div', { class: 'chat-access-zone hidden', id: 'chat-access-zone' });
  let unseenInList = 0;
  let hasRenderedInitialChat = false;
  const newMsgPill = h('button', {
    type: 'button',
    class: 'chat-new-msg-pill hidden',
    id: 'btn-chat-scroll-bottom',
    onclick: (e) => {
      e.stopPropagation();
      wasAtBottom = true;
      list.scrollTop = list.scrollHeight;
      unseenInList = 0;
      syncNewMsgPill(false, 0);
      if ((state.unseenChat || 0) > 0) set({ unseenChat: 0 });
    },
  }, 'Yeni Mesajlar ↓');
  let lastNewMsgPillText = 'Yeni Mesajlar ↓';
  let lastNewMsgPillHidden = true;
  function syncNewMsgPill(show, count = 0) {
    const nextHidden = !show;
    const nextText = count > 1 ? `Yeni Mesajlar (${count}) ↓` : 'Yeni Mesajlar ↓';
    if (lastNewMsgPillText !== nextText) {
      lastNewMsgPillText = nextText;
      newMsgPill.textContent = nextText;
    }
    if (lastNewMsgPillHidden !== nextHidden) {
      lastNewMsgPillHidden = nextHidden;
      newMsgPill.classList.toggle('hidden', nextHidden);
    }
  }
  let voiceRecState = null;
  let voiceRecStarting = false;
  const voiceRecOverlay = h('div', { class: 'voice-rec-overlay hidden', id: 'chat-voice-rec-overlay' });
  const voiceRecBtn = h('button', {
    type: 'button',
    class: 'ctl-action voice-note-btn',
    id: 'btn-chat-voice-rec',
    'aria-label': 'Sesli Mesaj Gönder',
    title: 'Sesli Mesaj Kaydet (Tıkla Başlat / Gönder)',
    onclick: () => toggleVoiceNoteRecording(),
  }, h('span', { html: icons.mic, style: { display: 'contents' } }));
  const bar = h('div', { class: 'chatbar' }, h('div', { class: 'chat-input' }, toolsBtn, input, voiceRecOverlay, voiceRecBtn, emojiToggleBtn, gifBtn, sendBtn), toolsPopover, emojiPopover, gifPanel);
  // v321: Pinned message bar & live chat search filter
  let lastSyncedPinTxt = '';
  const pinnedTextEl = h('span', { class: 'chat-pinned-text' }, '');
  const applyPinnedTextUi = (txt) => {
    const clean = String(txt || '').trim();
    if (clean === lastSyncedPinTxt && !clean === pinnedBar.classList.contains('hidden')) return;
    lastSyncedPinTxt = clean;
    pinnedTextEl.textContent = clean;
    pinnedBar.classList.toggle('hidden', !clean);
  };
  const pinnedBar = h('div', { class: 'chat-pinned-bar hidden' },
    h('span', {}, '📌'),
    pinnedTextEl,
    h('button', {
      type: 'button',
      class: 'btn sm ghost',
      style: { padding: '2px 6px', fontSize: '.7rem' },
      title: 'Sabitlemeyi kaldır',
      onclick: () => {
        applyPinnedTextUi('');
        actions.pinMsg?.('');
      },
    }, '✕'));
  const maskSpoilerText = (raw) => String(raw || '').replace(/\|\|(?:(?!\|\|).){1,400}\|\|/g, '[Gizli İçerik]');
  const pinChatMessage = (m) => {
    if (!m) return;
    const pinStr = `${m.user || 'Üye'}: ${maskSpoilerText(m.text || '(Medya)').slice(0, 120)}`;
    applyPinnedTextUi(pinStr);
    actions.pinMsg?.(pinStr);
    toast('📌 Mesaj sohbetin tepesine sabitlendi');
  };
  let chatSearchQuery = '';
  const applyChatSearchFilter = () => {
    const q = chatSearchQuery.trim().toLowerCase();
    list.querySelectorAll('.msg').forEach((node) => {
      if (!q) { node.style.display = ''; return; }
      const hay = (node.textContent || '').toLowerCase();
      node.style.display = hay.includes(q) ? '' : 'none';
    });
  };
  const chatSearchInput = h('input', {
    type: 'search',
    class: 'chat-search-input',
    placeholder: '🔍 Sohbette ara...',
    'aria-label': 'Sohbette ara',
    oninput: (e) => { chatSearchQuery = e.target.value || ''; applyChatSearchFilter(); },
  });
  const chatSearchBar = h('div', { class: 'chat-search-bar hidden', id: 'chat-search-bar' },
    chatSearchInput,
    h('button', {
      type: 'button',
      class: 'btn sm ghost',
      style: { padding: '3px 7px', fontSize: '.72rem' },
      onclick: () => { chatSearchInput.value = ''; chatSearchQuery = ''; applyChatSearchFilter(); chatSearchBar.classList.add('hidden'); },
    }, '✕'));
  const el = h('div', { class: 'chat' }, discordCallBar, quickAccessZone, musicSimilarBar, pinnedBar, chatSearchBar, list, newMsgPill, typing, reactions, replyDraftBar, bar);
  const rendered = new Set();
  let lastUser = null;
  let onboarding = false;
  let activeReply = null;
  const isChatCollapsed = () => Boolean(
    ctx.isTheaterMode?.()
    || state.chatVisible === false
    || (typeof document !== 'undefined' && document.body?.classList?.contains('theater-mode'))
  );
  let wasAtBottom = true;
  list.addEventListener('scroll', () => {
    const nearBot = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    wasAtBottom = nearBot;
    if (nearBot) {
      unseenInList = 0;
      syncNewMsgPill(false, 0);
      if (!isChatCollapsed() && (state.unseenChat || 0) > 0) set({ unseenChat: 0 });
    }
  }, { passive: true });
  let listResizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    listResizeObserver = new ResizeObserver(() => {
      if (destroyed) return;
      if (wasAtBottom && list.scrollHeight > list.clientHeight) {
        list.scrollTop = list.scrollHeight;
      }
    });
    listResizeObserver.observe(list);
  }

  function clearReply() {
    activeReply = null;
    replyDraftBar.classList.add('hidden');
    replyDraftBar.replaceChildren();
  }

  let mutedLiveCallForVoiceNote = false;
  let voiceRecCancelledWhileStarting = false;
  function restoreLiveCallMicAfterVoiceNote() {
    if (typeof window !== 'undefined') window.__wlVoiceRecActive = false;
    if (!mutedLiveCallForVoiceNote) return;
    mutedLiveCallForVoiceNote = false;
    if (ctx.voice?.micOn && !ctx.voice?.deafened) {
      ctx.voice.stream?.getAudioTracks().forEach((t) => { t.enabled = true; });
    }
  }

  function stopVoiceRecorder(sendIt = false) {
    const st = voiceRecState;
    if (!st) {
      if (!sendIt) voiceRecCancelledWhileStarting = true;
      voiceRecBtn.classList.remove('recording');
      voiceRecOverlay.classList.add('hidden');
      input.classList.remove('hidden');
      restoreLiveCallMicAfterVoiceNote();
      return;
    }
    voiceRecState = null;
    voiceRecBtn.classList.remove('recording');
    voiceRecOverlay.classList.add('hidden');
    input.classList.remove('hidden');
    let stopOk = false;
    try {
      stopOk = st.stop?.(Boolean(sendIt)) !== false;
    } catch (_) {
      stopOk = false;
    }
    if (!sendIt) {
      setTimeout(() => restoreLiveCallMicAfterVoiceNote(), 350);
    } else if (!stopOk) {
      restoreLiveCallMicAfterVoiceNote();
    }
  }
  if (typeof window !== 'undefined') {
    window.__vortexCancelChatVoiceRec = () => stopVoiceRecorder(false);
  }

  async function toggleVoiceNoteRecording() {
    if (voiceRecState) {
      stopVoiceRecorder(true);
      return;
    }
    if (voiceRecStarting) return;
    voiceRecStarting = true;
    voiceRecCancelledWhileStarting = false;
    if (typeof window !== 'undefined') window.__wlVoiceRecActive = true;
    if (ctx.voice?.micOn) {
      mutedLiveCallForVoiceNote = true;
      ctx.voice.stream?.getAudioTracks().forEach((t) => { t.enabled = false; });
    }
    const timerLbl = h('span', { class: 'voice-rec-timer' }, '🎤 Mikrofon hazırlanıyor…');
    const cancelBtn = h('button', { type: 'button', class: 'voice-rec-cancel', onclick: (e) => { e.stopPropagation(); stopVoiceRecorder(false); } }, 'İptal');
    const doneBtn = h('button', { type: 'button', class: 'voice-rec-send', onclick: (e) => { e.stopPropagation(); stopVoiceRecorder(true); } }, 'Gönder ➤');
    voiceRecOverlay.replaceChildren(timerLbl, cancelBtn);
    input.classList.add('hidden');
    voiceRecOverlay.classList.remove('hidden');
    voiceRecBtn.classList.add('recording');
    let handle = null;
    let recFailed = false;
    try {
      handle = await startUniversalVoiceRecorder({
        maxSeconds: 24,
        timeoutMs: 9000,
        apiFn: api,
        existingStream: (ctx.voice?.micOn && ctx.voice?.stream) ? ctx.voice.stream : null,
        onTick: (elapsed) => {
          timerLbl.textContent = `🔴 0:${String(elapsed).padStart(2, '0')}`;
        },
        onFinish: (audioNote) => {
          if (destroyed) return;
          voiceRecState = null;
          restoreLiveCallMicAfterVoiceNote();
          voiceRecBtn.classList.remove('recording');
          voiceRecOverlay.classList.add('hidden');
          input.classList.remove('hidden');
          const extra = { audioNote };
          if (activeReply) extra.replyTo = activeReply;
          actions.sendChat('', extra);
          clearReply();
        },
        onError: (msg) => {
          recFailed = true;
          voiceRecState = null;
          restoreLiveCallMicAfterVoiceNote();
          voiceRecBtn.classList.remove('recording');
          voiceRecOverlay.classList.add('hidden');
          input.classList.remove('hidden');
          toast(msg || 'Sesli mesaj için mikrofon izni gerekli');
        },
      });
    } catch (_) {
      recFailed = true;
      toast('Sesli mesaj kaydı başlatılamadı');
    } finally {
      voiceRecStarting = false;
      if (!handle || destroyed || recFailed || voiceRecCancelledWhileStarting) {
        restoreLiveCallMicAfterVoiceNote();
        voiceRecBtn.classList.remove('recording');
        voiceRecOverlay.classList.add('hidden');
        input.classList.remove('hidden');
      }
    }
    if (!handle || recFailed) return;
    if (destroyed || voiceRecCancelledWhileStarting) {
      handle.stop?.(false);
      return;
    }
    voiceRecState = handle;
    timerLbl.textContent = '🔴 0:00';
    voiceRecOverlay.replaceChildren(timerLbl, cancelBtn, doneBtn);
  }

  function setReplyTo(m) {
    if (!m || m.system) return;
    const fallbackKind = m.audioNote
      ? `🎙️ Sesli Mesaj (${Math.max(1, Math.round(Number(m.audioNote.duration || 1)))}sn)`
      : m.snapshot ? '📸 Sahne Karesi' : m.gif ? 'GIF Gönderdi' : m.pollId ? '📊 Anket' : '';
    const snippet = maskSpoilerText(m.text || fallbackKind).slice(0, 110);
    activeReply = { id: m.id, user: m.user, text: snippet, color: m.color || '#6366f1' };
    replyDraftBar.replaceChildren(
      h('div', { class: 'reply-draft-info', style: { '--quote-color': activeReply.color } },
        h('span', { class: 'reply-draft-user', style: { color: activeReply.color } }, h('span', { html: icons.reply, style: { display: 'inline-flex', width: '12px', height: '12px', marginRight: '4px' } }), `${m.user} yanıtlanıyor`),
        h('span', { class: 'reply-draft-text' }, snippet)),
      h('button', { type: 'button', class: 'reply-draft-close', 'aria-label': 'Yanıtı İptal Et', onclick: () => clearReply() }, '✕'),
    );
    replyDraftBar.classList.remove('hidden');
    input.focus();
  }

  let lastSendAt = 0;
  const resetInputAfterSend = () => {
    input.value = '';
    input.style.height = '';
    syncInputHeight();
    queueMicrotask(() => {
      if (input.value === '\n' || input.value === '\r\n') {
        input.value = '';
        input.style.height = '';
        syncInputHeight();
      }
    });
  };
  function send() {
    const nowMs = Date.now();
    if (nowMs - lastSendAt < 80) return;
    const v = input.value;
    const trimmed = v.trim();
    if (!trimmed) return;
    lastSendAt = nowMs;
    if (trimmed.startsWith('/')) {
      const [rawCmd, ...argParts] = trimmed.split(/\s+/);
      const cmd = rawCmd.toLowerCase();
      if (cmd === '/yardim' || cmd === '/help') {
        toast('Komutlar: /mola · /temizle · /hiz 1.5 · @isim ile bahset');
        resetInputAfterSend();
        input.focus();
        return;
      }
      if (cmd === '/mola' || cmd === '/break') {
        if (state.mesh?.curated) {
          toast('7/24 canlı TV yayını duraklatılamaz');
        } else if (isLeader()) {
          actions.pause?.();
          toast('☕ Mola verildi — video duraklatıldı');
        } else {
          actions.requestBreak?.();
        }
        resetInputAfterSend();
        input.focus();
        return;
      }
      if (cmd === '/temizle' || cmd === '/clear') {
        actions.clearChat?.();
        resetInputAfterSend();
        input.focus();
        return;
      }
      if (cmd === '/hiz' || cmd === '/speed') {
        const rateVal = Number(argParts[0]);
        if (Number.isFinite(rateVal) && rateVal >= 0.25 && rateVal <= 3) {
          actions.setRate?.(rateVal);
          if (isLeader()) {
            toast(`⚡ Oynatma hızı: ${rateVal}x`);
          }
        } else {
          toast('Kullanım: /hiz 1.25 (0.25 – 3.0 arası)');
        }
        resetInputAfterSend();
        input.focus();
        return;
      }
    }
    const extra = activeReply ? { replyTo: activeReply } : {};
    actions.sendChat(v, extra);
    resetInputAfterSend();
    clearReply();
    list.querySelectorAll('.sys-card').forEach((c) => c.remove());
  }
  let lastTyping = 0;
  let shiftDown = false;
  input.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'insertLineBreak' && !shiftDown) {
      e.preventDefault();
      return;
    }
    if (e.inputType === 'insertFromPaste' && e.dataTransfer?.files?.length) {
      const imgFile = Array.from(e.dataTransfer.files).find((f) => f && String(f.type || '').startsWith('image/'));
      if (imgFile) {
        e.preventDefault();
        if (!emojiPopover.classList.contains('hidden') && trayTab === 'stickers') {
          importStickerFiles([imgFile]);
        } else {
          sendImageOrStickerFile(imgFile);
        }
      }
    }
  });
  input.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    let imgFile = null;
    if (dt.items && dt.items.length) {
      for (const item of dt.items) {
        if (item.kind === 'file' && String(item.type || '').startsWith('image/')) {
          imgFile = item.getAsFile();
          if (imgFile) break;
        }
      }
    }
    if (!imgFile && dt.files && dt.files.length) {
      imgFile = Array.from(dt.files).find((f) => f && String(f.type || '').startsWith('image/')) || null;
    }
    if (imgFile) {
      e.preventDefault();
      if (!emojiPopover.classList.contains('hidden') && trayTab === 'stickers') {
        importStickerFiles([imgFile]);
      } else {
        sendImageOrStickerFile(imgFile);
      }
    }
  });
  input.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
  });
  input.addEventListener('drop', (e) => {
    const imgFile = Array.from(e.dataTransfer?.files || []).find((f) => f && String(f.type || '').startsWith('image/'));
    if (imgFile) {
      e.preventDefault();
      if (!emojiPopover.classList.contains('hidden') && trayTab === 'stickers') {
        importStickerFiles([imgFile]);
      } else {
        sendImageOrStickerFile(imgFile);
      }
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Shift') shiftDown = true;
    else shiftDown = Boolean(e.shiftKey);
    if (e.key === 'ArrowUp' && input.value.length > 0) {
      e.stopPropagation();
      return;
    }
    if ((e.key === 'Enter' || e.keyCode === 13) && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      send();
    }
  });
  input.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' || !e.shiftKey) shiftDown = false;
  });
  input.addEventListener('input', () => {
    if (input.value === '\n' || input.value === '\r\n') {
      input.value = '';
      input.style.height = '';
      syncInputHeight();
      return;
    }
    syncInputHeight();
    if (Date.now() - lastTyping > 2000) { lastTyping = Date.now(); actions.typing(); }
  });
  const isVirtualKbDevice = () => Boolean(
    (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && typeof window !== 'undefined' && window.innerWidth <= 960 && !window.matchMedia?.('(pointer: fine)')?.matches)
  );
  let lastInputFocusAt = 0;
  input.addEventListener('focus', () => {
    lastInputFocusAt = Date.now();
    if (!document.body.classList.contains('kb-open')) {
      const curW = window.innerWidth || document.documentElement.clientWidth || 0;
      const curH = window.innerHeight || document.documentElement.clientHeight || 0;
      if (curW > 0 && curH > 0) {
        preKbW = curW;
        preKbPortrait = curH >= curW;
        if (preKbPortrait) maxPortraitH = Math.max(maxPortraitH, curH);
        else maxLandscapeH = Math.max(maxLandscapeH, curH);
      }
    }
    if (isVirtualKbDevice()) {
      document.body.classList.add('kb-open', 'kb-chat-focus');
      if (preKbPortrait) document.body.classList.add('kb-portrait');
    }
    try { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; } catch (e) { /* ignore */ }
    setTimeout(() => {
      if (destroyed) return;
      try { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; } catch (e) { /* ignore */ }
      if (typeof onVisualViewportResize === 'function') onVisualViewportResize();
      if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) list.scrollTop = list.scrollHeight;
    }, 80);
    setTimeout(() => {
      if (destroyed) return;
      if (typeof onVisualViewportResize === 'function') onVisualViewportResize();
    }, 280);
    setTimeout(() => {
      if (destroyed) return;
      if (typeof onVisualViewportResize === 'function') onVisualViewportResize();
    }, 520);
  });
  input.addEventListener('blur', (e) => {
    shiftDown = false;
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    lastInputFocusAt = 0;
    document.body.classList.remove('kb-open', 'kb-chat-focus', 'kb-portrait');
    document.documentElement.style.setProperty('--vvh', '100%');
    document.documentElement.style.setProperty('--vv-top', '0px');
    setTimeout(() => {
      if (destroyed) return;
      if (typeof onVisualViewportResize === 'function') onVisualViewportResize();
      try {
        document.documentElement.scrollLeft = 0;
        document.body.scrollLeft = 0;
      } catch (e) { /* ignore */ }
    }, 80);
  });

  let lastVoiceBtnSig = '';
  function syncVoiceUi() {
    const v = ctx.voice;
    const micOn = Boolean(v?.micOn);
    const camOn = Boolean(v?.camOn);
    const screenOn = Boolean(v?.screenOn);
    const deafened = Boolean(v?.deafened);
    const inCall = Boolean(v?.inCall || micOn || camOn || screenOn);
    const stageOn = Boolean(v?.stageGridMode);
    const stripOn = Boolean(v?.stripMode);
    const screenProf = v?.getScreenShareConfig?.()?.profile || SCREEN_SHARE_PROFILES.cinema;
    const btnSig = `${inCall ? 1 : 0}|${micOn ? 1 : 0}|${camOn ? 1 : 0}|${screenOn ? 1 : 0}|${screenOn ? screenProf.id : ''}|${deafened ? 1 : 0}|${stageOn ? 1 : 0}|${stripOn ? 1 : 0}`;
    if (btnSig !== lastVoiceBtnSig) {
      lastVoiceBtnSig = btnSig;
      discordCallBar.classList.toggle('in-call', inCall);
      dJoinBtn.classList.toggle('active', inCall);
      dJoinBtn.setAttribute('aria-pressed', String(inCall));
      dJoinBtn.setAttribute('aria-label', inCall ? 'Ayrıl' : 'Sesliye Katıl');
      dHeadMicBtn.setAttribute('aria-pressed', String(micOn));
      dHeadCamBtn.setAttribute('aria-pressed', String(camOn));
      dMicPill.setAttribute('aria-pressed', String(micOn));
      dDeafPill.setAttribute('aria-pressed', String(deafened));
      dCamPill.setAttribute('aria-pressed', String(camOn));
      dScreenPill.setAttribute('aria-pressed', String(screenOn));
      dStageBtn.setAttribute('aria-pressed', String(stageOn));
      dStripBtn.setAttribute('aria-pressed', String(stripOn));
      const joinChildren = [
        h('span', { class: 'd-btn-ico', html: inCall ? icons.phoneOff : icons.phoneCall, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '4px' } }),
        inCall ? h('span', { class: 'd-join-active' }, 'Ayrıl') : h('span', { class: 'd-join-full' }, 'Sesliye Katıl'),
      ];
      if (!inCall) joinChildren.push(h('span', { class: 'd-join-short' }, 'Katıl'));
      dJoinBtn.replaceChildren(...joinChildren);
      dStageBtn.classList.toggle('on', stageOn);
      dStripBtn.classList.toggle('on', stripOn);
      dMicPill.classList.toggle('on', micOn);
      dMicPill.replaceChildren(h('span', { html: micOn ? icons.mic : icons.micOff, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), micOn ? 'Mikrofon' : 'Sessiz');
      dHeadMicBtn.classList.toggle('on', micOn);
      dHeadMicBtn.replaceChildren(h('span', { class: 'd-btn-ico', html: micOn ? icons.mic : icons.micOff, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, micOn ? 'Mikrofon Açık' : 'Mikrofon'));
      dDeafPill.classList.toggle('on', deafened);
      dDeafPill.replaceChildren(h('span', { html: deafened ? icons.headphonesOff : icons.headphones, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), deafened ? 'Sağır' : 'Kulaklık');
      dCamPill.classList.toggle('on', camOn);
      dHeadCamBtn.classList.toggle('on', camOn);
      dHeadCamBtn.replaceChildren(h('span', { class: 'd-btn-ico', html: camOn ? icons.camera : icons.cameraOff, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), h('span', { class: 'd-btn-lbl' }, camOn ? 'Kamera Açık' : 'Kamera'));
      dCamPill.replaceChildren(h('span', { html: camOn ? icons.camera : icons.cameraOff, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'Kamera');
      dScreenPill.classList.toggle('on', screenOn);
      if (screenOn) {
        dScreenPill.replaceChildren(`🖥️ Ekran (${screenProf.short})`);
      } else {
        dScreenPill.replaceChildren(h('span', { html: icons.screenShare, style: { display: 'inline-flex', width: '13px', height: '13px', marginRight: '3px' } }), 'Ekran');
      }
    }

    const rawParts = state.mesh?.participants || [];
    const selfId = ctx.voice?.getSelfId?.() || state.clientId || state.self?.id;
    const mappedPeers = rawParts.map((p) => {
      if (p.id === selfId) {
        return {
          ...p,
          muted: !micOn,
          speaking: Boolean(v?.selfSpeaking),
          cam: camOn,
          screen: screenOn,
          inCall,
          deafened,
        };
      }
      return p;
    });
    const peerById = new Map();
    for (const p of mappedPeers) {
      if (!p || !p.id) continue;
      peerById.set(p.id, p);
    }
    const callPeers = Array.from(peerById.values());
    const nameTotals = new Map();
    for (const p of callPeers) {
      const nk = (p.name || 'Misafir').trim().toLowerCase();
      nameTotals.set(nk, (nameTotals.get(nk) || 0) + 1);
    }
    const isStageVoip = state.mesh?.voipMode === 'stage';
    const mePeerObj = peerById.get(selfId);
    const canSpeakInStage = Boolean(isLeader() || mePeerObj?.isHost || mePeerObj?.isCoHost || mePeerObj?.isStageSpeaker);
    if (isLeader()) {
      dStageMicPill.classList.remove('hidden');
      dStageMicPill.classList.toggle('on', isStageVoip);
      dStageMicPill.textContent = isStageVoip ? '🎤 Sahne Açık' : '🎤 Sahne Modu';
      dStageMicPill.title = '20+ kişilik odalar için Sahne (Söz İstemeli) Modunu aç/kapat';
    } else if (isStageVoip && !canSpeakInStage) {
      dStageMicPill.classList.remove('hidden');
      dStageMicPill.classList.toggle('on', Boolean(mePeerObj?.handRaised));
      dStageMicPill.textContent = mePeerObj?.handRaised ? '✋ El İndir' : '✋ Söz İste';
      dStageMicPill.title = 'Konuşmak için oda liderinden söz iste';
    } else {
      dStageMicPill.classList.add('hidden');
    }
    const activeVoiceCount = callPeers.filter((p) => p.inCall || !p.muted || p.cam || p.screen || p.speaking).length;
    const stageSpeakerCount = isStageVoip
      ? callPeers.filter((p) => Boolean((p.inCall && !p.muted) || p.speaking || p.cam || p.screen || p.isStageSpeaker || (p.inCall && (p.isHost || p.isCoHost)))).length
      : 0;
    const stageListenerCount = isStageVoip ? Math.max(0, callPeers.length - stageSpeakerCount) : 0;
    const nextBadgeText = isStageVoip
      ? (stageSpeakerCount > 0
        ? `🎤 Sahne · ${stageSpeakerCount} Konuşmacı${stageListenerCount > 0 ? ` · ${stageListenerCount} Dinleyici` : ''}`
        : `🎤 Sahne · ${callPeers.length || 1} Dinleyici`)
      : (activeVoiceCount > 0 ? `${activeVoiceCount} Aktif` : `${callPeers.length || 1} Odada`);
    if (dCallStatusBadge.textContent !== nextBadgeText) dCallStatusBadge.textContent = nextBadgeText;
    const nextBadgeLive = (isStageVoip ? stageSpeakerCount > 0 : activeVoiceCount > 0) || isStageVoip;
    if (dCallStatusBadge.classList.contains('live') !== nextBadgeLive) dCallStatusBadge.classList.toggle('live', nextBadgeLive);

    const shownPeers = callPeers.slice(0, 12);
    const sig = `${isStageVoip}:${isLeader()}|` + shownPeers.map((p) => `${p.id}:${p.name}:${p.device}:${!p.muted}:${!!p.speaking}:${!!p.cam}:${!!p.screen}:${!!p.inCall}:${!!p.deafened}:${!!p.handRaised}:${!!p.isStageSpeaker}`).join('|');
    if (discordCallPeers.dataset.sig !== sig) {
      discordCallPeers.dataset.sig = sig;
      const seenNameIdx = new Map();
      discordCallPeers.replaceChildren(...shownPeers.map((p) => {
        const nk = (p.name || 'Misafir').trim().toLowerCase();
        const idx = (seenNameIdx.get(nk) || 0) + 1;
        seenNameIdx.set(nk, idx);
        const dupCount = nameTotals.get(nk) || 1;
        const labelText = dupCount > 1
          ? `${p.name || 'Misafir'} (${p.id === selfId ? 'Sen' : (p.device || `#${idx}`)})`
          : (p.name || 'Misafir');
        const isAct = Boolean(p.inCall || !p.muted || p.cam || p.screen || p.speaking);
        const badges = [];
        if (p.handRaised) {
          badges.push(h('span', {
            class: 'd-peer-badge hand-raised',
            title: isLeader() ? `${labelText} söz istiyor — mikrofon vermek için tıkla` : `${labelText} söz istiyor`,
            onclick: isLeader() ? (ev) => { ev.stopPropagation(); actions.toggleStageSpeaker?.(p.id); } : null,
          }, '✋'));
        }
        if (p.screen) badges.push(h('span', { class: 'd-peer-badge live-screen' }, 'YAYINDA'));
        if (p.cam) badges.push(h('span', { class: 'd-peer-badge cam', html: icons.camera }));
        if (p.deafened) badges.push(h('span', { class: 'd-peer-badge deaf', html: icons.headphonesOff }));
        else if (!p.muted) badges.push(h('span', { class: 'd-peer-badge mic-on', html: icons.mic }));
        else badges.push(h('span', { class: 'd-peer-badge mic-off', html: icons.micOff }));
        const av = avatar(p, 26);
        if (p.speaking) av.classList.add('speaking');
        if (p.id !== selfId && !String(p.id || '').startsWith('bot_')) {
          av.style.cursor = 'pointer';
          av.title = `${labelText} profilini aç / arkadaş ekle`;
          av.addEventListener('click', (ev) => {
            ev.stopPropagation();
            window.vortexOpenUserProfile?.(p);
          });
        }
        return h('div', {
          class: `discord-peer-chip ${isAct ? 'in-call' : ''} ${p.speaking ? 'is-speaking' : ''} ${p.screen ? 'has-screen' : ''}`.trim(),
          title: p.screen ? `${labelText} ekran paylaşıyor — sahnede büyütmek için tıkla` : `${labelText}`,
          onclick: () => {
            const targetCamId = p.id === selfId ? (screenOn ? 'self-screen' : 'self') : p.id;
            const escCamId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(targetCamId || '')) : String(targetCamId || '').replace(/["\\]/g, '\\$&');
            const dock = document.getElementById('vortex-cam-dock');
            const bubble = escCamId ? dock?.querySelector(`[data-cam-id="${escCamId}"]`) : null;
            if (bubble) {
              bubble.classList.toggle('spotlight');
              dock?.classList.toggle('has-spotlight', Boolean(dock.querySelector('.cam-bubble.spotlight')));
            } else if (p.id === selfId && !inCall) {
              toggleCallJoin();
            }
          },
        }, av, h('span', { class: 'd-peer-name' }, labelText), ...badges);
      }));
    }
  }

  if (ctx.voice) {
    ctx.voice.onStateChange = () => syncVoiceUi();
  }

  function canActivateVoip(kind = 'mic') {
    const voipMode = state.mesh?.voipMode;
    if (voipMode === 'off') {
      toast('Bu odada sesli ve görüntülü sohbet kapalı');
      return false;
    }
    const selfId = ctx.voice?.getSelfId?.() || state.clientId;
    const meP = (state.mesh?.participants || []).find((x) => x.id === selfId);
    const hasVoipPriv = isHostOnly() || (state.mesh?.co_hosts || []).includes(selfId) || Boolean(meP?.isCoHost);
    if (voipMode === 'leader' && !hasVoipPriv) {
      toast('Sadece oda başkanı mikrofon/kamera açabilir');
      return false;
    }
    if (voipMode === 'stage' && !hasVoipPriv && !meP?.isStageSpeaker) {
      if (!meP?.handRaised) actions.raiseHand?.();
      else toast('🎤 Sahne Modu açık — oda liderinin söz vermesi bekleniyor ✋');
      return false;
    }
    const alreadyActive = Boolean(ctx.voice?.micOn || ctx.voice?.camOn || ctx.voice?.screenOn);
    if (!alreadyActive && !hasVoipPriv && !ctx.voice?._useSfu) {
      const activeSpeakers = (state.mesh?.participants || []).filter((p) => p && p.id !== selfId && (!p.muted || p.cam || p.screen)).length;
      if (activeSpeakers >= 8) {
        toast('Odada aynı anda en fazla 8 aktif konuşmacı olabilir');
        return false;
      }
    }
    return true;
  }

  async function toggleCallJoin() {
    if (!ctx.voice) return;
    const isAct = Boolean(ctx.voice.inCall || ctx.voice.micOn || ctx.voice.camOn || ctx.voice.screenOn);
    if (isAct) {
      await ctx.voice.leaveCall();
    } else {
      if (state.mesh?.voipMode === 'off') {
        toast('Bu odada sesli ve görüntülü sohbet kapalı');
        return;
      }
      const allowMic = canActivateVoip('mic');
      await ctx.voice.joinCall({ withMic: allowMic });
    }
    syncVoiceUi();
  }

  function toggleDeafen() {
    ctx.voice?.toggleDeafen?.();
    syncVoiceUi();
  }

  async function toggleMic() {
    if (!ctx.voice?.micOn && !canActivateVoip('mic')) return;
    await ctx.voice?.toggleMic();
    syncVoiceUi();
  }

  async function toggleCam() {
    if (!ctx.voice?.camOn && !canActivateVoip('cam')) return;
    await ctx.voice?.toggleCamera?.();
    syncVoiceUi();
  }

  async function toggleScreen() {
    if (ctx.voice?.screenOn) {
      await ctx.voice?.toggleScreenShare?.();
      syncVoiceUi();
      return;
    }
    if (!canActivateVoip('screen')) return;
    const curCfg = ctx.voice?.getScreenShareConfig?.() || { profileId: 'cinema', shareAudio: true };
    let selectedProfileId = SCREEN_SHARE_PROFILES[curCfg.profileId] ? curCfg.profileId : 'cinema';
    let shareAudio = curCfg.shareAudio !== false;

    const cardEls = new Map();
    const profiles = Object.values(SCREEN_SHARE_PROFILES);
    const updateCards = () => {
      for (const [pid, el] of cardEls.entries()) {
        const active = pid === selectedProfileId;
        el.classList.toggle('is-selected', active);
        el.setAttribute('aria-pressed', String(active));
      }
    };

    const grid = h(
      'div',
      { class: 'screen-profile-grid', role: 'group', 'aria-label': 'Ekran paylaşımı profilleri' },
      ...profiles.map((prof) => {
        const card = h(
          'button',
          {
            type: 'button',
            class: `screen-profile-card ${prof.id === selectedProfileId ? 'is-selected' : ''}`.trim(),
            'data-profile-id': prof.id,
            'aria-pressed': String(prof.id === selectedProfileId),
            onclick: () => {
              selectedProfileId = prof.id;
              updateCards();
            },
          },
          h(
            'div',
            { class: 'screen-profile-card-head' },
            h('span', { class: 'screen-profile-card-title' }, prof.label),
            h('span', { class: 'screen-profile-card-badge' }, prof.short),
          ),
          h('div', { class: 'screen-profile-card-desc' }, prof.desc),
        );
        cardEls.set(prof.id, card);
        return card;
      }),
    );

    const audioChk = h('input', {
      type: 'checkbox',
      id: 'wl-screen-share-audio',
      checked: shareAudio ? 'checked' : null,
      onchange: (e) => {
        shareAudio = Boolean(e.target.checked);
      },
    });
    audioChk.checked = shareAudio;

    const audioRow = h(
      'label',
      { class: 'screen-profile-audio-row', for: 'wl-screen-share-audio' },
      audioChk,
      h('span', {}, '🔊 Sistem / Sekme Sesini Paylaş'),
    );

    const content = h('div', { class: 'screen-profile-picker' }, grid, audioRow);

    popup({
      title: '🖥️ Ekran Paylaşımı Profili',
      content,
      options: [
        {
          label: 'Paylaşımı Başlat',
          primary: true,
          onClick: async () => {
            await ctx.voice?.toggleScreenShare?.({ profileId: selectedProfileId, shareAudio });
            syncVoiceUi();
          },
        },
        { label: 'Vazgeç' },
      ],
    });
  }

  let gifDebounceTimer = null;
  async function toggleGif() {
    closeToolsPopover();
    if (!gifPanel.classList.contains('hidden')) {
      clearTimeout(gifDebounceTimer);
      gifPanel.classList.add('hidden');
      return;
    }
    const q = h('input', { class: 'input', placeholder: 'GIF ara...' });
    const closeGifBtn = h('button', {
      type: 'button',
      class: 'gif-panel-close',
      'aria-label': 'GIF Panelini Kapat',
      title: 'GIF Panelini Kapat',
      onclick: (e) => {
        e.stopPropagation();
        clearTimeout(gifDebounceTimer);
        gifPanel.classList.add('hidden');
      },
    }, '✕');
    const head = h('div', { class: 'gif-panel-head' }, q, closeGifBtn);
    const grid = h('div', { class: 'gif-grid' });
    let gifSeq = 0;
    const load = async () => {
      const mySeq = ++gifSeq;
      grid.replaceChildren(h('div', { class: 'spinner' }));
      try {
        const res = await api(`/api/rave/gifs?${qs({ q: q.value || 'funny' })}`);
        if (mySeq !== gifSeq || gifPanel.classList.contains('hidden')) return;
        const gifs = Array.isArray(res?.gifs) ? res.gifs : [];
        if (!gifs.length) {
          const emptyMsg = res?.error || (q.value.trim() ? `"${q.value.trim()}" için GIF bulunamadı.` : 'GIF bulunamadı veya servis şu an kullanılamıyor.');
          grid.replaceChildren(h('div', { class: 'lobby-empty', style: { gridColumn: '1 / -1', padding: '14px 8px', textAlign: 'center' } }, emptyMsg));
          return;
        }
        grid.replaceChildren(...gifs.map((g) => h('img', {
          src: g.preview || g.url,
          loading: 'lazy',
          alt: g.title || 'gif',
          onerror: (e) => { e.currentTarget.style.display = 'none'; },
          onclick: () => {
            actions.sendChat('', { gif: g.url, ...(activeReply ? { replyTo: activeReply } : {}) });
            clearReply();
            gifPanel.classList.add('hidden');
          },
        })));
      } catch (err) {
        if (mySeq !== gifSeq || gifPanel.classList.contains('hidden')) return;
        const errMsg = humanApiError(err, 'GIFler yüklenemedi, lütfen tekrar deneyin.', 'GIF servisi şu an kullanılamıyor.');
        grid.replaceChildren(h('div', { class: 'lobby-empty', style: { gridColumn: '1 / -1', padding: '14px 8px', textAlign: 'center' } }, errMsg));
      }
    };
    q.addEventListener('input', () => {
      clearTimeout(gifDebounceTimer);
      gifDebounceTimer = setTimeout(() => load(), 300);
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(gifDebounceTimer);
        load();
      }
    });
    gifPanel.replaceChildren(head, grid);
    gifPanel.classList.remove('hidden');
    load();
  }

  function openPollModal() {
    const qIn = h('input', { class: 'input', value: 'Sıradaki ne izleyelim?', placeholder: 'Anket sorusu...' });
    const o1 = h('input', { class: 'input', value: '🎬 Bilim Kurgu / Aksiyon Filmi', placeholder: '1. Seçenek' });
    const o2 = h('input', { class: 'input', value: '😂 Komedi / Eğlence', placeholder: '2. Seçenek' });
    const o3 = h('input', { class: 'input', value: '👻 Korku / Gerilim', placeholder: '3. Seçenek (İsteğe bağlı)' });
    const box = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h('div', { class: 'dim', style: { fontSize: '.82rem' } }, 'Odadaki herkes sohbette tek tıkla oy verebilir:'),
      qIn, o1, o2, o3);
    popup({
      title: '📊 Canlı Oda Anketi Başlat',
      content: box,
      options: [
        {
          label: 'Anketi Başlat',
          primary: true,
          onClick: () => {
            const q = qIn.value.trim();
            const opts = [o1.value.trim(), o2.value.trim(), o3.value.trim()].filter(Boolean);
            if (!q || opts.length < 2) { toast('En az bir soru ve 2 seçenek girin'); return true; }
            actions.createPoll?.(q, opts);
          },
        },
        { label: 'Vazgeç' },
      ],
    });
  }

  function buildPollWidget(pollId) {
    const wrap = h('div', { class: 'chat-poll-card', 'data-poll-id': pollId });
    fillPollWidget(wrap, pollId);
    return wrap;
  }

  function fillPollWidget(wrap, pollId) {
    const poll = (state.mesh?.polls || []).find((p) => p.id === pollId);
    if (!poll) {
      if (wrap.dataset.pollSig !== 'loading') {
        wrap.dataset.pollSig = 'loading';
        wrap.replaceChildren(h('div', { class: 'dim' }, '📊 Anket yükleniyor...'));
      }
      return;
    }
    const mePart = (state.mesh?.participants || []).find((p) => p && p.id && p.id === state.clientId);
    const myName = String(mePart?.name || state.self?.name || 'Misafir').trim();
    const myBase = myName.split('#')[0].trim() || 'Misafir';
    const selfBase = String(state.self?.name || 'Misafir').split('#')[0].trim() || 'Misafir';
    const myCid = String(state.clientId || '').trim();
    const myCidTail = myCid ? myCid.slice(-4) : '';
    const myVoteTags = new Set([
      myCidTail ? `${myBase}#${myCidTail}` : '',
      myCidTail ? `${selfBase}#${myCidTail}` : '',
      myCidTail ? `Misafir#${myCidTail}` : '',
      myCid,
    ].filter(Boolean));
    const isMyVote = (u) => {
      const s = String(u || '').trim();
      if (!s) return false;
      if (myVoteTags.has(s)) return true;
      if (myCidTail && s.endsWith(`#${myCidTail}`)) return true;
      if (!s.includes('#') && (s === myName || s === myBase || s === selfBase)) return true;
      return false;
    };
    const sig = `${myCid}|${myBase}|${selfBase}|${poll.question}|${(poll.options || []).map((o) => `${o.text}:${(o.votes || []).join(',')}`).join(';')}`;
    if (wrap.dataset.pollSig === sig) return;
    wrap.dataset.pollSig = sig;
    const total = (poll.options || []).reduce((acc, o) => acc + (o.votes?.length || 0), 0);
    wrap.replaceChildren(
      h('div', { class: 'chat-poll-q' }, `📊 ${poll.question}`),
      h('div', { class: 'chat-poll-opts' }, ...(poll.options || []).map((opt, idx) => {
        const count = (opt.votes || []).length;
        const pct = total > 0 ? Math.round((count / total) * 100) : 0;
        const voted = (opt.votes || []).some(isMyVote);
        return h('button', {
          type: 'button',
          class: `chat-poll-opt ${voted ? 'voted' : ''}`,
          onclick: () => actions.votePoll?.(poll.id, idx),
        },
          h('div', { class: 'chat-poll-bar', style: { width: `${pct}%` } }),
          h('span', { class: 'chat-poll-txt' }, `${voted ? '✓ ' : ''}${opt.text}`),
          h('span', { class: 'chat-poll-cnt' }, `${count} oy (%${pct})`));
      })),
      h('div', { class: 'chat-poll-foot' }, `Toplam ${total} oy · Oy vermek için seçeneğe tıkla`));
  }

  function renderPolls() {
    list.querySelectorAll('.chat-poll-card').forEach((elNode) => {
      fillPollWidget(elNode, elNode.dataset.pollId);
    });
  }

  const MSG_QUICK_EMOJIS = ['❤️', '😂', '🔥', '👍', '😮'];

  function spawnEmojiFountain(anchorEl, emoji) {
    try {
      const rect = anchorEl?.getBoundingClientRect?.();
      if (!rect || (!rect.width && !rect.height)) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top;
      for (let i = 0; i < 4; i += 1) {
        const sway = `${Math.round((Math.random() - 0.5) * 68)}px`;
        const rise = `${-Math.round(95 + Math.random() * 75)}px`;
        const delay = `${i * 55}ms`;
        const f = h('div', {
          class: 'wl-fountain-emoji',
          style: {
            left: `${Math.round(cx - 12)}px`,
            top: `${Math.round(cy - 10)}px`,
            '--sway': sway,
            '--rise': rise,
            animationDelay: delay,
          },
        }, emoji);
        (document.fullscreenElement || document.webkitFullscreenElement || document.body).appendChild(f);
        setTimeout(() => f.remove(), 1150 + i * 60);
      }
    } catch (_) {}
  }

  function spawnReactionBurst(anchorEl, emoji) {
    try {
      const rect = anchorEl?.getBoundingClientRect?.();
      if (!rect || (!rect.width && !rect.height)) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const count = 7;
      for (let i = 0; i < count; i += 1) {
        const angle = (-Math.PI / 2) + ((i - (count - 1) / 2) * 0.42) + (Math.random() - 0.5) * 0.22;
        const dist = 34 + Math.random() * 34;
        const dx = `${Math.round(Math.cos(angle) * dist)}px`;
        const dy = `${Math.round(Math.sin(angle) * dist - 14)}px`;
        const rot = `${Math.round((Math.random() - 0.5) * 55)}deg`;
        const p = h('div', {
          class: 'emoji-burst-p',
          style: {
            left: `${Math.round(cx - 9)}px`,
            top: `${Math.round(cy - 9)}px`,
            '--dx': dx,
            '--dy': dy,
            '--rot': rot,
          },
        }, emoji);
        (document.fullscreenElement || document.webkitFullscreenElement || document.body).appendChild(p);
        setTimeout(() => p.remove(), 700);
      }
    } catch (e) { /* ignore */ }
  }

  function closeAllMsgActions(rowToClose) {
    list.querySelectorAll('.msg.msg-active').forEach((n) => n.classList.remove('msg-active'));
    if (rowToClose) {
      rowToClose.classList.remove('msg-active');
      rowToClose.classList.add('msg-closing');
      setTimeout(() => rowToClose.classList.remove('msg-closing'), 380);
    }
  }

  const onDocOutsideTap = (e) => {
    if (!e.target?.closest?.('.msg')) {
      list.querySelectorAll('.msg.msg-active').forEach((n) => n.classList.remove('msg-active'));
    }
    if (!e.target?.closest?.('.gif-panel, [aria-label="GIF"], #btn-chat-tool-gif')) {
      gifPanel.classList.add('hidden');
    }
    if (!e.target?.closest?.('.chat-tools-popover, #btn-chat-tools')) {
      closeToolsPopover();
    }
    if (!e.target?.closest?.('.wl-emoji-popover, #btn-chat-emoji, #btn-bar-more-emoji, #btn-chat-tool-sticker, .wl-sticker-file-overlay')) {
      emojiPopover.classList.add('hidden');
      emojiToggleBtn.classList.remove('active');
    }
  };
  document.addEventListener('pointerdown', onDocOutsideTap, { passive: true });

  function fillReactionBadges(wrap, msgId) {
    const msgObj = (state.mesh?.chat || []).find((x) => x.id === msgId);
    const reacts = msgObj?.reactions || {};
    const myName = state.self?.name || 'Misafir';
    const myBase = myName.split('#')[0].trim() || myName.trim();
    const myCidTail = state.clientId ? String(state.clientId).slice(-4) : '';
    const myReactTag = myCidTail ? `${myBase}#${myCidTail}` : '';
    const entries = Object.entries(reacts).filter(([, u]) => Array.isArray(u) && u.length > 0);
    const sig = `${myReactTag || myName}|${entries.map(([em, u]) => `${em}:${u.join(',')}`).join(';')}`;
    if (wrap.dataset.reactSig === sig) return;
    wrap.dataset.reactSig = sig;
    if (!entries.length) {
      wrap.replaceChildren();
      wrap.classList.add('empty');
      return;
    }
    wrap.classList.remove('empty');
    wrap.replaceChildren(...entries.map(([em, users]) => {
      const mine = users.some((u) => (myReactTag
        ? (u === myReactTag || (!String(u).includes('#') && (u === myName || String(u).trim() === myBase)))
        : u === myName));
      return h('button', {
        type: 'button',
        class: `msg-react-pill ${mine ? 'mine' : ''}`,
        title: users.map((u) => String(u).split('#')[0]).join(', '),
        onclick: (e) => {
          e.stopPropagation();
          unlockSfxAudio();
          spawnReactionBurst(e.currentTarget, em);
          closeAllMsgActions(e.currentTarget.closest('.msg'));
          actions.reactMessage?.(msgId, em);
        },
      }, h('span', { class: 'em-ico' }, em), h('span', { class: 'cnt' }, String(users.length)));
    }));
  }

  function renderReactions() {
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
    list.querySelectorAll('.msg-reactions').forEach((node) => {
      fillReactionBadges(node, node.dataset.reactFor);
    });
    if (nearBottom) list.scrollTop = list.scrollHeight;
  }

  function buildQuoteBlock(rep) {
    if (!rep) return null;
    const obj = typeof rep === 'object' ? rep : { id: '', user: 'Mesaj', text: String(rep), color: '#6366f1' };
    if (!obj.user && !obj.text) return null;
    return h('div', {
      class: 'msg-quote',
      style: { '--quote-color': obj.color || '#6366f1' },
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!obj.id) return;
        const safeId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(obj.id)) : String(obj.id).replace(/["\\]/g, '\\$&');
        const target = list.querySelector(`.msg[data-id="${safeId}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.classList.add('msg-highlight');
          setTimeout(() => target.classList.remove('msg-highlight'), 1600);
        }
      },
    },
      h('span', { class: 'msg-quote-user', style: { color: obj.color || '#6366f1' } }, obj.user || 'Alıntı'),
      h('span', { class: 'msg-quote-text' }, maskSpoilerText(obj.text || '')));
  }

  function parseStampToSec(stamp) {
    const parts = String(stamp || '').split(':').map((x) => Number(x));
    if (parts.some((n) => !Number.isFinite(n))) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  function renderRichMessageText(rawText) {
    const text = String(rawText || '');
    if (!text) return [];
    const re = /(\|\|(?:(?!\|\|).){1,400}\|\|)|(https?:\/\/[^\s<>"'`]+)|(\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b)|((?:^|[^\w@çğıöşüÇĞİÖŞÜ])@[a-zA-Z0-9_.\-çğıöşüÇĞİÖŞÜ]{2,32})/g;
    const normSelfHandle = String(state.self?.handle || '').replace(/^@/, '').trim().toLowerCase();
    const normSelfName = String(state.self?.name || '').trim().toLowerCase();
    const out = [];
    let lastIdx = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      if (match.index > lastIdx) {
        out.push(text.slice(lastIdx, match.index));
      }
      if (match[1]) {
        const inner = match[1].slice(2, -2);
        out.push(h('span', {
          class: 'chat-spoiler',
          title: 'Spoiler — görmek için tıkla',
          onclick: (e) => { e.stopPropagation(); e.currentTarget.classList.toggle('revealed'); },
        }, inner));
      } else if (match[2]) {
        const rawUrl = match[2];
        let safeUrl = rawUrl;
        let trailing = '';
        const punctM = rawUrl.match(/([.,!?;:)\]]+)$/);
        if (punctM) {
          safeUrl = rawUrl.slice(0, -punctM[1].length);
          trailing = punctM[1];
        }
        if (/^https?:\/\//i.test(safeUrl) && safeUrl.length > 8) {
          out.push(h('a', {
            class: 'chat-link',
            href: safeUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            onclick: (e) => e.stopPropagation(),
          }, safeUrl));
          if (trailing) out.push(trailing);
        } else {
          out.push(rawUrl);
        }
      } else if (match[3]) {
        const stamp = match[3];
        const sec = parseStampToSec(stamp);
        if (sec !== null) {
          out.push(h('button', {
            type: 'button',
            class: 'chat-ts-badge',
            title: `${stamp} sahnesine git`,
            onclick: (e) => {
              e.stopPropagation();
              window.vortexSeekToTimestamp?.(sec);
            },
          }, `⏱️ ${stamp}`));
        } else {
          out.push(stamp);
        }
      } else if (match[4]) {
        const fullMent = match[4];
        const atPos = fullMent.indexOf('@');
        const prefix = atPos > 0 ? fullMent.slice(0, atPos) : '';
        const mentionTok = fullMent.slice(atPos);
        const mentionKey = mentionTok.slice(1).toLowerCase();
        const isSelfMention = Boolean(
          (normSelfHandle && mentionKey === normSelfHandle)
          || (normSelfName && mentionKey === normSelfName)
        );
        if (prefix) out.push(prefix);
        out.push(h('span', {
          class: `chat-mention${isSelfMention ? ' is-self' : ''}`,
        }, mentionTok));
      }
      lastIdx = re.lastIndex;
    }
    if (lastIdx < text.length) {
      out.push(text.slice(lastIdx));
    }
    return out;
  }

  function buildAudioNoteWidget(m) {
    if (!m?.audioNote) return null;
    const player = buildUniversalAudioNotePlayer(m.audioNote, { h, toast });
    if (player) return player;
    return h('div', { class: 'chat-muted-note', style: { fontSize: '.76rem', color: 'var(--text-3)', fontStyle: 'italic' } }, '(Sesli mesaj süresi doldu)');
  }

  const pinBottomOnMediaLoad = () => {
    if (list.scrollHeight - list.scrollTop - list.clientHeight < 260) {
      list.scrollTop = list.scrollHeight;
    }
  };

  function openChatImageLightbox(src, caption = '', opts = {}) {
    try { _activeLightboxClose?.(); } catch (_) {}
    try { document.getElementById('wl-chat-img-lightbox')?.remove(); } catch (_) {}
    const onKey = (ev) => {
      if (ev.key === 'Escape') closeLb();
    };
    const closeLb = () => {
      if (_activeLightboxClose === closeLb) _activeLightboxClose = null;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    };
    _activeLightboxClose = closeLb;
    const isStk = Boolean(opts?.isSticker || /^data:image\/(?:webp|png|gif);base64,/i.test(src));
    const saveStkBtn = src.startsWith('data:image/')
      ? h('button', {
          type: 'button',
          id: 'wl-lb-save-sticker',
          class: 'wl-lb-btn is-wp-save',
          onclick: async (ev) => {
            ev.stopPropagation();
            if (isStk) {
              const res = await toggleFavoriteSticker(src);
              syncChatStickerFavButtons(src);
              saveStkBtn.textContent = res.favorite ? '★ Favorilerde' : '⭐ Favorilere Ekle';
              toast(res.favorite ? '⭐ Sticker favorilere kaydedildi' : '☆ Favorilerden çıkarıldı');
            } else {
              await saveSticker(src, { favorite: true, pack: 'saved', touchUsed: false });
              syncChatStickerFavButtons(src);
              saveStkBtn.textContent = '★ Sticker Kaydedildi';
              toast('⭐ Sticker olarak kaydedildi');
            }
            if (trayTab === 'stickers' && !emojiPopover.classList.contains('hidden')) renderStickerGrid();
          },
        }, isStk ? (isStickerFavorited(src) ? '★ Favorilerde' : '⭐ Favorilere Ekle') : '🧩 Sticker Yap')
      : null;
    const resendStkBtn = isStk
      ? h('button', {
          type: 'button',
          id: 'wl-lb-resend-sticker',
          class: 'wl-lb-btn',
          onclick: (ev) => {
            ev.stopPropagation();
            actions.sendChat('', { snapshot: src });
            touchStickerUsed(src).catch(() => {});
            closeLb();
          },
        }, '📤 Gönder')
      : null;
    const dlLink = h('a', {
      href: src,
      download: `watchlivo-${isStk ? 'sticker' : 'foto'}-${Date.now()}.${isStk ? 'webp' : 'jpg'}`,
      target: '_blank',
      rel: 'noopener noreferrer',
      class: 'wl-lb-btn',
      onclick: (ev) => ev.stopPropagation(),
    }, 'İndir');
    const closeBtn = h('button', {
      type: 'button',
      class: 'wl-lb-close',
      'aria-label': 'Görseli kapat',
      onclick: (ev) => { ev.stopPropagation(); closeLb(); },
    }, '×');
    const imgEl = h('img', {
      class: 'wl-lb-img',
      src,
      alt: caption || 'Sohbet görseli',
      onclick: (ev) => ev.stopPropagation(),
    });
    const overlay = h('div', {
      id: 'wl-chat-img-lightbox',
      class: 'wl-img-lightbox',
      role: 'dialog',
      'aria-modal': 'true',
      onclick: closeLb,
    },
      h('div', { class: 'wl-lb-top' },
        caption ? h('span', { class: 'wl-lb-cap' }, caption) : h('span', { class: 'wl-lb-cap' }, 'Görsel Önizleme'),
        h('div', { class: 'wl-lb-actions' }, saveStkBtn, resendStkBtn, dlLink, closeBtn)),
      h('div', { class: 'wl-lb-stage' }, imgEl));
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
  }

  function buildSnapshotWidget(m) {
    const snapSrc = String(m?.snapshot || '').trim();
    if (!snapSrc || (!/^data:image\/(?:jpeg|jpg|png|gif|webp);base64,/i.test(snapSrc) && !/^https:\/\//i.test(snapSrc) && !/^\/uploads\//i.test(snapSrc))) return null;
    const isSticker = /^data:image\/(?:webp|png|gif);base64,/i.test(snapSrc);
    const hasTime = m.videoTime !== null && m.videoTime !== undefined && m.videoTime !== '' && Number.isFinite(Number(m.videoTime)) && Number(m.videoTime) >= 0;
    const sec = hasTime ? Math.round(Number(m.videoTime)) : null;
    const authorName = m?.user || m?.author || '';
    const cap = authorName ? `${authorName}${sec !== null ? ` · ${fmtTime(sec)}` : ''}` : '';
    const favSaved = isSticker ? isStickerFavorited(snapSrc) : false;
    const stkFavBtn = isSticker
      ? h('button', {
          type: 'button',
          class: `chat-sticker-fav-btn${favSaved ? ' is-saved' : ''}`,
          'data-stk-id': hashStickerId(snapSrc),
          'data-snap-src': snapSrc,
          'aria-label': 'Stickerı favorilere kaydet',
          title: favSaved ? 'Favorilerden çıkar' : 'Stickerı favorilere kaydet',
          onclick: async (e) => {
            e.stopPropagation();
            const res = await toggleFavoriteSticker(snapSrc);
            syncChatStickerFavButtons(snapSrc);
            toast(res.favorite ? '⭐ Sticker favorilere kaydedildi' : '☆ Favorilerden çıkarıldı');
            if (trayTab === 'stickers' && !emojiPopover.classList.contains('hidden')) renderStickerGrid();
          },
        }, favSaved ? '★' : '☆')
      : null;
    return h('div', {
      class: `chat-snapshot-card is-zoomable${isSticker ? ' is-sticker' : ''}`,
      onclick: (e) => {
        e.stopPropagation();
        openChatImageLightbox(snapSrc, cap, { isSticker });
      },
    },
      h('img', { class: 'chat-snapshot-img', src: snapSrc, alt: isSticker ? 'Sticker' : 'Sohbet fotoğrafı', loading: 'lazy', onload: pinBottomOnMediaLoad }),
      stkFavBtn,
      isSticker ? null : h('span', { class: 'chat-snapshot-zoom-badge', 'aria-hidden': 'true' }, '⤢ Büyüt'),
      sec !== null
        ? h('button', {
            type: 'button',
            class: 'chat-snapshot-time',
            onclick: (e) => {
              e.stopPropagation();
              window.vortexSeekToTimestamp?.(sec);
            },
          }, `▶ ${fmtTime(sec)} Sahnesine Git`)
        : null);
  }

  function formatLocalTime(m) {
    const ts = Number(m?.ts || 0);
    if (ts > 1000000000) {
      try {
        const d = new Date(ts * 1000);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
      } catch (e) { /* ignore */ }
    }
    return m?.time || '';
  }

  function msgNode(m) {
    const dispTime = formatLocalTime(m);
    if (m.system) {
      const txt = String(m.text || '');
      const isJoin = /katıldı/i.test(txt);
      const isLeave = /ayrıldı/i.test(txt);
      const isMedia = /oynatılıyor|başlatıldı|eklendi/i.test(txt);
      const sysKind = (isJoin || isLeave) ? 'presence' : isMedia ? 'media' : 'other';
      const badgeIcon = isJoin ? '🟢' : isLeave ? '🔴' : isMedia ? '🎬' : '✨';
      const displayTxt = txt === 'katıldı' ? 'odaya katıldı' : txt === 'ayrıldı' ? 'odadan ayrıldı' : txt;
      const t = h('div', {
        class: `sysmsg ${isJoin ? 'sysmsg-join' : isLeave ? 'sysmsg-leave' : isMedia ? 'sysmsg-media' : ''}`,
        'data-sys-user': m.user || '',
        'data-sys-kind': sysKind,
        'data-ts': String(m.ts || (Date.now() / 1000)),
      },
        h('span', { class: 'sysmsg-ico' }, badgeIcon),
        m.user ? h('b', { class: 'sysmsg-user' }, m.user) : null,
        m.user ? ' ' : null,
        h('span', { class: 'sysmsg-txt' }, displayTxt),
        dispTime ? h('time', { class: 'sysmsg-time' }, dispTime) : null);
      return t;
    }
    const msgAuthorKey = String(m.cid || m.uid || m.user || '');
    const isCont = Boolean(msgAuthorKey && lastUser === msgAuthorKey && !m.pollId && !m.replyTo && !m.snapshot && !m.audioNote);
    const cont = isCont;
    lastUser = (m.pollId || m.snapshot || m.audioNote) ? null : msgAuthorKey;
    const reactWrap = h('div', { class: 'msg-reactions empty', 'data-react-for': m.id });
    fillReactionBadges(reactWrap, m.id);
    const normHandle = (v) => String(v || '').replace(/^@/, '').trim().toLowerCase();
    const mHandle = normHandle(m.handle);
    const isSelfMsg = Boolean(
      (m.cid && state.clientId && m.cid === state.clientId) ||
      (m.uid && (state.self?.uid || state.self?.id) && m.uid === (state.self?.uid || state.self?.id)) ||
      (!m.cid && !m.uid && m.user && state.self?.name && m.user === state.self.name)
    );
    const isBotMsg = String(m.cid || m.uid || '').startsWith('bot_') || m.cid === 'kinox_bot';
    const canDeleteMsg = Boolean(m.id && !m.system && (isSelfMsg || canClearChat()));
    const copyPayload = String(m.text || m.gif || '').trim();
    let row = null;
    let actIdx = MSG_QUICK_EMOJIS.length;
    const extraMsgBtns = [];
    if (copyPayload) {
      extraMsgBtns.push(h('button', {
        type: 'button',
        class: 'msg-act-btn msg-act-copy',
        style: { '--i': String(++actIdx) },
        title: 'Kopyala',
        'aria-label': 'Kopyala',
        onclick: async (e) => {
          e.stopPropagation();
          e.currentTarget?.blur?.();
          closeAllMsgActions(row);
          try {
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(copyPayload);
            } else {
              const ta = document.createElement('textarea');
              ta.value = copyPayload;
              ta.setAttribute('readonly', '');
              ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
              document.body.appendChild(ta);
              ta.focus();
              ta.select();
              const copied = document.execCommand('copy');
              ta.remove();
              if (!copied) throw new Error('copy_failed');
            }
            toast('📋 Mesaj kopyalandı');
          } catch (_) {
            toast('Mesaj kopyalanamadı');
          }
        },
      }, '📋'));
    }
    if (canDeleteMsg) {
      extraMsgBtns.push(h('button', {
        type: 'button',
        class: 'msg-act-btn msg-act-delete',
        style: { '--i': String(++actIdx) },
        title: 'Sil',
        'aria-label': 'Sil',
        onclick: (e) => {
          e.stopPropagation();
          e.currentTarget?.blur?.();
          closeAllMsgActions(row);
          if (activeReply?.id === m.id) clearReply();
          actions.deleteMsg?.(m.id);
        },
      }, '🗑️'));
    }
    if (!isSelfMsg && !isBotMsg) {
      extraMsgBtns.push(h('button', {
        type: 'button',
        class: 'msg-act-btn msg-act-report',
        style: { '--i': String(++actIdx) },
        title: 'Mesajı şikayet et',
        'aria-label': 'Şikayet',
        onclick: (e) => {
          e.stopPropagation();
          e.currentTarget?.blur?.();
          closeAllMsgActions(row);
          if (typeof window.vortexOpenReportModal === 'function') {
            window.vortexOpenReportModal({
              targetType: 'message',
              targetId: m.id,
              targetLabel: m.user || 'Mesaj',
              targetUid: m.uid || '',
              targetName: m.user || '',
              messageId: m.id,
              reasonContext: String(m.text || m.gif || '').slice(0, 160),
            });
          } else {
            toast('Şikayet penceresi şu an açılamadı');
          }
        },
      }, '🚩'));
    }
    const actionBar = h('div', { class: 'msg-actions' },
      ...MSG_QUICK_EMOJIS.map((em, idx) => h('button', {
        type: 'button',
        class: 'msg-act-emoji',
        style: { '--i': String(idx) },
        title: `İfade bırak: ${em}`,
        onclick: (e) => {
          e.stopPropagation();
          unlockSfxAudio();
          const btn = e.currentTarget;
          spawnReactionBurst(btn, em);
          btn.blur?.();
          closeAllMsgActions(row);
          actions.reactMessage?.(m.id, em);
        },
      }, em)),
      h('button', {
        type: 'button',
        class: 'msg-act-reply',
        style: { '--i': String(MSG_QUICK_EMOJIS.length) },
        title: 'Yanıtla',
        'aria-label': 'Yanıtla',
        onclick: (e) => {
          e.stopPropagation();
          e.currentTarget?.blur?.();
          closeAllMsgActions(row);
          setReplyTo(m);
        },
      }, '↩'),
      h('button', {
        type: 'button',
        class: 'msg-act-reply',
        style: { '--i': String(MSG_QUICK_EMOJIS.length + 1) },
        title: 'Mesajı sabitle',
        'aria-label': 'Mesajı sabitle',
        onclick: (e) => {
          e.stopPropagation();
          e.currentTarget?.blur?.();
          closeAllMsgActions(row);
          pinChatMessage(m);
        },
      }, '📌'),
      h('button', {
        type: 'button',
        class: 'msg-act-reply',
        style: { '--i': String(MSG_QUICK_EMOJIS.length + 2) },
        title: 'Sohbette ara',
        'aria-label': 'Sohbette ara',
        onclick: (e) => {
          e.stopPropagation();
          e.currentTarget?.blur?.();
          closeAllMsgActions(row);
          chatSearchBar.classList.toggle('hidden');
          if (!chatSearchBar.classList.contains('hidden')) chatSearchInput.focus();
        },
      }, '🔍'),
      ...extraMsgBtns);

    const hasStrongMsgIdentity = Boolean(m.uid || mHandle);
    const isAlreadyFriend = (state.social?.friends || []).some((f) =>
      (f.uid && m.uid && f.uid === m.uid) ||
      (normHandle(f.handle) && mHandle && normHandle(f.handle) === mHandle) ||
      (!hasStrongMsgIdentity && !f.uid && !normHandle(f.handle) && f.name && f.name === m.user)
    );
    const incomingFriendReq = (state.social?.requests || []).find((r) =>
      (r.fromUid && m.uid && r.fromUid === m.uid) ||
      (normHandle(r.fromHandle) && mHandle && normHandle(r.fromHandle) === mHandle) ||
      (!hasStrongMsgIdentity && !r.fromUid && !normHandle(r.fromHandle) && r.fromName && r.fromName === m.user)
    );
    const resolveMsgPeer = () => (state.mesh?.participants || []).find((x) =>
      (m.cid && x.id === m.cid) ||
      (m.uid && x.uid && x.uid === m.uid) ||
      (mHandle && normHandle(x.handle) && normHandle(x.handle) === mHandle) ||
      (!m.cid && !m.uid && !mHandle && m.user && x.name === m.user)
    ) || {
      id: m.cid || '',
      uid: m.uid || '',
      name: m.user,
      handle: m.handle || '',
      color: m.color,
      avatarUrl: m.avatarUrl || '',
    };
    const addFriendInlineBtn = (!isSelfMsg && !isBotMsg && !isAlreadyFriend) ? h('button', {
      type: 'button',
      class: 'chat-inline-friend-btn',
      style: { marginLeft: '6px', padding: '1px 6px', fontSize: '.68rem', borderRadius: '999px', border: '1px solid rgba(39,220,200,0.35)', background: 'rgba(39,220,200,0.1)', color: '#5eead4', cursor: 'pointer' },
      title: incomingFriendReq ? `${m.user} arkadaşlık isteğini kabul et` : `${m.user} kişisini arkadaş ekle`,
      onclick: async (ev) => {
        ev.stopPropagation();
        const btn = ev.currentTarget;
        const reqUid = incomingFriendReq?.fromUid || m.uid || '';
        if (incomingFriendReq && reqUid) {
          const r = await updateFriendAction('accept', { requestId: incomingFriendReq.id, targetUid: reqUid });
          if (r?.ok) {
            toast(`🎉 ${m.user} ile artık arkadaşsınız!`);
            if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('vortex_friends_updated'));
            btn.remove();
          }
          return;
        }
        const targetIdent = m.uid || m.handle || m.user || '';
        if (!targetIdent) return;
        const res = await sendFriendRequest(targetIdent, m.uid ? { targetUid: m.uid } : {});
        if (res?.ok) {
          toast(res.mutualAccepted || res.status === 'FRIENDS' ? `🎉 ${m.user} ile artık arkadaşsınız!` : `📩 ${m.user} kişisine arkadaşlık isteği gönderildi`);
          if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('vortex_friends_updated'));
          btn.textContent = (res.mutualAccepted || res.status === 'FRIENDS') ? '✓ Arkadaş' : '⏳ İstekli';
          btn.disabled = true;
        } else {
          toast(res?.error || 'Arkadaşlık isteği gönderilemedi');
        }
      },
    }, incomingFriendReq ? '✓ Onayla' : '+ Arkadaş') : null;

    row = h('div', {
      class: `msg ${cont ? 'cont' : ''}`,
      'data-id': m.id,
      'data-author-key': msgAuthorKey,
      'data-ts': String(m.ts || (Date.now() / 1000)),
      onmouseleave: () => row.classList.remove('msg-closing'),
      ondblclick: (e) => {
        if (e.target.closest('button, a, .chat-voice-note, .chat-poll-card, .msg-quote')) return;
        setReplyTo(m);
      },
      onclick: (e) => {
        if (e.target.closest('button, a, .chat-poll-card, .chat-snapshot-card, .chat-voice-note, .msg-actions, .msg-reactions, .msg-quote')) return;
        const wasOpen = row.classList.contains('msg-active');
        list.querySelectorAll('.msg.msg-active').forEach((n) => n.classList.remove('msg-active'));
        row.classList.remove('msg-closing');
        if (!wasOpen) row.classList.add('msg-active');
      },
    },
      (() => {
        const msgPeer = resolveMsgPeer();
        const msgAv = avatar(msgPeer, 30);
        if (!String(msgPeer.id || '').startsWith('bot_')) {
          msgAv.style.cursor = 'pointer';
          msgAv.title = `${m.user} profilini aç / arkadaş ekle`;
          msgAv.addEventListener('click', (ev) => {
            ev.stopPropagation();
            window.vortexOpenUserProfile?.(msgPeer);
          });
        }
        return msgAv;
      })(),
      h('div', { class: 'msg-body' },
        h('div', { class: 'msg-head-row' },
          h('div', { class: 'msg-name' },
            h('span', {
              style: { color: m.color, cursor: 'pointer' },
              title: `${m.user} profilini aç / arkadaş ekle`,
              onclick: (ev) => {
                ev.stopPropagation();
                window.vortexOpenUserProfile?.(resolveMsgPeer());
              },
            }, m.user),
            addFriendInlineBtn,
            h('time', {}, dispTime)),
          actionBar),
        buildQuoteBlock(m.replyTo),
        m.pollId
          ? buildPollWidget(m.pollId)
          : h('div', { class: 'msg-text' },
              ...renderRichMessageText(m.text || ''),
              buildAudioNoteWidget(m),
              buildSnapshotWidget(m),
              (m.gif && /^https:\/\//i.test(String(m.gif))) ? h('img', { class: 'gif', src: m.gif, alt: 'gif', loading: 'lazy', onload: pinBottomOnMediaLoad }) : null),
        reactWrap));
    let swX = 0;
    let swY = 0;
    row.addEventListener('touchstart', (ev) => {
      const t = ev.touches?.[0];
      if (t) { swX = t.clientX; swY = t.clientY; }
    }, { passive: true });
    row.addEventListener('touchend', (ev) => {
      const t = ev.changedTouches?.[0];
      if (!t || !swX) return;
      const dx = t.clientX - swX;
      const dy = Math.abs(t.clientY - swY);
      swX = 0;
      if (dx > 52 && dy < 28) setReplyTo(m);
    }, { passive: true });
    return row;
  }

  const recentSysMap = new Map();
  function append(m) {
    if (!m || !m.id || rendered.has(m.id)) return;
    const nowSec = Date.now() / 1000;
    const curTs = Number(m.ts || nowSec);
    if (m.system) {
      if (nowSec - curTs > 1800) {
        rendered.add(m.id);
        return;
      }
      const txt = String(m.text || '');
      const isPresence = /katıldı|ayrıldı/i.test(txt);
      const isMedia = /oynatılıyor|başlatıldı|eklendi/i.test(txt);
      if (m.user && isPresence) {
        const normAct = /katıldı/i.test(txt) ? 'join' : 'leave';
        const sysKey = `${m.user}:${normAct}`;
        const prevTs = recentSysMap.get(sysKey) || 0;
        if (prevTs && Math.abs(curTs - prevTs) < 3) {
          rendered.add(m.id);
          return;
        }
        recentSysMap.set(sysKey, curTs);
        const remPresence = Array.from(list.querySelectorAll('.sysmsg[data-sys-kind="presence"]'));
        while (remPresence.length >= 6) {
          remPresence.shift()?.remove();
        }
      } else if (isMedia) {
        list.querySelectorAll('.sysmsg[data-sys-kind="media"]').forEach((node) => node.remove());
      }
    }
    rendered.add(m.id);
    if (m.system) lastUser = null;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    const node = msgNode(m);
    const lastChild = list.lastElementChild;
    const lastTs = lastChild ? Number(lastChild.dataset?.ts || 0) : 0;
    let insertBeforeNode = null;
    if (lastTs > 0 && curTs > 0 && curTs < lastTs - 1) {
      insertBeforeNode = Array.from(list.children).find((ch) => Number(ch.dataset?.ts || 0) > curTs) || null;
    }
    if (!m.system) {
      const prevEl = insertBeforeNode ? insertBeforeNode.previousElementSibling : list.lastElementChild;
      const prevHasSpecial = Boolean(prevEl?.querySelector?.('.chat-poll-card, .chat-voice-note, .chat-snapshot-card'));
      const prevAuthorKey = (prevEl?.classList?.contains('msg') && !prevHasSpecial) ? prevEl.dataset?.authorKey : '';
      const isCont = Boolean(node.dataset?.authorKey && prevAuthorKey === node.dataset.authorKey && !m.pollId && !m.replyTo && !m.snapshot && !m.audioNote);
      node.classList.toggle('cont', isCont);
    }
    if (insertBeforeNode) {
      list.insertBefore(node, insertBeforeNode);
      if (insertBeforeNode.classList?.contains('msg')) {
        const nextKey = insertBeforeNode.dataset?.authorKey || '';
        const curKey = (!m.system && !m.pollId && !m.snapshot && !m.audioNote) ? (node.dataset?.authorKey || '') : '';
        const nextHasSpecial = Boolean(insertBeforeNode.querySelector('.msg-quote, .chat-poll-card, .chat-voice-note, .chat-snapshot-card'));
        insertBeforeNode.classList.toggle('cont', Boolean(curKey && nextKey && curKey === nextKey && !nextHasSpecial));
      }
      const tail = list.lastElementChild;
      if (tail?.classList?.contains('msg')) {
        const tailSpecial = Boolean(tail.querySelector('.chat-poll-card, .chat-voice-note, .chat-snapshot-card'));
        lastUser = tailSpecial ? null : (tail.dataset?.authorKey || null);
      } else {
        lastUser = null;
      }
    } else {
      list.append(node);
    }
    if (chatSearchQuery.trim()) {
      const q = chatSearchQuery.trim().toLowerCase();
      node.style.display = (node.textContent || '').toLowerCase().includes(q) ? '' : 'none';
    }
    while (list.children.length > 150) {
      const first = list.firstElementChild;
      cleanupRemovedChatNode(first);
      first?.remove();
      list.firstElementChild?.classList?.remove('cont');
    }
    if (atBottom) {
      list.scrollTop = list.scrollHeight;
      unseenInList = 0;
      syncNewMsgPill(false, 0);
    } else if (!m.system && hasRenderedInitialChat) {
      unseenInList += 1;
      syncNewMsgPill(true, unseenInList);
    }
    if (!m.system && hasRenderedInitialChat && isChatCollapsed() && (!m.cid || m.cid !== state.clientId)) {
      set({ unseenChat: (state.unseenChat || 0) + 1 });
    }
  }

  function quickRoomBar() {
    const cur = state.mesh?.privacy || 'public';
    const url = inviteUrl();
    const roomTitle = state.mesh?.media?.title || state.mesh?.name || 'Sinema Odası';
    const sender = state.self?.name || 'Arkadaşın';
    const waUrl = `https://wa.me/?text=${encodeURIComponent(`🎬 ${sender} seni Watchlivo'da "${roomTitle}" izlemeye çağırıyor! Katıl: ${url}`)}`;
    let barEl = null;
    barEl = h('div', { class: 'chat-quick-bar', id: 'privacy-card' },
      h('div', { class: 'chat-quick-pills' },
        h('button', { type: 'button', class: 'chat-q-pill primary', onclick: copyInvite, title: 'Davet bağlantısını kopyala' }, h('span', { html: icons.link, style: { display: 'inline-flex', width: '12px', height: '12px' } }), 'Davet Linki'),
        h('button', { type: 'button', class: 'chat-q-pill friend-add-pill', id: 'btn-room-add-friend', onclick: () => { if (typeof window.vortexOpenFriendsModal === 'function') window.vortexOpenFriendsModal(); else { setView('right', 'Friends'); ctx.layout.update(); } }, title: 'Arkadaş Ekle & Arkadaş Listem' }, h('span', { html: icons.addUser, style: { display: 'inline-flex', width: '12px', height: '12px' } }), '+ Arkadaş Ekle'),
        h('a', { class: 'chat-q-pill', href: waUrl, target: '_blank', rel: 'noopener', title: 'WhatsApp ile davet et' }, h('span', { html: icons.share, style: { display: 'inline-flex', width: '12px', height: '12px' } }), 'WhatsApp'),
        h('button', { type: 'button', class: 'chat-q-pill', onclick: () => { setView('right', 'Friends'); ctx.layout.update(); }, title: 'Davet Kartı & QR' }, h('span', { html: icons.qr, style: { display: 'inline-flex', width: '12px', height: '12px' } }), 'QR')),
      h('div', { class: 'chat-access-seg', 'data-active-privacy': cur },
        ...PRIVACY.map(([k, label, ic, desc]) => h('button', {
          type: 'button',
          class: `chat-q-pill privacy-opt ${cur === k ? 'on' : ''}`,
          title: desc,
          'data-privacy': k,
          onclick: () => {
            if (!isHostOnly()) { toast('Bu ayarı yalnızca oda lideri değiştirebilir'); return; }
            actions.hostAction('set_privacy', { privacy: k });
          },
        }, h('span', { html: icons[ic], style: { display: 'flex', width: '12px', height: '12px' } }), h('span', { class: 'priv-opt-lbl' }, cur === k && k === 'friends' ? 'Sadece Arkadaşlar' : label))),
        h('button', {
          type: 'button',
          class: `chat-q-pill mod-opt ${state.mesh?.blockLinks ? 'on' : ''}`,
          'data-mod-opt': 'blockLinks',
          title: 'Misafirlerin sohbete link atmasını engelle',
          onclick: () => {
            if (!isHostOnly()) { toast('Bu ayarı yalnızca oda lideri değiştirebilir'); return; }
            actions.hostAction('set_privacy', { blockLinks: !state.mesh?.blockLinks });
          },
        }, '🔗 Link Engeli'),
        h('button', {
          type: 'button',
          class: `chat-q-pill mod-opt ${state.mesh?.lobbyMode ? 'on' : ''}`,
          'data-mod-opt': 'lobbyMode',
          title: 'Kapı zili onay modu — yeni misafirler onayını bekler',
          onclick: () => {
            if (!isHostOnly()) { toast('Bu ayarı yalnızca oda lideri değiştirebilir'); return; }
            actions.hostAction('set_privacy', { lobbyMode: !state.mesh?.lobbyMode });
          },
        }, '🚪 Kapı Zili')),
      h('div', { class: 'wl-knock-bar hidden', id: 'wl-knock-bar' }),
      h('button', { type: 'button', class: 'chat-q-close', 'aria-label': 'Kapat', onclick: () => { quickAccessZone.classList.add('hidden'); dShareQuickBtn.classList.remove('on'); } }, '✕'));
    return barEl;
  }

  function renderMusicStripItems(items) {
    musicStrip.replaceChildren(...(items || []).slice(0, 14).map((it) => {
      const chip = h('div', {
        class: 'music-sim-chip',
        role: 'button',
        tabindex: '0',
        title: `${it.artist || ''} — ${it.songTitle || it.title} (Klip Oynat)`,
        onclick: async () => {
          toast(`🎵 Klip Açılıyor: ${it.artist ? it.artist + ' — ' : ''}${it.songTitle || it.title}`);
          const resolved = await resolveMusicItem(it);
          if (resolved) actions.pickMedia(resolved);
        },
      },
        h('img', { src: it.poster || it.thumbnail || '/static/watchlivo-poster.svg', alt: '', onerror: (e) => { e.target.src = '/static/watchlivo-poster.svg'; } }),
        h('div', { class: 'music-sim-meta' },
          h('span', { class: 'music-sim-song' }, it.songTitle || it.title),
          h('span', { class: 'music-sim-artist' }, it.artist || 'Sanatçı')),
        h('button', {
          type: 'button',
          class: 'music-sim-add',
          title: 'Sıraya Ekle',
          onclick: async (e) => {
            e.stopPropagation();
            const resolved = await resolveMusicItem(it);
            if (resolved) actions.queueMusic?.(resolved);
          },
        }, '+'));
      return chip;
    }));
  }

  function syncMusicSimilarUi(force = false) {
    const curMedia = state.mesh?.media;
    const isMusicActive = Boolean(
      curMedia?.isMusic ||
      ['music', 'ytmusic', 'spotify', 'deezer', 'applemusic', 'soundcloud'].includes(curMedia?.catalogProvider || curMedia?.provider),
    );
    musicSimilarBar.classList.toggle('hidden', !isMusicActive);
    if (!isMusicActive) return;
    btnTabSimilar.classList.toggle('active', musicTab === 'similar');
    btnTabRecent.classList.toggle('active', musicTab === 'recent');
    const recentList = getMusicHistory();
    const seedArtist = (curMedia?.isMusic && curMedia?.artist) ? curMedia.artist : (recentList[0]?.artist || '');
    const seedTitle = (curMedia?.isMusic && curMedia?.songTitle) ? curMedia.songTitle : (recentList[0]?.songTitle || curMedia?.title || '');
    const titleEl = musicSimilarBar.querySelector('#music-similar-title');
    if (titleEl) {
      titleEl.textContent = musicTab === 'recent' ? '🕘 Son Çalınanlar' : (seedArtist ? `🎵 Diğer Müzikler (${seedArtist} Mix)` : '🎵 Diğer Müzikler');
    }
    if (musicTab === 'recent') {
      renderMusicStripItems(recentList);
      return;
    }
    if (Array.isArray(curMedia?.similar) && curMedia.similar.length) {
      cachedSimTracks = curMedia.similar;
      window.__kinoxCachedSimilar = cachedSimTracks;
    }
    const sig = `${seedArtist}|${seedTitle}|${musicTab}`;
    if (!force && sig === lastSimKey && musicStrip.children.length > 0) return;
    lastSimKey = sig;
    if (cachedSimTracks.length && curMedia?.artist === seedArtist) {
      renderMusicStripItems(cachedSimTracks);
      return;
    }
    api(`/api/rave/music-similar?${qs({ artist: seedArtist, title: seedTitle })}`, { timeout: 8000 })
      .then((res) => {
        if (res?.items?.length) {
          cachedSimTracks = res.items;
          window.__kinoxCachedSimilar = cachedSimTracks;
          if (musicTab === 'similar') renderMusicStripItems(cachedSimTracks);
        } else if (musicTab === 'similar') {
          renderMusicStripItems(recentList);
        }
      })
      .catch(() => { if (musicTab === 'similar') renderMusicStripItems(recentList); });
  }

  function cleanupRemovedChatNode(node) {
    if (!node) return;
    if (typeof node._cleanupVoiceNote === 'function') {
      try { node._cleanupVoiceNote(); } catch (_) {}
    }
    node.querySelectorAll?.('.chat-voice-note').forEach((vn) => {
      if (typeof vn._cleanupVoiceNote === 'function') {
        try { vn._cleanupVoiceNote(); } catch (_) {}
      }
    });
  }

  function clear() {
    rendered.clear();
    recentSysMap.clear();
    lastUser = null;
    unseenInList = 0;
    syncNewMsgPill(false, 0);
    clearReply();
    list.querySelectorAll('.msg, .sysmsg, .chat-msg, .chat-sys, .chat-poll-card').forEach((n) => {
      cleanupRemovedChatNode(n);
      n.remove();
    });
  }

  let maxPortraitH = (typeof window !== 'undefined' && window.innerHeight >= window.innerWidth) ? window.innerHeight : 0;
  let maxLandscapeH = (typeof window !== 'undefined' && window.innerWidth > window.innerHeight) ? window.innerHeight : 0;
  let preKbPortrait = typeof window !== 'undefined' ? (window.innerHeight >= window.innerWidth) : true;
  let preKbW = typeof window !== 'undefined' ? (window.innerWidth || 0) : 0;
  let destroyed = false;
  const onVisualViewportResize = () => {
    if (destroyed) return;
    const rawW = window.innerWidth || document.documentElement.clientWidth || 0;
    const rawH = window.innerHeight || document.documentElement.clientHeight || 0;
    const vv = window.visualViewport;
    const vvH = vv ? vv.height : rawH;
    const activeEl = document.activeElement;
    const isInputTag = Boolean(activeEl && /^(INPUT|TEXTAREA)$/i.test(activeEl.tagName) && activeEl.type !== 'range' && activeEl.type !== 'checkbox' && activeEl.type !== 'radio' && activeEl.type !== 'file');
    const isChatFocused = Boolean(activeEl && (activeEl === input || (el.contains(activeEl) && isInputTag)));
    const isRoomOrPopupInput = Boolean(isChatFocused || (isInputTag && activeEl.closest?.('#mesh-root, #popup-root')));
    const kbWasOpen = document.body.classList.contains('kb-open');
    const screenOrient = typeof screen !== 'undefined' ? String(screen.orientation?.type || '') : '';
    const flippedToLandscape = preKbPortrait && rawW > rawH * 1.08 && (screenOrient.startsWith('landscape') || (preKbW > 0 && rawW > preKbW * 1.25));
    const flippedToPortrait = !preKbPortrait && rawH >= rawW && (screenOrient.startsWith('portrait') || (preKbW > 0 && rawW < preKbW * 0.8));
    if (flippedToLandscape) {
      preKbPortrait = false;
      preKbW = rawW;
    } else if (flippedToPortrait) {
      preKbPortrait = true;
      preKbW = rawW;
    }
    const physicalPortrait = (kbWasOpen || isRoomOrPopupInput)
      ? preKbPortrait
      : ((rawW > 0 && rawH > 0) ? (rawH >= rawW) : preKbPortrait);
    if (!isRoomOrPopupInput && !kbWasOpen) {
      preKbPortrait = physicalPortrait;
      if (rawW > 0) preKbW = rawW;
    }
    const isLandscape = !physicalPortrait && (rawW > rawH * 1.08);
    if (!isRoomOrPopupInput) {
      if (isLandscape) maxLandscapeH = Math.max(maxLandscapeH, rawH, vvH || 0);
      else maxPortraitH = Math.max(maxPortraitH, rawH, vvH || 0);
    }
    const baseH = isLandscape
      ? Math.max(maxLandscapeH, Math.min(rawW, rawH))
      : Math.max(maxPortraitH, rawH, vvH || 0);
    const shrinkDetected = Boolean(isRoomOrPopupInput && ((vv && (baseH - vvH > 75)) || (baseH - rawH > 75)));
    const inFocusGrace = Boolean(isChatFocused && isVirtualKbDevice() && lastInputFocusAt && (Date.now() - lastInputFocusAt < 650));
    const kbOpen = Boolean(shrinkDetected || inFocusGrace);
    const kbChatSticky = Boolean(isChatFocused && isVirtualKbDevice());
    if (window.scrollY > 0 || document.documentElement.scrollTop > 0 || document.body.scrollTop > 0) {
      try { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; } catch (e) { /* ignore */ }
    }
    if (kbOpen) {
      const effH = Math.max(120, Math.round(vv ? Math.min(rawH, vvH) : rawH));
      const maxSafeTop = Math.max(0, rawH - effH);
      const rawVvTop = vv ? Math.max(0, Math.round(vv.offsetTop || 0)) : 0;
      const vvTop = Math.min(maxSafeTop, rawVvTop);
      document.documentElement.style.setProperty('--vvh', `${effH}px`);
      document.documentElement.style.setProperty('--vv-top', `${vvTop}px`);
      if (rawVvTop > 0 && !destroyed) {
        requestAnimationFrame(() => {
          if (destroyed || !document.body.classList.contains('kb-open')) return;
          const v2 = window.visualViewport;
          const curRawH = window.innerHeight || document.documentElement.clientHeight || rawH;
          const curEffH = Math.max(120, Math.round(v2 ? Math.min(curRawH, v2.height) : curRawH));
          const settledTop = v2 ? Math.max(0, Math.min(Math.max(0, curRawH - curEffH), Math.round(v2.offsetTop || 0))) : 0;
          document.documentElement.style.setProperty('--vvh', `${curEffH}px`);
          document.documentElement.style.setProperty('--vv-top', `${settledTop}px`);
        });
      }
    } else {
      document.documentElement.style.setProperty('--vvh', '100dvh');
      document.documentElement.style.setProperty('--vv-top', '0px');
    }
    document.body.classList.toggle('kb-open', kbOpen);
    document.body.classList.toggle('kb-chat-focus', Boolean((kbOpen && isChatFocused) || kbChatSticky));
    document.body.classList.toggle('kb-portrait', Boolean((kbOpen || kbChatSticky) && physicalPortrait));
    window.__wlSyncViewport?.();
    if ((kbOpen || kbChatSticky) && isChatFocused) {
      list.scrollTop = list.scrollHeight;
    }
  };
  const onWindowOrientationOrResize = () => {
    onVisualViewportResize();
    [60, 200, 500].forEach((ms) => setTimeout(onVisualViewportResize, ms));
  };
  window.addEventListener('resize', onWindowOrientationOrResize);
  window.addEventListener('orientationchange', onWindowOrientationOrResize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onVisualViewportResize);
    window.visualViewport.addEventListener('scroll', onVisualViewportResize);
  }
  onVisualViewportResize();

  let typingTimer = null;
  setTimeout(() => { if (!destroyed) { syncVoiceUi(); syncMusicSimilarUi(true); } }, 0);
  return {
    el,
    append,
    clear,
    msgDeleted(deletedId) {
      if (deletedId && activeReply?.id === String(deletedId)) clearReply();
    },
    renderPolls,
    renderReactions,
    syncVoiceUi,
    update() {
      if (ctx.voice && !ctx.voice.onStateChange) {
        ctx.voice.onStateChange = () => syncVoiceUi();
      }
      syncVoiceUi();
      syncMusicSimilarUi();
      const nowSec = Date.now() / 1000;
      list.querySelectorAll('.sysmsg').forEach((node) => {
        const ts = Number(node.dataset.ts || 0);
        if (ts > 0 && nowSec - ts > 1800) node.remove();
      });
      const chatArr = state.mesh?.chat || [];
      const activeIds = new Set(chatArr.map((x) => x?.id).filter(Boolean));
      if (activeReply?.id && !activeIds.has(activeReply.id)) {
        clearReply();
      }
      let removedAny = false;
      list.querySelectorAll('.msg[data-id]').forEach((node) => {
        const nid = node.dataset.id;
        if (nid && !activeIds.has(nid)) {
          cleanupRemovedChatNode(node);
          node.remove();
          rendered.delete(nid);
          removedAny = true;
        }
      });
      if (removedAny) {
        let prevKey = null;
        list.querySelectorAll('.msg').forEach((node) => {
          const k = node.dataset.authorKey || '';
          const hasSpecial = Boolean(node.querySelector('.msg-quote, .chat-poll-card, .chat-voice-note, .chat-snapshot-card'));
          const isC = Boolean(k && prevKey === k && !hasSpecial);
          node.classList.toggle('cont', isC);
          prevKey = hasSpecial ? null : k;
        });
        lastUser = prevKey;
      }
      for (const m of chatArr) append(m);
      if (state.mesh && 'pinnedMessage' in state.mesh) {
        applyPinnedTextUi(state.mesh.pinnedMessage || '');
      }
      hasRenderedInitialChat = true;
      if (!isChatCollapsed() && (state.unseenChat || 0) > 0 && (list.scrollHeight - list.scrollTop - list.clientHeight < 60)) {
        set({ unseenChat: 0 });
      }
      renderPolls();
      renderReactions();
      if (!onboarding && state.mesh) {
        onboarding = true;
        quickAccessZone.replaceChildren(quickRoomBar());
      }
      const card = el.querySelector('#privacy-card');
      if (card) {
        const cur = state.mesh?.privacy || 'public';
        const segEl = card.querySelector('.chat-access-seg');
        if (segEl) segEl.dataset.activePrivacy = cur;
        card.querySelectorAll('.privacy-opt').forEach((btn) => {
          const isOn = btn.dataset.privacy === cur;
          btn.classList.toggle('on', isOn);
          const lbl = btn.querySelector('.priv-opt-lbl');
          if (lbl && btn.dataset.privacy === 'friends') {
            lbl.textContent = isOn ? 'Sadece Arkadaşlar' : 'Arkadaşlar';
          }
        });
        card.querySelectorAll('.mod-opt').forEach((btn) => {
          const key = btn.dataset.modOpt;
          if (key === 'blockLinks') btn.classList.toggle('on', Boolean(state.mesh?.blockLinks));
          if (key === 'lobbyMode') btn.classList.toggle('on', Boolean(state.mesh?.lobbyMode));
        });
        const knockBar = card.querySelector('#wl-knock-bar');
        if (knockBar) {
          const knocks = Array.isArray(state.mesh?.pendingKnocks) ? state.mesh.pendingKnocks : [];
          if (knocks.length > 0 && (isHostOnly() || (state.mesh?.co_hosts || []).includes(state.clientId))) {
            knockBar.classList.remove('hidden');
            quickAccessZone.classList.remove('hidden');
            knockBar.replaceChildren(
              h('div', { style: { fontSize: '.74rem', fontWeight: '700', color: '#fbbf24', marginBottom: '4px' } }, `🚪 Kapı Zili (${knocks.length})`),
              ...knocks.map((k) => h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', padding: '4px 6px', borderRadius: '8px', background: 'rgba(255,255,255,.06)', marginBottom: '3px', fontSize: '.76rem' } },
                h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${k.username || 'Misafir'} girmek istiyor`),
                h('span', { style: { display: 'flex', gap: '4px', flexShrink: '0' } },
                  h('button', { type: 'button', class: 'btn primary sm', style: { padding: '2px 8px', fontSize: '.72rem' }, onclick: () => actions.hostAction('approve_knock', { targetId: k.cid }) }, '✓ Onayla'),
                  h('button', { type: 'button', class: 'btn sm', style: { padding: '2px 8px', fontSize: '.72rem' }, onclick: () => actions.hostAction('reject_knock', { targetId: k.cid }) }, '✕'))))
            );
          } else {
            knockBar.classList.add('hidden');
            knockBar.replaceChildren();
          }
        }
      }
    },
    showOnboarding() {
      if (onboarding) return;
      onboarding = true;
      quickAccessZone.replaceChildren(quickRoomBar());
    },
    showTyping(user) {
      if (!user || user === state.self?.name) return;
      typing.textContent = `${user} yazıyor…`;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { typing.textContent = ''; }, 2500);
    },
    setMicLevel(lvl) {
      const n = Math.max(0, Math.min(1, Number(lvl || 0)));
      const spk = n > 0.08;
      const lvlStr = n.toFixed(2);
      if (dMicPill._lastSpk !== spk) {
        dMicPill._lastSpk = spk;
        dMicPill.classList.toggle('speaking', spk);
        dHeadMicBtn.classList.toggle('speaking', spk);
      }
      if (dMicPill._lastLvl !== lvlStr) {
        dMicPill._lastLvl = lvlStr;
        dMicPill.style.setProperty('--mic-lvl', lvlStr);
        dHeadMicBtn.style.setProperty('--mic-lvl', lvlStr);
      }
    },
    destroy() {
      destroyed = true;
      try { listResizeObserver?.disconnect(); } catch (_) {}
      listResizeObserver = null;
      clearTimeout(gifDebounceTimer);
      clearTimeout(_pickerCancelTimer);
      _pickerCancelTimer = null;
      if (_onPickerFocusReturn) {
        window.removeEventListener('focus', _onPickerFocusReturn);
        _onPickerFocusReturn = null;
      }
      try { photoFileInput?.remove?.(); } catch (_) {}
      try { _activeLightboxClose?.(); } catch (_) {}
      _activeLightboxClose = null;
      stopVoiceRecorder(false);
      if (typeof window !== 'undefined') {
        window.__vortexCancelChatVoiceRec = null;
        window.__wlGalleryPickerActive = false;
      }
      stopActiveVoiceNoteGlobal();
      clearTimeout(typingTimer);
      document.body.classList.remove('kb-open', 'kb-chat-focus', 'kb-portrait');
      document.documentElement.style.setProperty('--vvh', '100dvh');
      document.documentElement.style.setProperty('--vv-top', '0px');
      document.removeEventListener('pointerdown', onDocOutsideTap);
      window.removeEventListener('resize', onWindowOrientationOrResize);
      window.removeEventListener('orientationchange', onWindowOrientationOrResize);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', onVisualViewportResize);
        window.visualViewport.removeEventListener('scroll', onVisualViewportResize);
      }
    },
  };
}
