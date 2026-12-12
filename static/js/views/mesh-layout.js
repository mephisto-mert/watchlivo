// Mesh layout: NavBar (Taverns/Hyperbeam Studio Header) + MeshLayout grid + side-panel switching.
import { h, icons, popup, confirmPopup, openThemeModal } from '../ui.js?v=20261211_v355';
import { state, set, subscribe, setView, canSelectVideo, isHostOnly } from '../store.js?v=20261211_v355';
import { profileSetup } from '../profile.js?v=20261211_v355';
import { navIcon, logo } from './home.js?v=20261211_v355';
import { createSelection } from './selection.js?v=20261211_v355';
import { buildControls } from './controls.js?v=20261211_v355';
import { buildChat } from './chat.js?v=20261211_v355';
import { PANELS } from './panels.js?v=20261211_v355';

const PRIVACY_META = {
  public: ['🌐', 'Herkese Açık'],
  friends: ['👥', 'Sadece Arkadaşlar'],
  private: ['🔒', 'Gizli Oda'],
  hidden: ['🔒', 'Gizli Oda'],
};
const PANEL_TITLE = { Search: 'Video Ara', MeshList: 'Odalar', Settings: 'Oda Ayarları', Vote: 'Oylama ve Sıra', Friends: 'Davet & Arkadaşlar', Globe: 'Harita', Participants: 'Katılımcılar' };

export function buildLayout(app, ctx) {
  const { actions } = ctx;
  const nav = h('nav', { class: 'navbar' });
  const leftPanel = h('aside', { class: 'panel-side panel-left', 'aria-label': 'Sol panel' });
  const rightPanel = h('aside', { class: 'panel-side panel-right', 'aria-label': 'Sağ panel' });
  ctx.host.container.className = 'player-host';
  const frame = h('div', { class: 'video-frame', id: 'video-frame' }, ctx.host.container);

  let theaterMode = false;
  let controls = null;
  let chat = null;
  const handle = h('div', {
    class: 'resize-handle',
    title: 'Sürükleyerek boyutlandır',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': 'Sohbet paneli boyutlandırıcı',
  });
  const chatPanel = h('div', { class: 'panel-chat' });
  const videoChat = h('div', { class: 'video-chat' }, h('div', { class: 'panel-video' }, frame), handle, chatPanel);
  const layout = h('div', { class: 'mesh-layout' }, leftPanel, h('div'), videoChat, h('div'), rightPanel);

  function toggleTheaterMode(force) {
    theaterMode = typeof force === 'boolean' ? force : !theaterMode;
    videoChat.classList.toggle('no-chat', theaterMode);
    document.body.classList.toggle('theater-mode', theaterMode);
    set({ chatVisible: !theaterMode, ...(!theaterMode ? { unseenChat: 0 } : {}) });
    lastNavSig = '';
    renderNav();
    controls?.update?.();
    return theaterMode;
  }
  ctx.toggleTheaterMode = toggleTheaterMode;
  ctx.isTheaterMode = () => theaterMode;

  app.replaceChildren(nav, h('main', { class: 'mesh' }, layout));
  controls = buildControls(frame, ctx);
  chat = buildChat(ctx);
  chatPanel.appendChild(chat.el);
  const cleanupResize = initResize(handle, chatPanel);

  let leftKey = '', rightKey = '';
  let leftInst = null, rightInst = null;
  let selection = null;

  function panelContent(name, side) {
    if (name === 'Search') {
      selection?.destroy?.();
      selection = createSelection({ compact: true, onPick: async (m) => actions.pickMedia(m) });
      selection.render();
      return { el: selection, destroy: () => selection?.destroy?.() };
    }
    const factory = PANELS[name];
    return factory ? factory(ctx) : { el: h('div', { class: 'lobby-empty' }, 'Yakında') };
  }

  const LEFT_TABS = [['Search', 'searchVideo', 'Platformlar'], ['MeshList', 'rooms', 'Odalar'], ['Settings', 'settings', 'Ayarlar']];
  const RIGHT_TABS = [['Vote', 'vote', 'Sıra'], ['Participants', 'users', 'Kişiler'], ['Friends', 'addUser', 'Davet'], ['Globe', 'map', 'Bölge']];

  function mountPanel(side, name) {
    const host = side === 'left' ? leftPanel : rightPanel;
    if (name === 'Collapsed') { host.replaceChildren(); return null; }
    const inst = panelContent(name, side);
    const tabs = side === 'left' ? LEFT_TABS : RIGHT_TABS;
    const tabBar = h('div', { class: 'drawer-tabs' }, tabs.map(([k, ic, lbl]) =>
      h('button', {
        type: 'button',
        class: `drawer-tab ${name === k ? 'on' : ''}`,
        onclick: () => { if (name !== k) { setView(side, k); update(); } },
      }, h('span', { html: icons[ic], style: { display: 'inline-flex' } }), h('span', {}, lbl))));
    host.replaceChildren(
      h('div', { class: 'panel-head' }, h('h3', {}, PANEL_TITLE[name] || name),
        h('button', { class: 'panel-close', 'aria-label': 'Kapat', html: icons.close, onclick: () => { setView(side, name); update(); } })),
      tabBar,
      h('div', { class: 'panel-body' }, inst.el));
    return inst;
  }

  function roomActionBtn(iconName, labelText, tip, onClick, { selected = false, disabled = false, badge = 0, variant = '', id } = {}) {
    return h('button', {
      type: 'button',
      class: `nav-icon room-nav-pill ${variant} ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}`.trim(),
      'data-tip': tip,
      'aria-label': tip,
      id,
      onclick: onClick,
    },
      h('span', { class: 'room-nav-ico', html: icons[iconName], style: { display: 'inline-flex' } }),
      labelText ? h('span', { class: 'room-nav-lbl' }, labelText) : null,
      badge > 0 ? h('span', { class: 'badge' }, badge > 9999 ? '9.9K+' : badge) : null);
  }

  let lastNavSig = '';
  function renderNav() {
    const m = state.mesh;
    const L = state.view.left, R = state.view.right;
    const voteCount = (m?.queue || []).length;
    const people = Number((Array.isArray(m?.participants) && m.participants.length) ? m.participants.length : (m?.participantCount || m?.count)) || 1;
    const selDisabled = !canSelectVideo();
    const isCreatorOrHost = Boolean(m && !m.curated && isHostOnly());
    const mediaTitle = m?.media?.title || '';
    const unseenChat = theaterMode ? Math.max(0, Number(state.unseenChat || 0)) : 0;
    const navSig = `${L}|${R}|${voteCount}|${people}|${selDisabled}|${isCreatorOrHost}|${m?.name || ''}|${m?.privacy || ''}|${state.connection}|${theaterMode}|${unseenChat}|${mediaTitle}`;
    if (navSig === lastNavSig) return;
    lastNavSig = navSig;
    const openSide = (side, tab) => {
      if (typeof window !== 'undefined' && window.innerWidth <= 1180) {
        const opp = side === 'left' ? 'right' : 'left';
        if (state.view[opp] !== 'Collapsed') setView(opp, state.view[opp]);
      }
      setView(side, tab);
      update();
    };
    nav.replaceChildren(
      h('div', { class: 'navbar-left' },
        roomActionBtn(
          'close',
          isCreatorOrHost ? 'Odayı Kapat' : 'Ayrıl',
          isCreatorOrHost ? 'Odayı Kapat ve Herkesi Çıkar' : 'Odadan Ayrıl',
          async () => {
            if (isCreatorOrHost && !m?.curated) {
              popup({
                title: 'Odadan Ayrıl veya Kapat',
                message: people > 1
                  ? `Odada şu an ${people} kişi var. Sadece kendiniz ayrılıp odayı diğer izleyicilere devredebilir veya odayı herkes için kapatabilirsiniz.`
                  : 'Odadan geçici olarak ayrılıp kaldığınız dakikayı koruyabilir veya odayı tamamen kapatabilirsiniz.',
                options: [
                  { label: people > 1 ? 'Sadece Ben Ayrıl (Oda Açık Kalsın)' : 'Sadece Ayrıl (Kaldığım Yer Korunsun)', primary: true, onClick: () => actions.leave(false) },
                  { label: people > 1 ? 'Odayı Herkes İçin Kapat' : 'Odayı Tamamen Kapat', danger: true, onClick: () => actions.leave(true) },
                  { label: 'Kal' },
                ],
              });
              return;
            }
            if (await confirmPopup('Odadan ayrılmak istediğinize emin misiniz?', 'Ayrıl', 'Kal')) actions.leave(false);
          },
          { variant: 'leave-pill', id: 'nav-leave-room' }
        ),
        roomActionBtn('searchVideo', 'İçerik Seç', 'Video & Katalog Ara', () => {
          if (selDisabled) { popup({ message: "Oynatma ayarı 'Liderin Seçimi'. Yalnızca lider video seçebilir.", options: [{ label: 'Tamam' }] }); return; }
          openSide('left', 'Search');
        }, { selected: L === 'Search', disabled: selDisabled, variant: 'primary-pill', id: 'nav-search-video' }),
        roomActionBtn('minimize', 'Küçült', 'Odayı Küçült & Gezin', () => window.vortexMinimizeRoom?.(), { id: 'nav-minimize-room' })),
      h('div', { class: 'navbar-center' },
        h('div', { class: 'room-brand-capsule' },
          logo(),
          h('span', { class: 'room-header-sep' }),
          m ? (() => {
            const hasCustomRoomName = Boolean(m.customName && m.name && !/^Watchlivo (Sinema )?Odası$/i.test(String(m.name).trim()));
            const activeRoomTitle = (!m.curated && !hasCustomRoomName && m.media?.title && !/içerik seçilmedi|medya seçilmedi|hazır/i.test(String(m.media.title)))
              ? String(m.media.title).trim()
              : (m.name || 'Watchlivo Odası');
            return h('span', { class: 'mesh-title', id: 'room-header-title', title: `${activeRoomTitle} (#${String(m.id || '').split('-').pop()})` },
              activeRoomTitle,
              !m.curated && m.id ? h('span', { class: 'mesh-title-code', style: { opacity: '0.55', fontSize: '11px', marginLeft: '5px', fontWeight: '600' } }, `#${String(m.id).split('-').pop()}`) : null
            );
          })() : null,
          m ? (() => {
            const [pIco, pTxt] = PRIVACY_META[m.privacy] || PRIVACY_META.public;
            return h('span', {
              class: `privacy-chip is-${m.privacy || 'public'} ${L === 'Settings' ? 'selected' : ''}`.trim(),
              'data-privacy': m.privacy || 'public',
              title: `${pTxt} — Oda gizliliği ve oda ayarlarını aç`,
              'aria-label': `${pTxt} — Oda ayarlarını aç`,
              onclick: () => openSide('left', 'Settings'),
            },
              h('span', { class: 'priv-ico' }, pIco),
              h('span', { class: 'priv-txt' }, ` ${pTxt} ▾`));
          })() : null,
          (!m && state.connection !== 'online') || state.connection === 'denied'
            ? h('span', { class: 'privacy-chip conn-chip', style: { borderColor: '#f59e0b' } }, state.connection === 'denied' ? 'Erişim yok' : 'Bağlanıyor…')
            : null)),
      h('div', { class: 'navbar-right' },
        roomActionBtn('vote', 'Sıra', 'Sıra ve Oylama', () => openSide('right', 'Vote'), { selected: R === 'Vote', badge: voteCount, id: 'nav-vote' }),
        roomActionBtn('addUser', 'Davet Et', 'Arkadaş Davet Et', () => openSide('right', 'Friends'), { selected: R === 'Friends', variant: 'invite-pill', id: 'nav-invite' }),
        roomActionBtn('users', 'Kişiler', 'Katılımcılar', () => openSide('right', 'Participants'), { selected: R === 'Participants', badge: people, id: 'nav-participants' }),
        roomActionBtn('friends', 'Profil', 'Profilim & Gizlilik Ayarları', () => {
          profileSetup({ current: state.self, initialTab: 'account', dismissable: true, onDone: (p) => { if (p) set({ self: p }); } });
        }, { id: 'nav-profile-btn' }),
        theaterMode
          ? roomActionBtn('panelRightOpen', 'Sohbeti Aç', 'Sohbet Panelini Aç (T)', () => toggleTheaterMode(false), { selected: true, badge: unseenChat, id: 'nav-toggle-chat' })
          : roomActionBtn('panelRightClose', 'Sinema', 'Sohbeti Gizle / Sinema Modu (T)', () => toggleTheaterMode(true), { selected: false, id: 'nav-toggle-chat' })));
  }

  function update() {
    const L = state.view.left, R = state.view.right;
    layout.classList.toggle('has-left', L !== 'Collapsed');
    layout.classList.toggle('has-right', R !== 'Collapsed');
    if (L !== leftKey) { leftInst?.destroy?.(); leftKey = L; leftInst = mountPanel('left', L); }
    if (R !== rightKey) { rightInst?.destroy?.(); rightKey = R; rightInst = mountPanel('right', R); }
    leftInst?.update?.();
    rightInst?.update?.();
    renderNav();
    controls.update();
    chat.update();
  }

  if (ctx.isNew) chat.showOnboarding();
  renderNav();
  controls.update();

  let prevUnseen = Number(state.unseenChat || 0);
  let prevViewSig = `${state.view?.left || 'Collapsed'}|${state.view?.right || 'Collapsed'}`;
  const unsubLayout = subscribe((st) => {
    if (!layout.isConnected) return;
    const nextUnseen = Number(st.unseenChat || 0);
    const nextViewSig = `${st.view?.left || 'Collapsed'}|${st.view?.right || 'Collapsed'}`;
    if (nextViewSig !== prevViewSig) {
      prevViewSig = nextViewSig;
      prevUnseen = nextUnseen;
      update();
      return;
    }
    if (nextUnseen !== prevUnseen) {
      prevUnseen = nextUnseen;
      renderNav();
    }
  });

  return {
    update,
    toggleTheaterMode,
    chatAppended: (msg) => chat.append(msg),
    msgDeleted: (msgId) => chat.msgDeleted?.(msgId),
    clearChatDom: () => chat.clear?.(),
    pollsUpdated: () => chat.renderPolls?.(),
    reactionsUpdated: () => chat.renderReactions?.(),
    danmaku: (msg) => controls.danmaku?.(msg),
    showTyping: (u) => chat.showTyping(u),
    setMicLevel: (lvl) => chat.setMicLevel?.(lvl),
    floatEmoji: (e, user) => controls.floatEmoji(e, user),
    showBreakSentOverlay: () => controls.showBreakSentOverlay?.(),
    showBreakRequestBanner: (u) => controls.showBreakRequestBanner?.(u),
    syncStatus: (s) => controls.syncStatus(s),
    playerEvent: (ev, arg) => controls.playerEvent(ev, arg),
    showUnmute: (b) => controls.showUnmute(b),
    destroy: () => {
      document.body.classList.remove('theater-mode');
      try { unsubLayout?.(); } catch (_) {}
      try { cleanupResize?.(); } catch (_) {}
      try { controls.destroy?.(); } catch (_) {}
      try { chat.destroy?.(); } catch (_) {}
      try { leftInst?.destroy?.(); } catch (_) {}
      try { rightInst?.destroy?.(); } catch (_) {}
      try { selection?.destroy?.(); } catch (_) {}
    },
    openSearch: () => {
      if (typeof window !== 'undefined' && window.innerWidth <= 1180 && state.view.right !== 'Collapsed') {
        setView('right', state.view.right);
      }
      if (state.view.left !== 'Search') {
        setView('left', 'Search');
      }
      update();
    },
  };
}

function initResize(handle, chatPanel) {
  const saved = Number(localStorage.getItem('vortex_chat_w'));
  if (saved > 200) {
    const maxSaved = typeof window !== 'undefined' ? Math.max(260, Math.round((window.innerWidth || 1280) * 0.5)) : 640;
    chatPanel.style.setProperty('--chat-w', `${Math.max(240, Math.min(maxSaved, saved))}px`);
  }
  handle.style.touchAction = 'none';
  let activeMove = null;
  let activeUp = null;
  const cleanupDragListeners = () => {
    if (activeMove) {
      window.removeEventListener('pointermove', activeMove);
      activeMove = null;
    }
    if (activeUp) {
      window.removeEventListener('pointerup', activeUp);
      window.removeEventListener('pointercancel', activeUp);
      activeUp = null;
    }
  };
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    cleanupDragListeners();
    handle.classList.add('dragging');
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    const startX = e.clientX, startW = chatPanel.getBoundingClientRect().width;
    const move = (ev) => {
      const w = Math.max(250, Math.min(window.innerWidth * 0.55, startW - (ev.clientX - startX)));
      chatPanel.style.setProperty('--chat-w', `${w}px`);
    };
    const up = (ev) => {
      handle.classList.remove('dragging');
      try { handle.releasePointerCapture(ev.pointerId); } catch (_) {}
      localStorage.setItem('vortex_chat_w', String(Math.round(chatPanel.getBoundingClientRect().width)));
      cleanupDragListeners();
    };
    activeMove = move;
    activeUp = up;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });

  // Keyboard resizing (mirrors drag direction: moving the handle left widens the chat).
  const setChatW = (w) => {
    const maxW = typeof window !== 'undefined' ? window.innerWidth * 0.55 : 640;
    const nextW = Math.round(Math.max(250, Math.min(maxW, w)));
    chatPanel.style.setProperty('--chat-w', `${nextW}px`);
    try { localStorage.setItem('vortex_chat_w', String(nextW)); } catch (_) {}
  };
  handle.addEventListener('keydown', (e) => {
    const curW = chatPanel.getBoundingClientRect().width || 380;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setChatW(curW + 25);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setChatW(curW - 25);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setChatW(Math.abs(Math.round(curW) - 380) < 15 ? 280 : 380);
    }
  });
  return cleanupDragListeners;
}
