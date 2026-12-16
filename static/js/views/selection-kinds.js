// Provider selection views by kind (Rave YouTubeSelection / WebSelection / Catalog / upload).
import { h, fill, icons, toast, popup, openThemeModal, proxyPosterUrl, healPosterError } from '../ui.js?v=20261216_v405';
import { api, qs, isEdgeUnavailable, humanApiError } from '../api.js?v=20261216_v405';
import { parseVideoUrl, getProvider } from '../providers.js?v=20261216_v405';
import { videoCard, ytToMedia, resolveMedia, openYtPersonalizeModal } from './selection.js?v=20261216_v405';
import { renderAccountBar, renderSeriesPicker, getAccount, openProviderLoginModal } from '../accounts.js?v=20261216_v405';
import { profileSetup } from '../profile.js?v=20261216_v405';
import { createVoiceSearchButton } from '../voice-note.js?v=20261216_v405';
import {
  getFavorites, isFavoriteMedia, toggleFavoriteMedia, getMusicHistory, saveMusicHistory, clearMusicHistory,
  getWatchHistory, clearWatchHistory, saveWatchProgress, findSavedProgress,
  getYtPrefs, recordYtSearchQuery, fetchPersonalizedYtFeed, subscribe, state,
} from '../store.js?v=20261216_v405';

const _resolveMemCache = new Map();
const _resolveInflight = new Map();

function parseNonNegSeason(val, fallback = null) {
  if (val === undefined || val === null || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  return (Number.isFinite(n) && n >= 0) ? Math.floor(n) : fallback;
}

export async function resolveCatalogItem(it, prov, season = 1, episode = 1, epName = '', opts = {}) {
  const provId = prov?.id || it?.provider || 'cinema';
  const acct = getAccount(provId);
  const mediaType = it.mediaType || (it.type === 'SHOW' ? 'tv' : 'movie');
  const s = parseNonNegSeason(season, 1);
  const e = Math.max(1, Number(episode) || 1);
  const extractNumId = (v) => String(v || '').trim().match(/^(?:tmdb-(?:tv|movie)-)?(\d+)$/i)?.[1] || '';
  const rawTid = extractNumId(it.tmdbId) || extractNumId(it.id);
  let audPrefParam = '';
  try {
    const rawAudPref = String(localStorage.getItem('vortex_audio_lang') || localStorage.getItem('vortex_audio_proxy_pref') || '').trim().toLowerCase();
    if (rawAudPref === 'orig' || rawAudPref.startsWith('orig-')) audPrefParam = 'orig';
    else if (rawAudPref === 'tr' || rawAudPref === 'tr-dub' || rawAudPref.startsWith('tr-dub-')) audPrefParam = 'tr';
  } catch (_) {}
  const cacheKey = `${provId}:${mediaType}:${rawTid || it.title || ''}:${s}:${e}:${audPrefParam}`;
  const applySavedResume = (resolved) => {
    if (!resolved) return null;
    const out = { ...resolved };
    if (opts?.applySavedResume !== false) {
      const disp = it.title || out.title || prov?.name || '';
      const savedProg = findSavedProgress(
        { tmdbId: rawTid || out.tmdbId, title: disp, originalTitle: out.originalTitle, seriesTitle: out.seriesTitle, mediaType },
        mediaType === 'tv' ? s : null,
        mediaType === 'tv' ? e : null
      );
      const savedSec = Number(savedProg?.currentTime ?? savedProg?.position ?? 0);
      const savedPct = Number(savedProg?.percent || 0);
      if (Number.isFinite(savedSec) && savedSec > 3 && savedPct < 96) {
        const secFloor = Math.floor(savedSec);
        out.currentTime = secFloor;
        out.meshStatePosition = secFloor;
      }
    }
    return out;
  };
  if (!opts?.forceRefresh && _resolveMemCache.has(cacheKey)) {
    const cachedHit = _resolveMemCache.get(cacheKey);
    if (cachedHit && (Date.now() - cachedHit.ts < 900000) && cachedHit.data) {
      const cloned = { ...cachedHit.data };
      if (Array.isArray(cloned.audioTracks)) {
        cloned.audioTracks = cloned.audioTracks.map((t) => {
          const copy = { ...t };
          delete copy.hlsIndex;
          delete copy.nativeIndex;
          return copy;
        });
      }
      return applySavedResume(cloned);
    }
  }
  if (!opts?.forceRefresh && _resolveInflight.has(cacheKey)) {
    const shared = await _resolveInflight.get(cacheKey);
    return applySavedResume(shared);
  }
  const runResolve = (async () => {
    const query = qs({
      id: it.id || '',
      provider: provId,
      title: it.originalTitle || it.title || prov?.name || provId,
      originalTitle: it.originalTitle || '',
      displayTitle: it.title || prov?.name || provId,
      year: it.year || '',
      tmdbId: rawTid,
      imdbId: it.imdbId || '',
      origLang: it.origLang || '',
      aud: audPrefParam,
      mediaType,
      poster: it.backdrop || it.poster || '',
      sourceUrl: it.officialUrl || it.sourceUrl || '',
      streamUrl: it.streamUrl || '',
      season: s,
      episode: e,
      accountEmail: acct?.accountEmail || '',
      authSatisfied: acct?.loginSatisfied ? '1' : '0',
      profileName: acct?.profileName || '',
    });
    let lastErrMsg = '';
    let toastedErr = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const qTry = attempt === 1 ? `${query}&refresh=1` : query;
        const res = await api(`/api/rave/resolve-catalog?${qTry}`, { timeout: attempt === 0 ? 9500 : 7500 });
        if (res?.authRequired || res?.status === 401) {
          const targetProv = (provId === 'max' || it?.provider === 'max') ? (getProvider('max') || prov) : prov;
          toast(res.error || (targetProv?.id === 'max' ? 'Max içeriklerini izlemek için önce Max hesabınızı bağlamalısınız.' : `${targetProv?.name || 'Sağlayıcı'} oturumu gerekli.`));
          if (targetProv) openProviderLoginModal(targetProv);
          return null;
        }
        if (res && (res.url || res.videoId)) {
          const disp = it.title || res.title || prov.name;
          if (mediaType === 'tv') {
            res.title = epName ? `${disp} — S${s}:B${e} · ${epName}` : `${disp} — ${s}. Sezon ${e}. Bölüm`;
            res.seriesTitle = it.seriesTitle || String(disp || '').split(' — ')[0].trim();
          } else if (it.title) {
            res.title = it.title;
          }
          res.poster = res.poster || it.poster || it.backdrop || '';
          res.thumbnail = res.thumbnail || it.poster || it.backdrop || '';
          res.backdrop = res.backdrop || it.backdrop || it.poster || '';
          res.originalTitle = res.originalTitle || it.originalTitle || '';
          res.tmdbId = res.tmdbId || rawTid || '';
          res.imdbId = res.imdbId || it.imdbId || '';
          res.origLang = res.origLang || it.origLang || '';
          res.year = res.year || it.year || '';
          res.mediaType = res.mediaType || mediaType;
          if (mediaType === 'tv') {
            const parsedResS = (res.season !== undefined && res.season !== null && res.season !== '' && typeof res.season !== 'boolean') ? Number(res.season) : NaN;
            res.season = (Number.isFinite(parsedResS) && parsedResS >= 0) ? Math.floor(parsedResS) : s;
            res.episode = res.episode || e;
          }
          res.catalogProvider = prov?.id || it.catalogProvider || it.provider || 'cinema';
          if (it.streamUrl && !res.streamUrl) res.streamUrl = it.streamUrl;
          const cachedCopy = { ...res };
          if (Array.isArray(cachedCopy.audioTracks)) {
            cachedCopy.audioTracks = cachedCopy.audioTracks.map((t) => {
              const copy = { ...t };
              delete copy.hlsIndex;
              delete copy.nativeIndex;
              return copy;
            });
          }
          _resolveMemCache.set(cacheKey, { ts: Date.now(), data: cachedCopy });
          if (opts?.prefetchWarmStream && res.url && /^\/api\/rave\/stream\?/i.test(String(res.url))) {
            try { fetch(res.url, { credentials: 'same-origin' }).catch(() => {}); } catch (_) {}
          }
          return res;
        }
        if (res?.error) lastErrMsg = String(res.error);
        if (res?.ok === false && res?.error) break;
      } catch (err) {
        if (err.status === 401 || err.data?.authRequired) {
          const targetProv = (provId === 'max' || it?.provider === 'max') ? (getProvider('max') || prov) : prov;
          toast(err.data?.error || (targetProv?.id === 'max' ? 'Max içeriklerini izlemek için önce Max hesabınızı bağlamalısınız.' : `${targetProv?.name || 'Sağlayıcı'} oturumu gerekli.`));
          if (targetProv) openProviderLoginModal(targetProv);
          return null;
        }
        if (err.status === 404 || attempt === 1) {
          if (!it.streamUrl && !opts?.silentErrors) {
            toast(humanApiError(err, 'Bu bölüm şu an açılamadı, lütfen tekrar dene.'));
            toastedErr = true;
          }
          break;
        }
      }
    }
    if (it.streamUrl && /^https?:\/\//i.test(String(it.streamUrl))) {
      const isHls = /\.m3u8(\?|$)/i.test(String(it.streamUrl));
      const disp = it.title || prov?.name || 'Sinema';
      return {
        provider: isHls ? 'hls' : 'direct',
        catalogProvider: provId,
        streamType: isHls ? 'hls' : 'mp4',
        url: it.streamUrl,
        streamUrl: it.streamUrl,
        title: mediaType === 'tv'
          ? (epName ? `${disp} — S${s}:B${e} · ${epName}` : `${disp} — ${s}. Sezon ${e}. Bölüm`)
          : disp,
        seriesTitle: mediaType === 'tv' ? (it.seriesTitle || String(disp || '').split(' — ')[0].trim()) : '',
        originalTitle: it.originalTitle || '',
        tmdbId: rawTid,
        imdbId: it.imdbId || '',
        origLang: it.origLang || '',
        year: it.year || '',
        poster: it.poster || it.backdrop || '/static/watchlivo-poster.svg',
        backdrop: it.backdrop || it.poster || '/static/watchlivo-poster.svg',
        mediaType,
        season: s,
        episode: e,
      };
    }
    if (!toastedErr && !opts?.silentErrors) {
      toast(lastErrMsg || 'Bu içerik şu an çözümlenemedi, lütfen tekrar dene.');
    }
    return null;
  })();
  if (!opts?.forceRefresh) _resolveInflight.set(cacheKey, runResolve);
  try {
    const resolved = await runResolve;
    return applySavedResume(resolved);
  } finally {
    if (_resolveInflight.get(cacheKey) === runResolve) _resolveInflight.delete(cacheKey);
  }
}

const spinner = () => h('div', { style: { display: 'flex', justifyContent: 'center', padding: '1.2em' } }, h('div', { class: 'spinner' }));

export function renderSearchKind(p, body, presetQuery, pick) {
  let activeTab = presetQuery ? 'search' : 'all';
  let dynamicChips = [
    { id: 'all', label: 'Tümü' },
    { id: 'for_you', label: '✨ Sana Özel' },
    { id: 'subscriptions', label: '🔔 Takip Edilenler' },
    { id: 'recent', label: '🆕 Yeni Yüklenenler' },
    { id: 'music', label: '🎵 Müzik' },
    { id: 'cinema', label: '🎬 Sinema & Fragman' },
    { id: 'gaming', label: '🎮 Oyun' },
    { id: 'live', label: '🔴 Canlı' },
  ];
  const authHolder = h('div', { style: { marginBottom: '12px' } });
  const tabBar = h('div', { class: 'yt-chip-bar', style: { marginBottom: '12px' } });
  const input = h('input', { placeholder: p.placeholder || 'YouTube\'da video, şarkı, kanal veya bağlantı ara...', value: presetQuery || '', 'aria-label': `${p.name} içinde ara` });
  const sectionHeader = h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '8px', padding: '0 4px' } });
  const grid = h('div', { class: 'card-grid yt-feed-grid' });
  let seq = 0;

  const pickAndRecord = (media) => {
    try {
      saveWatchProgress({ ...media, provider: media.provider || 'youtube' }, 0, media.duration || 0);
    } catch (e) { /* ignore */ }
    return pick(media);
  };

  const refreshAuthBar = () => {
    const signedIn = Boolean(state.self && !state.self.isGuest && state.self.authToken);
    const prefs = getYtPrefs();
    const ytConnected = Boolean(signedIn && prefs.googleConnected && prefs.googleEmail);
    const uLabel = ytConnected
      ? `${prefs.googleChannelTitle || state.self.name || 'YouTube Hesabım'} (${prefs.googleEmail})`
      : signedIn
        ? `${state.self.name || 'Hesabım'} (@${state.self.handle || 'uye'}) — YouTube Hesabı Henüz Bağlı Değil`
        : 'YouTube / Google Hesabını Bağla';
    const subCount = prefs.subscriptions.length;
    const likeCount = prefs.likedVideos.length;
    fill(authHolder, 
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px',
          padding: '10px 14px', borderRadius: '14px',
          background: ytConnected ? 'linear-gradient(135deg, rgba(255,0,51,0.14), rgba(15,23,42,0.88))' : 'rgba(15, 23, 42, 0.78)',
          border: ytConnected ? '1px solid rgba(255, 0, 51, 0.36)' : '1px solid rgba(255, 255, 255, 0.1)',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
          h('div', {
            style: {
              width: '36px', height: '36px', borderRadius: '10px', background: '#ff0033', color: '#fff',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '800', fontSize: '1rem',
            },
          }, '▶'),
          h('div', {},
            h('div', { style: { fontWeight: '700', fontSize: '.9rem', color: '#f8fafc', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' } },
              ytConnected ? `🔴 ${uLabel}` : uLabel,
              ytConnected ? h('span', { style: { fontSize: '.68rem', background: 'rgba(39,220,200,0.16)', color: '#27DCC8', padding: '2px 7px', borderRadius: '99px' } }, '✓ YouTube & Google Bağlı') : null,
              h('span', { style: { fontSize: '.68rem', background: 'rgba(34,197,94,0.16)', color: '#4ade80', padding: '2px 7px', borderRadius: '99px' } }, '🛡️ Reklamsız 1080p')),
            h('div', { style: { fontSize: '.76rem', color: '#94a3b8' } },
              ytConnected
                ? `${subCount} takip edilen kanal · ${likeCount} beğenilen video · İzleme ve arama geçmişine göre canlı öneriler`
                : 'YouTube akışını kişiselleştirmek için Google hesabınla tek tıkla OAuth bağlantısı kurarak kanallarını ve beğenilerini eşitleyebilirsin.'))),
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            class: 'btn sm primary',
            onclick: () => openYtPersonalizeModal(() => { refreshAuthBar(); loadTab(activeTab, true); }),
          }, ytConnected ? '🔗 Kanal & Google Eşitle' : '🔴 Google ile Bağlan & Eşitle'),
          !signedIn ? h('button', {
            type: 'button',
            class: 'btn sm ghost',
            onclick: () => profileSetup({ current: state.self, initialTab: 'login', onDone: () => { refreshAuthBar(); loadTab('all', true); } }),
          }, '👤 Watchlivo Hesabı') : null,
          h('button', { type: 'button', class: 'btn sm ghost', onclick: () => loadTab(activeTab === 'search' ? 'all' : activeTab, true) }, '🔄 Yenile'),
          h('button', { type: 'button', class: 'btn sm ghost', onclick: () => loadTab('history') }, '🕘 Geçmişim')))
    );
  };

  const renderTabs = () => {
    const histCount = getWatchHistory().filter((x) => x.provider === 'youtube' || x.videoId || String(x.url || '').includes('youtu')).length + getMusicHistory().length;
    const favCount = getYtPrefs().likedVideos.length || getFavorites().filter((f) => f && (f.provider === 'youtube' || f.videoId || String(f.url || '').includes('youtu'))).length;
    const utilTabs = [
      { id: 'history', label: '🕘 İzleme Geçmişim', count: histCount },
      { id: 'liked', label: '❤️ Beğendiklerim', count: favCount },
      { id: 'playlists', label: '📋 Playlist İçe Aktar', count: 0 },
    ];
    tabBar.replaceChildren(
      ...dynamicChips.map((ch) => h('button', {
        type: 'button',
        class: `yt-filter-chip ${activeTab === ch.id ? 'active' : ''}`,
        onclick: () => loadTab(ch.id),
      }, ch.label)),
      ...utilTabs.map((t) => h('button', {
        type: 'button',
        class: `yt-filter-chip ${activeTab === t.id ? 'active' : ''}`,
        onclick: () => loadTab(t.id),
      }, t.label, t.count > 0 ? h('span', { class: 'cat-count', style: { marginLeft: '5px' } }, String(t.count)) : null))
    );
  };

  const cardOpts = {
    allowDismiss: true,
    onFollowChange: () => refreshAuthBar(),
    onLikeChange: () => { refreshAuthBar(); renderTabs(); },
    onChannelFilter: (med) => loadTab(`ch:${med.channelId || ''}:${med.channel || ''}`),
  };

  const runSearchQuery = async (q, customHeader = '', recordSearch = true) => {
    const mine = ++seq;
    const rawQ = String(q || '').trim();
    if (/[?&]list=([A-Za-z0-9_-]{10,64})/.test(rawQ) || /^(PL|UU|FL|RD|OLAK)[A-Za-z0-9_-]{8,64}$/.test(rawQ)) {
      grid.replaceChildren(spinner());
      let plRes = { items: [] };
      let plErr = null;
      try {
        plRes = await api(`/api/rave/playlist?${qs({ url: rawQ })}`, { timeout: 14000 });
      } catch (e) {
        plErr = e;
      }
      if (mine !== seq) return;
      const plItems = (plRes?.items || []).map(ytToMedia);
      const existingPlBar = activeTab === 'playlists' ? sectionHeader.querySelector('.yt-playlist-input-row') : null;
      const summaryRow = h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', width: '100%' } },
        h('div', { style: { fontSize: '.86rem', fontWeight: '800', color: '#f8fafc' } },
          `📋 ${plRes?.title || 'YouTube Oynatma Listesi'} (${plItems.length} video)`),
        plItems.length ? h('button', {
          type: 'button',
          class: 'btn sm primary',
          onclick: async () => {
            if (window.vortexActions?.queueBatch && location.hash.startsWith('#/mesh/')) {
              window.vortexActions.queueBatch(plItems);
            } else {
              await pickAndRecord(plItems[0]);
              if (plItems.length > 1) {
                const deadline = Date.now() + 15000;
                const pollTimer = setInterval(() => {
                  if (location.hash.startsWith('#/mesh/') && window.vortexActions?.queueBatch) {
                    clearInterval(pollTimer);
                    window.vortexActions.queueBatch(plItems.slice(1));
                  } else if (Date.now() >= deadline) {
                    clearInterval(pollTimer);
                  }
                }, 300);
              }
            }
          },
        }, `📋 Tüm Playlisti Odaya Ekle (${plItems.length})`) : null
      );
      if (existingPlBar) {
        sectionHeader.replaceChildren(existingPlBar, summaryRow);
      } else {
        sectionHeader.replaceChildren(summaryRow);
      }
      const plErrMsg = (plErr || (plRes?.ok === false && !plItems.length))
        ? humanApiError(plErr || { status: 200, data: plRes }, 'Oynatma listesi yüklenemedi.', 'YouTube oynatma listesi içe aktarma şu an kullanılamıyor.')
        : 'Oynatma listesi yüklenemedi.';
      if ((plErr || (plRes?.ok === false && !plItems.length)) && !plItems.length) toast(plErrMsg);
      grid.replaceChildren(...(plItems.length ? plItems.map((m) => videoCard(m, pickAndRecord, cardOpts)) : [h('div', { class: 'lobby-empty' }, plErrMsg)]));
      return;
    }
    const pasted = parseVideoUrl(rawQ);
    if (pasted && pasted.provider === 'youtube' && pasted.id) {
      grid.replaceChildren(spinner());
      const extracted = await api(`/api/rave/extract-video?url=${encodeURIComponent(rawQ)}`).catch(() => null);
      if (mine !== seq) return;
      if (extracted && (extracted.videoId || extracted.url || extracted.title)) {
        grid.replaceChildren(videoCard(ytToMedia({ ...extracted, videoId: extracted.videoId || pasted.id }), pickAndRecord, cardOpts));
        return;
      }
      const res = await api(`/api/search/youtube?${qs({ q: pasted.id })}`).catch(() => ({ items: [] }));
      if (mine !== seq) return;
      const hit = (res.items || []).find((x) => x.videoId === pasted.id);
      grid.replaceChildren(videoCard(hit ? ytToMedia(hit) : ytToMedia({ videoId: pasted.id, title: 'YouTube videosu' }), pickAndRecord, cardOpts));
      return;
    }
    if (recordSearch && rawQ) recordYtSearchQuery(rawQ);
    grid.replaceChildren(spinner());
    let res;
    let searchErr = null;
    try { res = await api(`/api/search/youtube?${qs({ q: rawQ || p.defaultQuery || 'türkiye popüler video 2026' })}`, { timeout: 12000 }); } catch (e) { searchErr = e; res = { items: [] }; }
    if (mine !== seq) return;
    const items = (res?.items || []).map(ytToMedia);
    if (customHeader) {
      sectionHeader.replaceChildren(h('div', { style: { fontSize: '.84rem', fontWeight: '700', color: '#cbd5e1' } }, customHeader));
    } else {
      sectionHeader.replaceChildren();
    }
    let emptyText = 'Sonuç bulunamadı.';
    if (!items.length && (searchErr || res?.ok === false)) {
      emptyText = humanApiError(
        searchErr || { status: 200, data: res },
        'YouTube araması şu an yanıt vermiyor.',
        'YouTube araması şu an kenar sunucuda kullanılamıyor. Doğrudan YouTube video bağlantısı (https://youtu.be/...) yapıştırarak izleyebilirsiniz.'
      );
      if (recordSearch || customHeader) toast(emptyText);
    }
    grid.replaceChildren(...(items.length ? items.map((m) => videoCard(m, pickAndRecord, cardOpts)) : [h('div', { class: 'lobby-empty' }, emptyText)]));
  };

  const loadTab = async (tabId, forceRefresh = false) => {
    const tabSeq = ++seq;
    activeTab = tabId;
    renderTabs();
    const watchHist = getWatchHistory();
    const musicHist = getMusicHistory();

    if (tabId === 'history') {
      const ytHist = [
        ...watchHist.filter((x) => x && (x.provider === 'youtube' || x.videoId || String(x.url || '').includes('youtu'))),
        ...musicHist.filter((x) => x && (x.videoId || x.title)),
      ];
      const seenKeys = new Set();
      const uniqueHist = [];
      for (const item of ytHist) {
        const k = item.videoId || item.url || item.title;
        if (!k || seenKeys.has(k)) continue;
        seenKeys.add(k);
        uniqueHist.push(ytToMedia({
          videoId: item.videoId || '',
          url: item.url || (item.videoId ? `https://www.youtube.com/watch?v=${item.videoId}` : ''),
          title: item.title || item.songTitle || 'YouTube Videosu',
          channel: item.channel || item.artist || 'İzleme Geçmişim',
          channelId: item.channelId || '',
          channelAvatar: item.channelAvatar || '',
          thumbnail: item.thumbnail || (item.videoId ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : '/static/watchlivo-poster.svg'),
          duration: item.duration || 0,
          watchedPercent: item.percent || 0,
        }));
      }
      sectionHeader.replaceChildren(
        h('div', { style: { fontSize: '.85rem', fontWeight: '700', color: '#e2e8f0' } }, `🕘 İzleme Geçmişim (${uniqueHist.length} video)`),
        uniqueHist.length ? h('button', {
          type: 'button',
          class: 'btn sm',
          onclick: () => {
            clearWatchHistory();
            clearMusicHistory();
            toast('İzleme geçmişi temizlendi');
            loadTab('history');
          },
        }, '🗑️ Geçmişi Temizle') : null
      );
      grid.replaceChildren(...(uniqueHist.length ? uniqueHist.map((m) => videoCard(m, pickAndRecord, cardOpts)) : [h('div', { class: 'lobby-empty' }, 'Henüz YouTube izleme geçmişin boş. İzlediğin videolar burada listelenir.')]));
      return;
    }

    if (tabId === 'liked') {
      const likedMap = new Map();
      for (const lv of getYtPrefs().likedVideos) {
        if (lv?.videoId) likedMap.set(lv.videoId, ytToMedia(lv));
      }
      for (const f of getFavorites()) {
        if (f && (f.provider === 'youtube' || f.videoId || String(f.url || '').includes('youtu'))) {
          const k = f.videoId || f.favId || f.title;
          if (k && !likedMap.has(k)) likedMap.set(k, ytToMedia({ ...f, thumbnail: f.thumbnail || f.poster }));
        }
      }
      const favs = [...likedMap.values()];
      sectionHeader.replaceChildren(h('div', { style: { fontSize: '.85rem', fontWeight: '700', color: '#e2e8f0' } }, `❤️ Beğenilen Videolarım (${favs.length})`));
      grid.replaceChildren(...(favs.length ? favs.map((m) => videoCard(m, pickAndRecord, cardOpts)) : [h('div', { class: 'lobby-empty' }, 'Henüz beğendiğin video yok. Videolardaki kalp ikonuna dokunarak ekleyebilirsin.')]));
      return;
    }

    if (tabId === 'playlists') {
      const plInp = h('input', {
        class: 'input',
        placeholder: 'https://www.youtube.com/playlist?list=...',
        value: '',
        style: { flex: '1', minWidth: '220px' },
      });
      sectionHeader.replaceChildren(
        h('div', { class: 'yt-playlist-input-row', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', width: '100%', alignItems: 'center' } },
          plInp,
          h('button', { type: 'button', class: 'btn sm primary', onclick: () => {
            const v = plInp.value.trim();
            if (!v) { toast('Lütfen bir YouTube Playlist bağlantısı veya ID girin'); plInp.focus(); return; }
            runSearchQuery(v, '📋 YouTube Playlist İçe Aktarma', false);
          } }, '📋 Playlisti Getir'))
      );
      grid.replaceChildren(h('div', { class: 'lobby-empty' }, 'Odaya topluca aktarmak istediğin YouTube oynatma listesi bağlantısını yukarıya yapıştırıp "Playlisti Getir" butonuna tıkla.'));
      return;
    }

    const mine = ++seq;
    grid.replaceChildren(spinner());
    sectionHeader.replaceChildren(
      h('div', { style: { fontSize: '.84rem', fontWeight: '700', color: '#cbd5e1' } },
        state.self && !state.self.isGuest
          ? `✨ @${state.self.handle || state.self.name} için YouTube Öneri Akışı`
          : '🔥 YouTube Önerilenler & Trend Akışı')
    );
    try {
      const feed = await fetchPersonalizedYtFeed(tabId === 'recommended' ? 'all' : tabId, forceRefresh);
      if (mine !== seq) return;
      if (Array.isArray(feed?.chips) && feed.chips.length) {
        dynamicChips = feed.chips;
        renderTabs();
      }
      const items = (feed?.items || []).map(ytToMedia);
      if (!items.length && (tabId === 'all' || tabId === 'recommended' || tabId === 'for_you')) {
        if (feed?.unavailable || (feed?.ok === false && isEdgeUnavailable(feed))) {
          const msg = humanApiError(
            { status: 503, data: feed },
            'YouTube öneri akışı şu an kullanılamıyor.',
            'YouTube öneri akışı şu an kenar sunucuda kullanılamıyor. Doğrudan YouTube video bağlantısı (https://youtu.be/...) yapıştırarak izleyebilirsiniz.'
          );
          toast(msg);
          grid.replaceChildren(h('div', { class: 'lobby-empty' }, msg));
          return;
        }
        await runSearchQuery('Türkiye popüler video müzik sinema 2026', '🔥 Önerilen Videolar', false);
        return;
      }
      grid.replaceChildren(...(items.length ? items.map((m) => videoCard(m, pickAndRecord, cardOpts)) : [h('div', { class: 'lobby-empty' }, feed?.error || 'Bu kategoride henüz video bulunamadı.')]));
    } catch (e) {
      if (mine !== seq) return;
      if (tabId === 'all' || tabId === 'recommended' || tabId === 'for_you') {
        await runSearchQuery('Türkiye popüler video müzik sinema 2026', '🔥 Önerilen Videolar', false);
      } else {
        const msg = humanApiError(e, 'YouTube öneri akışı yüklenemedi.', 'YouTube öneri akışı şu an kenar sunucuda kullanılamıyor.');
        toast(msg);
        grid.replaceChildren(h('div', { class: 'lobby-empty' }, msg));
      }
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = input.value.trim();
      if (q) {
        activeTab = 'search';
        renderTabs();
        runSearchQuery(q, `🔍 "${q}" için YouTube Arama Sonuçları`, true);
      } else {
        loadTab('all');
      }
    }
  });

  const _unsubSearchYt = subscribe((st) => {
    if (!body.isConnected) { _unsubSearchYt(); return; }
    refreshAuthBar();
  });

  refreshAuthBar();
  renderTabs();
  body.append(
    authHolder,
    h('div', { class: 'sel-search' },
      h('span', { html: icons.search, style: { display: 'flex', opacity: .7 } }),
      input,
      createVoiceSearchButton({
        h,
        icons,
        inputEl: input,
        toast,
        onResult: (q) => {
          activeTab = 'search';
          renderTabs();
          runSearchQuery(q, `🔍 "${q}" için YouTube Arama Sonuçları`, true);
        },
      }),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          const q = input.value.trim();
          if (q) {
            activeTab = 'search';
            renderTabs();
            runSearchQuery(q, `🔍 "${q}" için YouTube Arama Sonuçları`, true);
          } else {
            loadTab('all');
          }
        },
      }, 'Ara')),
    tabBar,
    sectionHeader,
    grid
  );
  if (presetQuery) {
    runSearchQuery(presetQuery, `🔍 "${presetQuery}" için YouTube Sonuçları`, true);
  } else {
    loadTab('all');
  }
}

const LINK_HELP = {
  vimeo: 'Herkese açık ve gömmeye izin veren Vimeo videoları desteklenir.',
  twitch: 'Canlı yayınlar herkes için aynı anda akar. Kanal adını yazman yeterli.',
  kick: 'Kick 60fps canlı yayınları herkes için senkron akar. Kanal adını veya kick.com bağlantısını yaz.',
  tiktok: 'Herkese açık TikTok video bağlantısını yapıştırarak odadaki herkesle izleyebilirsin.',
  dailymotion: 'Dailymotion veya dai.ly video bağlantısını yapıştırarak odada senkron başlatabilirsin.',
  drive: 'Dosya "Bağlantıya sahip olan herkes" olarak paylaşılmalı. Drive oynatıcısı kendi kontrollerini kullanır.',
  dropbox: 'Dropbox paylaşılan video bağlantısı (.mp4 / .mov) doğrudan bulut akışına dönüştürülerek senkron oynatılır.',
  web: 'Sayfadaki .mp4 / .m3u8 videosu veya gömülü YouTube videosu otomatik bulunur.',
};

export function renderLinkKind(p, body, pickFromUrl) {
  const authHolder = h('div', {});
  if (p.id !== 'web') {
    const refreshAuth = () => fill(authHolder, renderAccountBar(p, refreshAuth));
    refreshAuth();
  }
  const input = h('input', { placeholder: p.placeholder, 'aria-label': `${p.name} bağlantısı` });
  const btn = h('button', { class: 'btn primary' }, 'Oynat');
  const go = async () => {
    let v = input.value.trim();
    if (!v) { input.focus(); return; }
    if (p.id === 'twitch' && /^[a-z0-9_]{3,25}$/i.test(v)) v = `https://www.twitch.tv/${v}`;
    if (p.id === 'kick' && /^[a-z0-9_-]{3,30}$/i.test(v)) v = `https://kick.com/${v}`;
    if (p.id !== 'web' && !/^https?:\/\//i.test(v)) v = `https://${v}`;
    const parsed = parseVideoUrl(v);
    if (!parsed || (p.id !== 'web' && parsed.provider !== p.id)) { toast(`Geçerli bir ${p.name} bağlantısı değil`); return; }
    btn.disabled = true;
    try { await pickFromUrl(v); } finally { btn.disabled = false; }
  };
  btn.addEventListener('click', go);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  body.append(
    authHolder,
    h('div', { class: 'sel-search' }, h('span', { html: icons.link, style: { display: 'flex', opacity: .7 } }), input, btn),
    h('div', { class: 'sel-note' }, LINK_HELP[p.id] || ''));
  setTimeout(() => input.focus(), 30);
}

let _lastLocalBlobUrl = '';

export function renderUploadKind(body, pick) {
  const file = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime,audio/*', style: { display: 'none' } });
  const status = h('div', { class: 'sel-note' }, 'MP4 / WebM / MOV / ses dosyanı seç. Cihazından anında yerel olarak oynatılır (arkadaşlarla senkron izlemek için Google Drive veya doğrudan bağlantı kullanabilirsiniz).');
  const drop = h('div', { class: 'sel-desktop', style: { cursor: 'pointer', borderStyle: 'dashed' }, onclick: () => file.click() },
    h('span', { html: icons.upload, style: { display: 'flex', fontSize: '2em' } }), h('b', {}, 'Dosya seç veya buraya bırak'));
  const playLocally = async (f) => {
    if (_lastLocalBlobUrl) {
      try { URL.revokeObjectURL(_lastLocalBlobUrl); } catch (_) {}
      _lastLocalBlobUrl = '';
    }
    const blobUrl = URL.createObjectURL(f);
    _lastLocalBlobUrl = blobUrl;
    const isAudio = /^audio\//i.test(String(f.type || '')) || /\.(?:mp3|m4a|aac|ogg|wav|flac)$/i.test(String(f.name || ''));
    status.textContent = `Yerel oynatma hazır: ${f.name} (${(f.size / 1048576).toFixed(1)} MB)`;
    toast('🎬 Dosya cihazından yerel olarak başlatılıyor (ortak senkron için Drive/bağlantı kullanın).');
    await pick({
      provider: isAudio ? 'audio' : 'mp4',
      url: blobUrl,
      isLocalBlob: true,
      isMusic: isAudio,
      title: f.name.replace(/\.[^.]+$/, ''),
      channel: 'Yerel dosya',
      thumbnail: '',
    });
  };
  const upload = async (f) => {
    if (!f) return;
    if (f.size > 1024 * 1024 * 1024) { toast('Dosya 1 GB sınırını aşıyor'); return; }
    status.textContent = `Hazırlanıyor: ${f.name} (${(f.size / 1048576).toFixed(1)} MB)...`;
    const fd = new FormData();
    fd.append('file', f);
    try {
      const upHeaders = {};
      if (state.self?.authToken) upHeaders.Authorization = `Bearer ${state.self.authToken}`;
      const res = await fetch('/api/upload', { method: 'POST', headers: upHeaders, body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 501 || res.status === 404 || res.status === 405 || res.status === 503 || data?.error === 'not_implemented_on_edge') {
          await playLocally(f);
          return;
        }
        const errMsg = data.error || (res.status === 401 ? 'Sunucuya yüklemek için giriş yapmalısınız — yerel oynatma başlatılıyor...' : 'Dosya yüklenemedi');
        if (res.status === 401) {
          toast(errMsg);
          await playLocally(f);
          return;
        }
        toast(errMsg);
        throw new Error(errMsg);
      }
      status.textContent = 'Yüklendi.';
      await pick({ provider: 'upload', url: data.url, title: f.name.replace(/\.[^.]+$/, ''), channel: 'Yüklenen dosya', thumbnail: '' });
    } catch (e) {
      if (e instanceof TypeError) {
        await playLocally(f);
        return;
      }
      status.textContent = `Hata: ${e.message || 'Dosya yüklenemedi'}`;
    }
  };
  file.addEventListener('change', () => upload(file.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); });
  drop.addEventListener('drop', (e) => { e.preventDefault(); upload(e.dataTransfer.files[0]); });
  body.append(drop, file, status);
}

const HOME_URLS = {
  netflix: 'https://www.netflix.com/browse',
  disney: 'https://www.disneyplus.com',
  prime: 'https://www.primevideo.com',
  max: 'https://play.max.com',
  apple: 'https://tv.apple.com',
  mubi: 'https://mubi.com/tr/showing',
  hulu: 'https://www.hulu.com',
  paramount: 'https://www.paramountplus.com',
  peacock: 'https://www.peacocktv.com',
  plex: 'https://watch.plex.tv',
  pluto: 'https://pluto.tv',
  exxen: 'https://www.exxen.com/tr',
  blutv: 'https://www.blutv.com',
  gain: 'https://www.gain.tv',
  tod: 'https://www.todtv.com.tr',
  tabii: 'https://www.tabii.com/tr',
  tvplus: 'https://tvplus.com.tr',
  puhutv: 'https://puhutv.com',
  crunchyroll: 'https://www.crunchyroll.com',
  tubi: 'https://tubitv.com',
};

export function renderDesktopKind(p, body, pick) {
  const wv = document.createElement('webview');
  wv.setAttribute('partition', window.vortexDesktop?.partition || 'persist:vortex-drm');
  wv.style.cssText = 'width:100%;height:62vh;border:1px solid var(--border-soft);border-radius:12px;background:#000;';
  wv.src = HOME_URLS[p.id] || 'https://www.netflix.com';
  const btn = h('button', { class: 'btn primary', onclick: async () => {
    const url = wv.getURL ? wv.getURL() : wv.src;
    const title = wv.getTitle ? wv.getTitle() : p.name;
    await pick({ provider: p.id, url, videoId: p.idParser?.(url) || url, title: title || p.name, channel: p.name });
  } }, 'Bu Videoyu Odada Başlat');
  body.append(h('div', { class: 'sel-note' }, `${p.name} hesabınla giriş yap, izlemek istediğin içeriği aç ve "Bu Videoyu Odada Başlat" düğmesine tıkla.`), btn, wv);
}

const CATALOG_CATEGORIES = [
  { id: 'all', label: 'Tüm Katalog' },
  { id: 'vizyon', label: 'Vizyondakiler & Yeni' },
  { id: 'tr', label: 'Yerli Dizi & Film' },
  { id: 'series', label: 'Tüm Diziler' },
  { id: 'movies', label: 'Tüm Filmler' },
  { id: 'anime', label: 'Anime' },
  { id: 'dublaj', label: 'Türkçe Dublaj' },
  { id: 'trend', label: 'Trend & Top 20' },
  { id: 'action', label: 'Aksiyon & Macera' },
  { id: 'scifi', label: 'Bilim Kurgu & Fantastik' },
  { id: 'drama', label: 'Dram & Suç' },
  { id: 'comedy', label: 'Komedi & Romantik' },
  { id: 'horror', label: 'Korku & Gerilim' },
  { id: 'animation', label: 'Animasyon & Aile' },
  { id: 'doc', label: 'Belgesel & Tarih' },
  { id: 'favs', label: 'Favorilerim' },
];

function fmtCount(n) {
  const num = Number(n || 0);
  if (num >= 1000) return `${(num / 1000).toFixed(1).replace('.', ',')}B+`;
  return String(num);
}

function itemMatchesCat(it, catId) {
  if (catId === 'all') return true;
  if (catId === 'tr') {
    const cats = Array.isArray(it.categories) ? it.categories : [];
    const badge = String(it.sourceBadge || it.audioBadge || it.genreLabel || '');
    return Boolean(cats.includes('tr') || it.origLang === 'tr' || it.country === 'TR' || /yerli/i.test(badge));
  }
  if (catId === 'vizyon') {
    const cats = Array.isArray(it.categories) ? it.categories : [];
    return Boolean(it.isVizyon || it.customRelease || cats.includes('vizyon') || Number(it.year || 0) >= 2025);
  }
  if (catId === 'dublaj') {
    const cats = Array.isArray(it.categories) ? it.categories : [];
    const badge = String(it.sourceBadge || it.audioBadge || '');
    return Boolean(cats.includes('dublaj') || it.hasTrDub || it.origLang === 'tr' || /dublaj|türkçe|yerli/i.test(badge));
  }
  const isTv = it.mediaType === 'tv' || it.type === 'SHOW';
  if (catId === 'series') return isTv;
  if (catId === 'movies') return !isTv;
  const cats = Array.isArray(it.categories) ? it.categories : [];
  const gids = Array.isArray(it.genreIds) ? it.genreIds.map(Number) : [];
  if (catId === 'anime') {
    return (
      cats.includes('anime') ||
      String(it.id || '').startsWith('ac-') ||
      (it.origLang === 'ja' && gids.includes(16)) ||
      String(it.sourceBadge || '').includes('Animetrix') ||
      /Naruto|One Piece|Bleach|Attack on Titan|Shingeki|Jujutsu|Kimetsu|İblis Keser|Solo Leveling|Death Note|Dragon Ball|Fullmetal|Hunter|Tokyo Ghoul|Demon Slayer|Doraemon|One Punch|Haikyuu|Chainsaw|Spy x Family|Boku no Hero|Fairy Tail|Gintama|Black Clover|Steins|Boruto|Frieren|Vinland|Code Geass|Evangelion|Ghibli|Spirited Away|Ruhların Kaçışı|Yürüyen Şato|Prenses Mononoke|Senin Adın|Your Name|Suzume/i.test(`${it.title || ''} ${it.originalTitle || ''}`)
    );
  }
  if (cats.includes(catId)) return true;
  if (catId === 'action' && (gids.includes(28) || gids.includes(12) || gids.includes(10759))) return true;
  if (catId === 'scifi' && (gids.includes(878) || gids.includes(14) || gids.includes(10765))) return true;
  if (catId === 'drama' && (gids.includes(18) || gids.includes(80))) return true;
  if (catId === 'comedy' && (gids.includes(35) || gids.includes(10749))) return true;
  if (catId === 'horror' && (gids.includes(27) || gids.includes(53) || gids.includes(9648))) return true;
  if (catId === 'animation' && (gids.includes(16) || gids.includes(10751))) return true;
  if (catId === 'doc' && (gids.includes(99) || gids.includes(36) || gids.includes(10752))) return true;
  if (catId === 'trend') return Number(it.rating || 0) >= 7.5;
  return false;
}

export function renderCatalogKind(p, body, presetQuery, pick, pickFromUrl, initialCat = '') {
  if (window.vortexDesktop?.isElectron && !p.freeNoAuth && p.id !== 'cinema') { renderDesktopKind(p, body, pick); return; }
  const authHolder = h('div', {});
  const input = h('input', { id: 'hub-search-q', placeholder: p.placeholder || `${p.name} içinde binlerce dizi veya film ara...`, value: presetQuery || '', 'aria-label': `${p.name} içinde ara` });
  const mainWrap = h('div', { class: 'catalog-main' });
  const detailWrap = h('div', { class: 'catalog-detail hidden' });
  const catBar = h('div', { class: 'cat-tabs-bar', id: 'catalog-cat-bar' });
  let filterMinYear = 0;
  let filterMinRating = 0;
  const advFilterBar = h('div', { class: 'wl-cat-adv-filters', id: 'wl-cat-adv-filters', style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', margin: '4px 0 8px' } });
  const renderAdvFilters = () => {
    const yearOpts = [[0, '📅 Tüm Yıllar'], [2024, '2024+'], [2020, '2020+'], [2010, '2010+']];
    const rateOpts = [[0, '⭐ Tüm Puanlar'], [7, 'IMDb 7+'], [8, 'IMDb 8+']];
    advFilterBar.replaceChildren(
      ...yearOpts.map(([y, lbl]) => h('button', {
        type: 'button',
        class: `btn sm ${filterMinYear === y ? 'primary' : 'ghost'}`,
        style: { fontSize: '.72rem', padding: '3px 9px' },
        onclick: () => { filterMinYear = y; renderAdvFilters(); renderCategoryView(); },
      }, lbl)),
      h('span', { class: 'wl-filter-sep', style: { opacity: '0.28' } }, '|'),
      ...rateOpts.map(([r, lbl]) => h('button', {
        type: 'button',
        class: `btn sm ${filterMinRating === r ? 'primary' : 'ghost'}`,
        style: { fontSize: '.72rem', padding: '3px 9px' },
        onclick: () => { filterMinRating = r; renderAdvFilters(); renderCategoryView(); },
      }, lbl))
    );
  };
  const passesAdvFilter = (it) => {
    if (filterMinYear > 0) {
      const y = Number(String(it?.year || '').slice(0, 4)) || 0;
      if (y < filterMinYear) return false;
    }
    if (filterMinRating > 0) {
      const r = parseFloat(String(it?.rating || it?.vote_average || '0')) || 0;
      if (r < filterMinRating) return false;
    }
    return true;
  };
  const contentArea = h('div', { class: 'catalog-sections-wrap' });
  let seq = 0;
  let catSeq = 0;
  let catalogLoaded = false;
  let activeCat = initialCat || 'all';
  let currentItems = [];
  let allCatalogItems = [];
  let queryAllItems = [];
  let currentQuery = '';
  let currentPage = 1;
  let hasMorePages = true;
  let loadingMore = false;
  let loadMoreSeq = 0;
  let catalogTotals = { totalAvailable: 0, totalTv: 0, totalMovies: 0 };
  let baseAllTotals = { totalAvailable: 0, totalTv: 0, totalMovies: 0 };
  let queryAllTotals = { totalAvailable: 0, totalTv: 0, totalMovies: 0 };
  let serverCategoryCounts = null;
  let queryCategoryCounts = null;
  let warmAllStarted = false;
  let warmQueryAllKey = '';
  let ioObserver = null;
  const shelfExtraItems = new Map();
  const shelfBackfillRequested = new Set();
  let backfillSeq = 0;

  const mergeUniqueItems = (existing, incoming, tagCat = '') => {
    const map = new Map();
    for (const it of (existing || [])) {
      const k = `${it.mediaType}:${it.tmdbId || it.id}`;
      map.set(k, it);
    }
    for (const it of (incoming || [])) {
      if (tagCat && tagCat !== 'all' && tagCat !== 'favs') {
        const cats = Array.isArray(it.categories) ? it.categories : [];
        if (!cats.includes(tagCat)) it.categories = [...cats, tagCat];
      }
      const k = `${it.mediaType}:${it.tmdbId || it.id}`;
      if (!map.has(k)) {
        map.set(k, it);
      } else if (tagCat && tagCat !== 'all' && tagCat !== 'favs') {
        const prev = map.get(k);
        const cats = Array.isArray(prev.categories) ? prev.categories : [];
        if (!cats.includes(tagCat)) prev.categories = [...cats, tagCat];
      }
    }
    return Array.from(map.values());
  };

  const refreshAuth = () => {
    authHolder.replaceChildren(renderAccountBar(p, refreshAuth, pickFromUrl, (it) => openDetail(it)));
    mainWrap.classList.remove('hidden');
    if (!catalogLoaded) {
      catalogLoaded = true;
      run(input.value || presetQuery || '');
    }
    if (window.innerWidth > 960) setTimeout(() => input.focus(), 30);
  };

  const scrollDetailIntoView = () => {
    try {
      const scrollers = [
        detailWrap.closest('.panel-body'),
        detailWrap.closest('.home'),
        detailWrap.closest('.home-scroll'),
        document.scrollingElement,
        document.documentElement,
        document.body,
      ].filter(Boolean);
      for (const s of scrollers) {
        s.scrollTop = 0;
      }
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    } catch (e) {
      window.scrollTo(0, 0);
    }
  };

  const openDetail = (it) => {
    const scroller = detailWrap.closest('.panel-body') || detailWrap.closest('.home-scroll') || detailWrap.closest('.home') || document.scrollingElement;
    const savedScroll = scroller ? scroller.scrollTop : window.scrollY;
    mainWrap.classList.add('hidden');
    detailWrap.classList.remove('hidden');
    scrollDetailIntoView();
    renderSeriesPicker(it, p, detailWrap, () => {
      detailWrap.classList.add('hidden');
      mainWrap.classList.remove('hidden');
      requestAnimationFrame(() => {
        if (scroller) scroller.scrollTop = savedScroll;
        else window.scrollTo(0, savedScroll);
      });
    }, pick, resolveCatalogItem);
  };

  const makePoster = (it) => {
    const isYt = it.provider === 'youtube' || Boolean(it.videoId && (!it.url || /youtu\.?be/i.test(String(it.url))));
    const isTv = !isYt && (it.mediaType === 'tv' || it.type === 'SHOW');
    const pickYtItem = () => pick({
      provider: 'youtube',
      videoId: it.videoId || it.id,
      url: it.url || ('https://www.youtube.com/watch?v=' + (it.videoId || it.id)),
      title: it.title,
      thumbnail: it.poster || it.thumbnail,
    });
    const favBtn = h('button', {
      type: 'button',
      class: 'poster-fav-btn',
      title: 'Favorilere Ekle / Çıkar',
      style: { position: 'absolute', top: '6px', right: '6px', zIndex: '4', width: '28px', height: '28px', borderRadius: '50%', background: 'rgba(6,8,14,.78)', border: '1px solid rgba(255,255,255,.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '.85em', cursor: 'pointer' },
      onclick: (e) => {
        e.stopPropagation();
        const nowFav = toggleFavoriteMedia({ ...it, provider: it.provider || p.id });
        favBtn.textContent = nowFav ? '❤️' : '🤍';
        const favBadge = catBar.querySelector('.cat-tab-pill[data-cat="favs"] .cat-cnt');
        if (favBadge) favBadge.textContent = String(getFavorites().length);
        if (activeCat === 'favs') renderCategoryView();
        toast(nowFav ? `"${it.title}" favorilerine eklendi` : `"${it.title}" favorilerden çıkarıldı`);
      },
    }, isFavoriteMedia(it) ? '❤️' : '🤍');

    const activateCard = async () => {
      if (isYt) { await pickYtItem(); return; }
      if (isTv) { openDetail(it); return; }
      if (card.querySelector('.loading')) return;
      const l = h('div', { class: 'loading' }, h('div', { class: 'spinner' }));
      card.append(l);
      try {
        const media = await resolveCatalogItem(it, p, 1, 1);
        if (media) await pick(media);
      } finally { l.remove(); }
    };

    const quickBtn = h('button', {
      type: 'button',
      class: 'btn primary poster-cta',
      onclick: async (e) => {
        e.stopPropagation();
        await activateCard();
      },
    }, isYt ? '▶️ YouTube\'da İzle' : (isTv ? '📺 Bölümleri Seç' : '▶ Tam Filmi İzle'));

    const card = h('div', {
      class: 'poster catalog-card',
      role: 'button',
      tabindex: '0',
      onclick: () => activateCard(),
      onkeydown: (e) => {
        if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          activateCard();
        }
      },
    },
      h('div', { class: 'poster-thumb-wrap' },
        h('img', {
          src: isYt
            ? (it.poster || it.thumbnail || '/static/watchlivo-poster.svg')
            : proxyPosterUrl(it.poster || it.thumbnail || '', { ...it, mediaType: isTv ? 'tv' : 'movie' }),
          alt: it.title || '',
          loading: 'lazy',
          decoding: 'async',
          onerror: (e) => {
            const el = e.currentTarget || e.target;
            if (isYt) {
              el.onerror = null;
              el.src = '/static/watchlivo-poster.svg';
            } else {
              healPosterError(el, { ...it, mediaType: isTv ? 'tv' : 'movie' });
            }
          },
        }),
        it.sourceBadge
          ? h('span', { class: 'poster-source-pill' }, it.sourceBadge)
          : (p?.logo ? h('span', { class: 'poster-prov-badge' }, h('img', { src: p.logo, alt: p.name, loading: 'lazy', decoding: 'async' })) : null),
        favBtn),
      h('div', { class: 'pt' }, `${it.title}${it.year ? ` (${it.year})` : ''}`),
      h('div', { class: 'offers' },
        h('span', {}, isYt ? '▶️ YOUTUBE' : (isTv ? '📺 DİZİ' : '🎬 FİLM')),
        it.rating ? h('span', {}, `⭐ ${it.rating}`) : null,
        it.genreLabel ? h('span', { class: 'poster-genre-tag' }, it.genreLabel) : h('span', {}, isYt ? 'YouTube' : p.name)),
      quickBtn);
    return card;
  };

  const getCategoryBadgeText = (catId, favLen) => {
    const badgePool = currentQuery
      ? (queryAllItems.length ? queryAllItems : currentItems)
      : (allCatalogItems.length ? allCatalogItems : currentItems);
    const matchCount = (cid) => badgePool.filter((it) => itemMatchesCat(it, cid)).length;
    const totals = currentQuery
      ? (queryAllTotals.totalAvailable ? queryAllTotals : catalogTotals)
      : (baseAllTotals.totalAvailable ? baseAllTotals : catalogTotals);
    if (catId === 'favs') return String(favLen);
    if (catId === 'all') return fmtCount(Math.max(totals.totalAvailable || 0, badgePool.length));
    if (catId === 'series') return fmtCount(Math.max(totals.totalTv || 0, matchCount('series')));
    if (catId === 'movies') return fmtCount(Math.max(totals.totalMovies || 0, matchCount('movies')));
    const catCountsObj = currentQuery ? queryCategoryCounts : serverCategoryCounts;
    if (catCountsObj && Number.isFinite(Number(catCountsObj[catId]))) {
      const sv = Number(catCountsObj[catId]);
      return sv > 0 ? fmtCount(sv) : '0';
    }
    const cnt = matchCount(catId);
    return cnt > 0 ? `${cnt}+` : '0';
  };

  const updateCategoryBadges = () => {
    const favLen = getFavorites().length;
    const hasSearch = Boolean(String(currentQuery || '').trim());
    catBar.querySelectorAll('.cat-tab-pill[data-cat]').forEach((btn) => {
      const catId = btn.dataset.cat;
      const txt = getCategoryBadgeText(catId, favLen);
      const cntEl = btn.querySelector('.cat-cnt');
      if (cntEl) cntEl.textContent = txt;
      btn.style.display = (hasSearch && catId !== 'all' && catId !== activeCat && (txt === '0' || txt === '0+')) ? 'none' : '';
    });
  };

  const loadMorePage = async (btnEl) => {
    if (loadingMore || !hasMorePages) return;
    const reqSeq = seq;
    const reqCatSeq = catSeq;
    const reqCat = activeCat;
    const reqQ = currentQuery;
    const myLoadId = ++loadMoreSeq;
    loadingMore = true;
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.classList.add('is-loading');
      btnEl.textContent = '⏳ Yükleniyor...';
    }
    try {
      const nextPg = currentPage + 1;
      const catData = await api(`/api/rave/catalog?${qs({ provider: p.id, category: reqCat === 'favs' ? 'all' : reqCat, q: reqQ, page: nextPg })}`, { timeout: 12000 }).catch(() => ({ items: [] }));
      if (reqSeq !== seq || reqCatSeq !== catSeq || reqCat !== activeCat || reqQ !== currentQuery) return;
      const more = catData.items || [];
      if (more.length) {
        currentPage = nextPg;
        hasMorePages = catData.hasMore !== false;
        const prevKeys = new Set(currentItems.map((it) => `${it.mediaType}:${it.tmdbId || it.id}`));
        currentItems = mergeUniqueItems(currentItems, more, activeCat);
        if (activeCat === 'all' && !reqQ) {
          allCatalogItems = mergeUniqueItems(allCatalogItems, more, 'all');
          updateCategoryBadges();
        } else if (activeCat === 'all' && reqQ) {
          queryAllItems = mergeUniqueItems(queryAllItems, more, 'all');
          updateCategoryBadges();
        }
        const added = currentItems.filter((it) => !prevKeys.has(`${it.mediaType}:${it.tmdbId || it.id}`));
        if (!added.length && !hasMorePages) {
          hasMorePages = false;
        } else if (added.length) {
          const gridEl = contentArea.querySelector('#cat-archive-grid');
          const toAppend = (activeCat === 'all' ? added : added.filter((it) => itemMatchesCat(it, activeCat))).filter(passesAdvFilter);
          if (gridEl && toAppend.length) {
            gridEl.append(...toAppend.map(makePoster));
            const headTitle = gridEl.closest('.cat-section')?.querySelector('.cat-sec-head h3');
            if (headTitle && activeCat !== 'all') {
              const catMeta = CATALOG_CATEGORIES.find((c) => c.id === activeCat) || CATALOG_CATEGORIES[0];
              headTitle.textContent = `${catMeta.label} (${gridEl.children.length}+ Yapım Listeleniyor)`;
            }
          } else if (!gridEl) {
            renderCategoryView();
          }
        }
      } else {
        hasMorePages = false;
      }
      if (!hasMorePages && ioObserver) {
        ioObserver.disconnect();
        ioObserver = null;
      }
    } finally {
      if (myLoadId === loadMoreSeq) {
        loadingMore = false;
        if (btnEl && btnEl.isConnected) {
          btnEl.disabled = false;
          btnEl.classList.remove('is-loading');
          btnEl.textContent = hasMorePages ? `➕ Daha Fazla Dizi & Film Yükle (Sayfa ${currentPage + 1})` : '✓ Tüm Popüler Katalog Yüklendi';
        }
      }
    }
  };

  const attachInfiniteScroll = (sentinelEl, btnEl) => {
    if (ioObserver) ioObserver.disconnect();
    if (!('IntersectionObserver' in window) || !sentinelEl) return;
    ioObserver = new IntersectionObserver((entries) => {
      if (!sentinelEl.isConnected || !body.isConnected) {
        if (ioObserver) { ioObserver.disconnect(); ioObserver = null; }
        return;
      }
      if (entries.some((e) => e.isIntersecting) && !loadingMore && hasMorePages) {
        loadMorePage(btnEl);
      }
    }, { rootMargin: '320px' });
    ioObserver.observe(sentinelEl);
  };

  const selectCategory = async (catId) => {
    const myCatReq = ++catSeq;
    const reqSeq = seq;
    const reqQ = currentQuery;
    if (activeCat === 'all' && !currentQuery && currentItems.length) {
      allCatalogItems = [...currentItems];
    } else if (activeCat === 'all' && currentQuery && currentItems.length && !queryAllItems.length) {
      queryAllItems = [...currentItems];
    }
    activeCat = catId;
    currentPage = 1;
    hasMorePages = true;
    loadingMore = false;
    loadMoreSeq += 1;
    if (catId === 'all' && !currentQuery && allCatalogItems.length) {
      currentItems = [...allCatalogItems];
    } else if (catId === 'all' && currentQuery && queryAllItems.length) {
      currentItems = [...queryAllItems];
    }
    renderCategoryView();
    if (currentQuery && catId !== 'favs') {
      const catData = await api(`/api/rave/catalog?${qs({ provider: p.id, q: currentQuery, category: catId, page: 1 })}`, { timeout: 10000 }).catch(() => null);
      if (myCatReq !== catSeq || activeCat !== catId || reqSeq !== seq || reqQ !== currentQuery) return;
      if (catData && Array.isArray(catData.items)) {
        currentItems = mergeUniqueItems([], catData.items, catId);
        if (catId === 'all') {
          queryAllItems = [...currentItems];
          if (catData.totalAvailable !== undefined) {
            queryAllTotals = {
              totalAvailable: Number(catData.totalAvailable || 0),
              totalTv: Number(catData.totalTv || 0),
              totalMovies: Number(catData.totalMovies || 0),
            };
          }
          if (catData.categoryCounts && typeof catData.categoryCounts === 'object') {
            queryCategoryCounts = catData.categoryCounts;
          }
        }
        hasMorePages = catData.hasMore !== false;
        renderCategoryView();
      }
      return;
    }
    if (catId !== 'all' && catId !== 'favs' && !currentQuery) {
      const catData = await api(`/api/rave/catalog?${qs({ provider: p.id, category: catId, page: 1 })}`, { timeout: 10000 }).catch(() => null);
      if (myCatReq !== catSeq || activeCat !== catId || reqSeq !== seq || reqQ !== currentQuery) return;
      if (Array.isArray(catData?.items)) {
        currentItems = mergeUniqueItems([], catData.items, catId);
        hasMorePages = catData.hasMore !== false;
        renderCategoryView();
      }
    } else if (catId === 'all' && !currentQuery && !allCatalogItems.length) {
      const catData = await api(`/api/rave/catalog?${qs({ provider: p.id, category: 'all', page: 1 })}`, { timeout: 10000 }).catch(() => null);
      if (myCatReq !== catSeq || activeCat !== catId || reqSeq !== seq || reqQ !== currentQuery) return;
      if (Array.isArray(catData?.items)) {
        currentItems = mergeUniqueItems([], catData.items, 'all');
        allCatalogItems = [...currentItems];
        hasMorePages = catData.hasMore !== false;
        renderCategoryView();
      }
    }
  };

  const renderCategoryView = () => {
    const favList = getFavorites();
    catBar.replaceChildren(...CATALOG_CATEGORIES.map((c) => {
      const badgeTxt = getCategoryBadgeText(c.id, favList.length);
      return h('button', {
        type: 'button',
        class: `cat-tab-pill ${activeCat === c.id ? 'active' : ''}`,
        'data-cat': c.id,
        onclick: () => selectCategory(c.id),
      }, c.label, h('span', { class: 'cat-cnt' }, badgeTxt));
    }));

    if (activeCat === 'favs') {
      const qLower = currentQuery.trim().toLowerCase();
      const shownFavs = qLower ? favList.filter((it) => `${it.title || ''} ${it.originalTitle || ''} ${it.year || ''}`.toLowerCase().includes(qLower)) : favList;
      if (!shownFavs.length) {
        contentArea.replaceChildren(h('div', { class: 'lobby-empty' }, qLower ? 'Favorilerinizde aramanızla eşleşen içerik bulunamadı.' : 'Henüz favorilere eklenmiş bir dizi veya film yok.'));
        return;
      }
      contentArea.replaceChildren(
        h('section', { class: 'cat-section' },
          h('div', { class: 'cat-sec-head' }, h('h3', {}, `❤️ Favori Dizi & Filmlerim (${shownFavs.length})`)),
          h('div', { class: 'poster-grid' }, ...shownFavs.map(makePoster))));
      return;
    }

    if (!currentItems.length) {
      contentArea.replaceChildren(h('div', { class: 'lobby-empty' }, 'Katalogda içerik bulunamadı.'));
      return;
    }

    const makeLoadMoreFooter = () => {
      if (!hasMorePages) return null;
      const moreBtn = h('button', {
        type: 'button',
        class: 'btn primary cat-load-more-btn',
        onclick: (e) => loadMorePage(e.currentTarget),
      }, `➕ Daha Fazla Dizi & Film Yükle (Sayfa ${currentPage + 1})`);
      const wrap = h('div', { class: 'cat-load-more-wrap' }, moreBtn);
      setTimeout(() => attachInfiniteScroll(wrap, moreBtn), 40);
      return wrap;
    };

    if (activeCat !== 'all' || currentQuery || filterMinYear > 0 || filterMinRating > 0) {
      const filtered = currentItems.filter((it) => (activeCat === 'all' || itemMatchesCat(it, activeCat)) && passesAdvFilter(it));
      const catMeta = CATALOG_CATEGORIES.find((c) => c.id === activeCat) || CATALOG_CATEGORIES[0];
      if (!filtered.length) {
        contentArea.replaceChildren(h('div', { class: 'lobby-empty' }, catalogLoaded ? 'Bu kategoride eşleşen içerik bulunamadı.' : 'Bu kategoride içerik yükleniyor...'));
        return;
      }
      contentArea.replaceChildren(
        h('section', { class: 'cat-section' },
          h('div', { class: 'cat-sec-head' },
            h('h3', {}, `${catMeta.label} (${filtered.length}+ Yapım Listeleniyor)`),
            activeCat !== 'all' ? h('button', { type: 'button', class: 'cat-see-all', onclick: () => selectCategory('all') }, '← Tüm Kategorilere Dön') : null),
          h('div', { class: 'poster-grid', id: 'cat-archive-grid' }, ...filtered.map(makePoster)),
          makeLoadMoreFooter()));
      return;
    }

    const shelves = [
      { id: 'vizyon', title: 'Vizyondakiler & Yeni Eklenenler' },
      { id: 'trend', title: `${p.name} Trend & Top 20` },
      { id: 'tr', title: 'Yerli Dizi & Film' },
      { id: 'anime', title: 'Anime' },
      { id: 'dublaj', title: 'Türkçe Dublaj' },
      { id: 'series', title: `Popüler ${p.name} Dizileri` },
      { id: 'movies', title: 'Gişe & Popüler Filmler' },
      { id: 'action', title: 'Aksiyon & Macera' },
      { id: 'scifi', title: 'Bilim Kurgu & Fantastik' },
      { id: 'drama', title: 'Dram & Suç' },
      { id: 'comedy', title: 'Komedi & Romantik' },
      { id: 'horror', title: 'Korku & Gerilim' },
      { id: 'animation', title: 'Animasyon & Aile' },
      { id: 'doc', title: 'Belgesel & Tarih' },
    ];
    const buildShelfList = (shId, shownSet = new Set()) => {
      const localMatches = currentItems.filter((it) => itemMatchesCat(it, shId));
      const extras = shelfExtraItems.get(shId) || [];
      let list = mergeUniqueItems(localMatches, extras, shId);
      if (shId === 'trend') {
        list = [...list].sort((a, b) => (Boolean(b.poster && String(b.poster).includes('image.tmdb.org')) - Boolean(a.poster && String(a.poster).includes('image.tmdb.org'))) || (Number(b.voteCount || 0) - Number(a.voteCount || 0)));
      } else {
        list = [...list].sort((a, b) => (Boolean(b.poster && String(b.poster).includes('image.tmdb.org')) - Boolean(a.poster && String(a.poster).includes('image.tmdb.org'))));
        const fresh = list.filter((it) => !shownSet.has(`${it.mediaType}:${it.tmdbId || it.id}`));
        const rest = list.filter((it) => shownSet.has(`${it.mediaType}:${it.tmdbId || it.id}`));
        list = [...fresh, ...rest];
      }
      return list;
    };
    const buildShelfSection = (sh, list) => h('section', { class: 'cat-section', 'data-shelf': sh.id },
      h('div', { class: 'cat-sec-head' },
        h('h3', {}, `${sh.title}`),
        h('button', {
          type: 'button',
          class: 'cat-see-all',
          onclick: () => selectCategory(sh.id),
        }, `Tümünü Gör →`)),
      h('div', { class: 'cat-shelf-row' }, ...list.slice(0, 16).map(makePoster)));

    const sections = [];
    const shownFirstInShelf = new Set();
    const sparseShelves = [];
    for (const sh of shelves) {
      const list = buildShelfList(sh.id, shownFirstInShelf);
      if (list.length < 14 && !shelfBackfillRequested.has(sh.id)) {
        sparseShelves.push(sh);
      }
      if (!list.length) continue;
      list.slice(0, 6).forEach((it) => shownFirstInShelf.add(`${it.mediaType}:${it.tmdbId || it.id}`));
      sections.push(buildShelfSection(sh, list));
    }
    const archiveTotal = Math.max(catalogTotals.totalAvailable || 0, currentItems.length);
    sections.push(
      h('section', { class: 'cat-section', 'data-shelf': 'full-archive' },
        h('div', { class: 'cat-sec-head' },
          h('h3', {}, archiveTotal > 0 ? `📚 Tüm ${p.name} Dizi ve Filmleri (${fmtCount(archiveTotal)} Arşiv)` : `📚 Tüm ${p.name} Dizi ve Filmleri`)),
        h('div', { class: 'poster-grid', id: 'cat-archive-grid' }, ...currentItems.map(makePoster)),
        makeLoadMoreFooter()));
    contentArea.replaceChildren(...sections);

    if (sparseShelves.length) {
      const mySeq = seq;
      const myCatSeq = catSeq;
      const myBfSeq = ++backfillSeq;
      sparseShelves.forEach((sh) => shelfBackfillRequested.add(sh.id));
      (async () => {
        for (let i = 0; i < sparseShelves.length; i += 4) {
          if (mySeq !== seq || myCatSeq !== catSeq || myBfSeq !== backfillSeq || activeCat !== 'all' || currentQuery || !body.isConnected) return;
          const batch = sparseShelves.slice(i, i + 4);
          const settled = await Promise.allSettled(
            batch.map((sh) =>
              api(`/api/rave/catalog?${qs({ provider: p.id, category: sh.id, page: 1 })}`, { timeout: 12000 })
                .then((data) => ({ sh, data }))
            )
          );
          if (mySeq !== seq || myCatSeq !== catSeq || myBfSeq !== backfillSeq || activeCat !== 'all' || currentQuery || !body.isConnected) return;
          for (const res of settled) {
            if (res.status !== 'fulfilled') continue;
            const { sh, data } = res.value;
            if (!Array.isArray(data?.items) || !data.items.length) continue;
            shelfExtraItems.set(sh.id, mergeUniqueItems(shelfExtraItems.get(sh.id) || [], data.items, sh.id));
            allCatalogItems = mergeUniqueItems(allCatalogItems, data.items, sh.id);
            const mergedList = buildShelfList(sh.id, new Set());
            const existingRow = contentArea.querySelector(`section[data-shelf="${sh.id}"] .cat-shelf-row`);
            if (existingRow) {
              existingRow.replaceChildren(...mergedList.slice(0, 16).map(makePoster));
            } else {
              const newSec = buildShelfSection(sh, mergedList);
              const myIdx = shelves.findIndex((s) => s.id === sh.id);
              let anchor = contentArea.querySelector('section[data-shelf="full-archive"]');
              for (let j = myIdx + 1; j < shelves.length; j += 1) {
                const candidate = contentArea.querySelector(`section[data-shelf="${shelves[j].id}"]`);
                if (candidate) { anchor = candidate; break; }
              }
              if (anchor) contentArea.insertBefore(newSec, anchor);
              else contentArea.append(newSec);
            }
          }
          updateCategoryBadges();
        }
      })().catch(() => {});
    }
  };

  const run = async (q) => {
    const mine = ++seq;
    const reqCatSeq = catSeq;
    const reqCat = activeCat;
    detailWrap.classList.add('hidden');
    mainWrap.classList.remove('hidden');
    const raw = (q || '').trim();
    if (/^https?:\/\//i.test(raw)) {
      if (pickFromUrl) { await pickFromUrl(raw, `${p.name} Videosu`); return; }
      const parsed = parseVideoUrl(raw);
      if (parsed) {
        const media = await resolveMedia(parsed, `${p.name} Videosu`);
        if (media) await pick(media);
        return;
      }
    }
    if (raw !== currentQuery) {
      queryAllItems = [];
      queryAllTotals = { totalAvailable: 0, totalTv: 0, totalMovies: 0 };
      queryCategoryCounts = null;
      warmQueryAllKey = '';
      if (raw) {
        catalogTotals = { totalAvailable: 0, totalTv: 0, totalMovies: 0 };
      } else if (baseAllTotals.totalAvailable) {
        catalogTotals = { ...baseAllTotals };
      }
    }
    currentQuery = raw;
    currentPage = 1;
    hasMorePages = true;
    loadingMore = false;
    loadMoreSeq += 1;
    contentArea.replaceChildren(spinner());
    const catData = await api(`/api/rave/catalog?${qs({ provider: p.id, q: raw, page: 1, category: activeCat === 'favs' ? 'all' : activeCat })}`, { timeout: 14000 }).catch(() => ({ items: [] }));
    if (mine !== seq || reqCatSeq !== catSeq || reqCat !== activeCat || !body.isConnected) return;
    currentItems = mergeUniqueItems([], catData.items || [], activeCat);
    if (raw) {
      if (catData.totalAvailable !== undefined) {
        catalogTotals = {
          totalAvailable: Number(catData.totalAvailable || 0),
          totalTv: Number(catData.totalTv || 0),
          totalMovies: Number(catData.totalMovies || 0),
        };
      }
      if (activeCat === 'all') {
        queryAllItems = mergeUniqueItems([], currentItems, 'all');
        if (catData.totalAvailable !== undefined) {
          queryAllTotals = { ...catalogTotals };
        }
        if (catData.categoryCounts && typeof catData.categoryCounts === 'object') {
          queryCategoryCounts = catData.categoryCounts;
        }
      } else if (!queryAllItems.length && warmQueryAllKey !== raw) {
        warmQueryAllKey = raw;
        api(`/api/rave/catalog?${qs({ provider: p.id, q: raw, category: 'all', page: 1 })}`, { timeout: 12000 })
          .then((allData) => {
            if (mine !== seq || !body.isConnected || currentQuery !== raw || queryAllItems.length || !Array.isArray(allData?.items)) return;
            queryAllItems = mergeUniqueItems([], allData.items, 'all');
            if (allData.totalAvailable !== undefined) {
              queryAllTotals = {
                totalAvailable: Number(allData.totalAvailable || 0),
                totalTv: Number(allData.totalTv || 0),
                totalMovies: Number(allData.totalMovies || 0),
              };
            }
            if (allData.categoryCounts && typeof allData.categoryCounts === 'object') {
              queryCategoryCounts = allData.categoryCounts;
            }
            updateCategoryBadges();
          })
          .catch(() => { if (warmQueryAllKey === raw) warmQueryAllKey = ''; });
      }
    } else {
      if (catData.categoryCounts && typeof catData.categoryCounts === 'object') {
        serverCategoryCounts = catData.categoryCounts;
      }
      if (catData.totalAvailable !== undefined) {
        catalogTotals = {
          totalAvailable: Number(catData.totalAvailable || 0),
          totalTv: Number(catData.totalTv || 0),
          totalMovies: Number(catData.totalMovies || 0),
        };
      }
      if (activeCat === 'all') {
        allCatalogItems = mergeUniqueItems([], currentItems, 'all');
        if (catData.totalAvailable !== undefined) {
          baseAllTotals = { ...catalogTotals };
        }
      } else if (!allCatalogItems.length && !warmAllStarted) {
        warmAllStarted = true;
        api(`/api/rave/catalog?${qs({ provider: p.id, category: 'all', page: 1 })}`, { timeout: 12000 })
          .then((allData) => {
            if (mine !== seq || !body.isConnected || currentQuery || allCatalogItems.length) {
              if (!allCatalogItems.length) warmAllStarted = false;
              return;
            }
            if (!allData?.items?.length) {
              warmAllStarted = false;
              return;
            }
            allCatalogItems = mergeUniqueItems([], allData.items, 'all');
            if (allData.totalAvailable) {
              baseAllTotals = {
                totalAvailable: allData.totalAvailable,
                totalTv: allData.totalTv || 0,
                totalMovies: allData.totalMovies || 0,
              };
            }
            if (allData.categoryCounts && typeof allData.categoryCounts === 'object') {
              serverCategoryCounts = allData.categoryCounts;
            }
            updateCategoryBadges();
          })
          .catch(() => { warmAllStarted = false; });
      }
    }
    hasMorePages = catData.hasMore !== false;
    renderCategoryView();
  };

  let debTimer = null;
  const clearBtn = h('button', {
    type: 'button',
    class: `btn ${input.value ? '' : 'hidden'}`,
    onclick: () => {
      clearTimeout(debTimer);
      input.value = '';
      clearBtn.classList.add('hidden');
      run('');
    },
  }, 'Temizle');
  input.addEventListener('input', () => {
    clearBtn.classList.toggle('hidden', !input.value.trim());
    clearTimeout(debTimer);
    const val = input.value.trim();
    if (!val || (!/^https?:\/\//i.test(val) && val.length >= 2)) {
      debTimer = setTimeout(() => run(input.value), 200);
    } else if (val.length === 1 && currentQuery.length >= 2) {
      debTimer = setTimeout(() => run(''), 200);
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(debTimer);
      run(input.value);
    }
  });
  const isAdminUser = Boolean(state.self && !state.self.isGuest && (state.self.isAdmin === true || state.self.role === 'admin'));
  mainWrap.append(
    h('div', { class: 'sel-search' }, h('span', { html: icons.search, style: { display: 'flex', opacity: .7 } }), input,
      createVoiceSearchButton({ h, icons, inputEl: input, toast, onResult: (q) => { clearTimeout(debTimer); run(q); } }),
      h('button', { class: 'btn primary', onclick: () => { clearTimeout(debTimer); run(input.value); } }, 'Ara'),
      h('button', {
        type: 'button',
        class: 'btn sm',
        id: 'btn-catalog-vizyon',
        title: isAdminUser ? 'Vizyondaki Yeni Filmleri Gör veya Yeni Film/Dizi Ekle' : 'Vizyondaki Yeni Filmleri ve Yeni Bölümleri Gör',
        onclick: () => openVizyonModal(pick, (newItem) => {
          currentItems = [newItem, ...currentItems];
          renderCategoryView();
        }),
      }, isAdminUser ? 'Vizyon & Yeni Ekle' : 'Vizyon & Yeni Bölümler'),
      clearBtn),
    catBar,
    advFilterBar,
    contentArea);
  renderAdvFilters();
  body.append(authHolder, mainWrap, detailWrap);
  refreshAuth();
}

export function openVizyonModal(pick, onAdded) {
  const isAdminUser = Boolean(state.self && !state.self.isGuest && (state.self.isAdmin === true || state.self.role === 'admin'));
  const wrap = h('div', { class: 'wl-vizyon-modal', style: { display: 'flex', flexDirection: 'column', gap: '14px', minHeight: '360px' } });
  const titleIn = h('input', { class: 'input', placeholder: 'Film veya Dizi Adı (örn: Dune: Part Three, Eşref Rüya...)', 'aria-label': 'Film veya Dizi Adı' });
  const typeSel = h('select', { class: 'input', style: { maxWidth: '140px' }, 'aria-label': 'Tür Seçimi' },
    h('option', { value: 'movie' }, '🎬 Sinema Filmi'),
    h('option', { value: 'tv' }, '📺 Dizi / Sezon'),
  );
  const yearIn = h('input', { class: 'input', placeholder: 'Yıl veya TMDB ID (opsiyonel)', style: { maxWidth: '190px' }, 'aria-label': 'Yıl veya TMDB ID' });
  const streamIn = h('input', { class: 'input', placeholder: 'Doğrudan .m3u8 / .mp4 veya Kaynak URL (opsiyonel — boşsa otomatik aranır)', 'aria-label': 'Akış veya Kaynak URL' });
  const addForm = h('div', {
    class: 'wl-vizyon-form hidden',
    style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', borderRadius: '14px', background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(56, 189, 248, 0.28)' },
  });
  const gridWrap = h('div', { class: 'poster-grid', style: { minHeight: '220px' } }, spinner());
  let closeRef = null;
  let activeVizyonFilter = 'ready';
  let cachedVizyonItems = [];
  let cachedLatestEps = [];

  const startItem = async (it, directEpisode = false) => {
    if (!pick) return;
    const itemSeason = parseNonNegSeason(it.season, null);
    if (it.mediaType === 'tv' && directEpisode && itemSeason !== null && it.episode) {
      toast(`🆕 "${it.title}" ${itemSeason}. Sezon ${it.episode}. Bölüm odada hazırlanıyor...`);
      const resolved = await resolveCatalogItem(it, { id: it.provider || 'cinema', name: 'Sinema+ Yeni Bölüm' }, itemSeason, Number(it.episode) || 1);
      if (resolved) {
        closeRef?.close?.();
        await pick(resolved);
      }
      return;
    }
    if (it.mediaType === 'tv') {
      const seriesHost = h('div', { style: { minHeight: '220px' } });
      let pickerPopup = null;
      pickerPopup = popup({ title: `📺 ${it.title} — Sezon & Bölüm Seç`, content: seriesHost, wide: true, options: [] });
      await renderSeriesPicker(
        it,
        { id: it.provider || 'cinema', name: 'Sinema+ Vizyon' },
        seriesHost,
        () => pickerPopup?.close?.(),
        async (media) => {
          pickerPopup?.close?.();
          closeRef?.close?.();
          await pick(media);
        },
        resolveCatalogItem
      );
      return;
    }
    toast(`🍿 "${it.title}" odada hazırlanıyor...`);
    const resolved = await resolveCatalogItem(it, { id: it.provider || 'cinema', name: 'Sinema+ Vizyon' });
    if (resolved) {
      closeRef?.close?.();
      await pick(resolved);
    } else if (it.streamReady === false) {
      toast(`🎟️ "${it.title}" şu an yalnızca sinema salonlarında — dijital akışa düştüğü anda otomatik aktifleşecek!`);
    }
  };

  const renderItems = (items) => {
    let list = Array.isArray(items) ? items : [];
    const isEpMode = activeVizyonFilter === 'episodes';
    if (!isEpMode) {
      if (activeVizyonFilter === 'ready') {
        const readyOnly = list.filter((x) => x.streamReady !== false);
        if (readyOnly.length) list = readyOnly;
      } else if (activeVizyonFilter === 'theatrical') {
        list = list.filter((x) => x.streamReady === false);
      }
    }
    if (!list.length) {
      gridWrap.replaceChildren(h('div', { class: 'lobby-empty' }, activeVizyonFilter === 'theatrical' ? 'Şu an yalnızca sinemada olan bekleyen film bulunmuyor; tüm vizyon içeriklerinin akışı hazır!' : 'Vizyon havuzunda henüz içerik bulunamadı.'));
      return;
    }
    gridWrap.replaceChildren(...list.slice(0, 36).map((it) => {
      const isTv = it.mediaType === 'tv';
      const itSeason = parseNonNegSeason(it.season, null);
      const epTag = (isEpMode && itSeason !== null && it.episode) ? `S${itSeason}:B${it.episode}` : '';
      const subLine = isEpMode && it.episodeTitle
        ? `${epTag} · ${it.episodeTitle}`
        : `${it.year || '2026'} · ${isTv ? 'Dizi' : 'Film'}`;
      return h('div', {
        class: 'poster-card',
        tabIndex: 0,
        role: 'button',
        'aria-label': `${it.title} (${epTag || it.year || '2026'})`,
        onclick: () => startItem(it, isEpMode),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startItem(it, isEpMode); } },
      },
        h('div', { class: 'poster-img-wrap' },
          h('img', {
            src: proxyPosterUrl(it.poster || it.backdrop || '', { ...it, mediaType: isTv ? 'tv' : 'movie' }),
            alt: it.title,
            loading: 'lazy',
            onerror: (e) => healPosterError(e.currentTarget || e.target, { ...it, mediaType: isTv ? 'tv' : 'movie' }),
          }),
          h('span', { class: 'poster-badge' }, epTag ? `🆕 ${epTag}` : (it.customRelease ? '✨ Yeni Eklendi' : (it.sourceBadge || '🍿 Vizyonda'))),
          it.rating ? h('span', { class: 'poster-rating' }, `★ ${it.rating}`) : null,
        ),
        h('div', { class: 'poster-meta' },
          h('div', { class: 'poster-title' }, it.title),
          h('div', { class: 'poster-sub' }, subLine),
        ),
      );
    }));
  };

  let vizyonSeq = 0;
  const loadVizyon = async (refresh = false) => {
    const mySeq = ++vizyonSeq;
    gridWrap.replaceChildren(spinner());
    if (activeVizyonFilter === 'episodes') {
      if (!refresh && cachedLatestEps.length) {
        renderItems(cachedLatestEps);
        return;
      }
      try {
        const epRes = await api(`/api/rave/latest-episodes${refresh ? '?refresh=1' : ''}`, { timeout: 10000 });
        if (mySeq !== vizyonSeq || !gridWrap.isConnected) return;
        cachedLatestEps = epRes?.items || [];
        renderItems(cachedLatestEps);
        if (refresh) toast(`🆕 Yeni bölümler güncellendi (${cachedLatestEps.length} güncel bölüm aktif)!`);
      } catch (e) {
        if (mySeq !== vizyonSeq || !gridWrap.isConnected) return;
        const msg = humanApiError(e, 'Yeni bölümler yüklenemedi.');
        gridWrap.replaceChildren(h('div', { class: 'lobby-empty' }, msg));
        if (refresh) toast(msg);
      }
      return;
    }
    if (!refresh && cachedVizyonItems.length) {
      renderItems(cachedVizyonItems);
      return;
    }
    try {
      const res = await api(`/api/rave/new-releases${refresh ? '?refresh=1' : ''}`, { timeout: 12000 });
      if (mySeq !== vizyonSeq || !gridWrap.isConnected) return;
      if (res?.items) {
        cachedVizyonItems = res.items;
        renderItems(cachedVizyonItems);
        if (refresh) toast(`🍿 Vizyon taraması tamamlandı (${res.items.length} film & dizi aktif)!`);
      } else {
        renderItems([]);
      }
    } catch (e) {
      if (mySeq !== vizyonSeq || !gridWrap.isConnected) return;
      const msg = humanApiError(e, 'Vizyon kataloğu yüklenemedi.');
      gridWrap.replaceChildren(h('div', { class: 'lobby-empty' }, msg));
      if (refresh) toast(msg);
    }
  };

  const submitNewRelease = async () => {
    const title = titleIn.value.trim();
    const rawYrTid = yearIn.value.trim();
    if (!title && !/^\d+$/.test(rawYrTid)) {
      toast('Lütfen film/dizi adını veya TMDB kimliğini girin.');
      return;
    }
    const isTmdbId = /^\d{3,10}$/.test(rawYrTid) && Number(rawYrTid) > 2100;
    const body = {
      title,
      mediaType: typeSel.value,
      year: !isTmdbId && /^\d{4}$/.test(rawYrTid) ? rawYrTid : '',
      tmdbId: isTmdbId ? rawYrTid : '',
      streamUrl: streamIn.value.trim(),
      sourceUrl: streamIn.value.trim(),
    };
    const subBtn = addForm.querySelector('#btn-submit-vizyon');
    if (subBtn?.disabled) return;
    if (subBtn) subBtn.disabled = true;
    toast('⏳ Yeni içerik vizyon kataloğuna ekleniyor...');
    try {
      const res = await api('/api/rave/new-releases', { method: 'POST', body });
      if (res?.ok && res.item) {
        toast(`✅ "${res.item.title}" vizyon kataloğuna eklendi!`);
        titleIn.value = '';
        yearIn.value = '';
        streamIn.value = '';
        addForm.classList.add('hidden');
        onAdded?.(res.item);
        await loadVizyon(true);
      } else {
        toast(res?.error || 'Yeni içerik ekleme şu an kenar sunucuda desteklenmiyor.');
      }
    } catch (err) {
      toast(humanApiError(err, 'İçerik eklenirken bir sorun oluştu.', 'Yeni içerik ekleme şu an kenar sunucuda desteklenmiyor.'));
    } finally {
      if (subBtn) subBtn.disabled = false;
    }
  };

  addForm.append(
    h('div', { style: { fontWeight: '700', fontSize: '0.9rem', color: '#38bdf8' } }, '➕ Yeni Vizyon Filmi veya Dizi Ekle (TMDB Otomatik Afiş & Akış Tanıma)'),
    h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, titleIn, typeSel, yearIn),
    streamIn,
    h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } },
      h('button', { type: 'button', class: 'btn sm ghost', onclick: () => addForm.classList.add('hidden') }, 'Vazgeç'),
      h('button', { type: 'button', class: 'btn sm primary', id: 'btn-submit-vizyon', onclick: submitNewRelease }, '🚀 Kataloğa Ekle'),
    ),
  );

  const topActions = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' } },
    h('div', { style: { fontSize: '0.84rem', opacity: '0.85' } }, isAdminUser ? 'Sinema salonlarındaki yeni filmler ve yeni bölüm diziler otomatik taranır veya 1 tıkla eklenir.' : 'Sinema salonlarındaki yeni filmler ve yeni bölüm diziler otomatik taranır.'),
    h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
      h('button', {
        type: 'button',
        class: 'btn sm',
        id: 'btn-scan-vizyon-now',
        onclick: () => loadVizyon(true),
      }, '🔄 Vizyonu Şimdi Tara'),
      isAdminUser ? h('button', {
        type: 'button',
        class: 'btn sm primary',
        id: 'btn-toggle-vizyon-form',
        onclick: () => addForm.classList.toggle('hidden'),
      }, '➕ Yeni Film / Dizi Ekle') : null,
    ),
  );

  const filterTabs = h('div', { class: 'wl-vizyon-tabs', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
    ...[
      ['ready', '✅ Akışı Hazır Olanlar'],
      ['episodes', '🆕 Yeni Eklenen Bölümler (S:B)'],
      ['theatrical', '🎟️ Sinemalarda (Yakında)'],
      ['all', '🌐 Tüm Vizyon Havuzu'],
    ].map(([fid, flabel]) => h('button', {
      type: 'button',
      class: `btn sm ${activeVizyonFilter === fid ? 'primary' : 'ghost'}`,
      onclick: (ev) => {
        activeVizyonFilter = fid;
        filterTabs.querySelectorAll('button').forEach((b) => {
          b.className = `btn sm ${b === ev.currentTarget ? 'primary' : 'ghost'}`;
        });
        loadVizyon(false);
      },
    }, flabel)),
  );

  wrap.append(topActions, filterTabs, isAdminUser ? addForm : null, gridWrap);
  closeRef = popup({
    title: '🍿 Vizyondakiler & Yeni Eklenen Film / Diziler (2026)',
    content: wrap,
    wide: true,
    options: [{ label: 'Kapat' }],
  });
  loadVizyon(false);
}


export async function resolveMusicItem(item, prov = { id: 'music', name: 'Müzik & Klip' }, mode = '') {
  const effectiveMode = mode || item.musicMode || (item.preferAudio ? 'audio' : 'video');
  const query = qs({
    provider: 'music',
    artist: item.artist || '',
    title: item.songTitle || item.title || '',
    videoId: item.videoId || '',
    url: item.url && /spotify\.com|deezer\.com|apple\.com|soundcloud\.com|youtube\.com/i.test(item.url) ? item.url : '',
    poster: item.poster || item.thumbnail || '',
    audioPreviewUrl: item.audioPreviewUrl || '',
    mvUrl: item.mvUrl || '',
    duration: item.duration || '',
    mode: effectiveMode,
  });
  try {
    const res = await api(`/api/rave/music-resolve?${query}`, { timeout: 14000 });
    if (res && res.ok !== false && (res.url || res.videoId)) {
      res.musicMode = effectiveMode === 'audio' ? 'audio' : 'video';
      saveMusicHistory({ ...item, ...res });
      return res;
    }
    toast(humanApiError({ status: 200, data: res }, 'Şarkı klibi veya ses akışı bulunamadı, lütfen başka bir parça dene.', 'Müzik çözümleme servisi şu an kullanılamıyor, lütfen biraz sonra tekrar dene.'));
  } catch (e) {
    toast(humanApiError(e, 'Şarkı klibi şu an çözümlenemedi, lütfen tekrar dene.', 'Müzik çözümleme servisi şu an kullanılamıyor, lütfen biraz sonra tekrar dene.'));
  }
  return null;
}

const MUSIC_CATS = [
  { id: 'all', label: '🏠 Tümü & Sana Özel' },
  { id: 'trending', label: '🔥 Trend & Top 50' },
  { id: 'tr_pop', label: '🇹🇷 Türkçe Pop' },
  { id: 'tr_rap', label: '🎤 Türkçe Rap & Drill' },
  { id: 'slow', label: '💔 Slow & Akustik' },
  { id: 'arabesk', label: '🎻 Arabesk & Damar' },
  { id: 'tr_rock', label: '🎸 Anadolu & Türkçe Rock' },
  { id: 'nostalji', label: '🕰️ 90\'lar & 2000\'ler' },
  { id: 'global_pop', label: '🌍 Yabancı Hit & Pop' },
  { id: 'phonk', label: '⚡ Phonk & Remix' },
  { id: 'global_rock', label: '🎸 Yabancı Rock & Efsaneler' },
];

export function renderMusicKind(p, body, presetQuery, pick) {
  let activeCat = 'all';
  let currentQuery = presetQuery || '';
  let seq = 0;

  const banner = h('div', { class: 'rave-account-bar free-portal-bar music-portal-bar', style: { '--prov-accent': p.accent || '#ff0033' } },
    h('div', { class: 'rab-status' },
      h('span', { class: 'rab-dot ok' }),
      h('div', { class: 'rab-info' },
        h('b', {}, `${p.name} · Klip, Şarkı Sözleri & Ortak DJ Partisi`),
        h('span', { class: 'dim' }, 'Güncel hitler, eski klasikler, son çalınanlar ve YouTube Music benzer şarkı radyosu hazır.'))),
    h('div', { class: 'rab-actions', style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      h('span', { style: { fontSize: '.74rem', fontWeight: '700', color: '#27dcc8', background: 'rgba(39,220,200,0.14)', border: '1px solid rgba(39,220,200,0.3)', padding: '4px 10px', borderRadius: '999px' } }, '🎵 Hi-Fi Klip & Plak Modu')));

  const input = h('input', { placeholder: p.placeholder || 'Şarkı, sanatçı, klip ara veya bağlantı yapıştır...', value: currentQuery, 'aria-label': `${p.name} ara` });
  const catBar = h('div', { class: 'cat-filter-bar', id: 'music-cat-bar' });
  const contentArea = h('div', { class: 'cat-content-area' });

  const fmtSec = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 195));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const makeMusicCard = (it) => {
    const verLabel = it.versionBadge || (it.isRemix ? '🎛️ Remix' : '✅ Orijinal');
    const card = h('div', { class: 'poster catalog-card music-card', role: 'button', tabindex: '0' },
      h('div', { class: 'poster-thumb-wrap' },
        h('img', { src: it.poster || it.thumbnail || '/static/watchlivo-poster.svg', alt: it.title, loading: 'lazy', onerror: (e) => { e.target.src = '/static/watchlivo-poster.svg'; } }),
        h('span', { class: 'poster-rating-badge' }, `🎵 ${fmtSec(it.duration)}`),
        h('button', {
          type: 'button',
          class: 'poster-fav-btn on music-queue-btn',
          title: 'Sıraya Ekle (Diğer Müzikler)',
          onclick: async (e) => {
            e.stopPropagation();
            toast(`➕ "${it.songTitle || it.title}" sıraya ekleniyor...`);
            const media = await resolveMusicItem(it, p);
            if (media) {
              if (state.mesh && window.vortexActions) {
                window.vortexActions.queueMusic?.(media);
              } else {
                await pick(media);
              }
            }
          },
        }, '➕')),
      h('div', { class: 'pt' }, it.songTitle || it.title),
      h('div', { class: 'offers' },
        h('span', { class: 'tr-dub-pill' }, `🎤 ${it.artist || 'Sanatçı'}`),
        h('span', { class: 'tr-sub-pill', style: it.isRemix ? { background: 'rgba(245,158,11,.22)', borderColor: '#f59e0b', color: '#fde68a' } : { background: 'rgba(99, 102, 241,.2)', borderColor: '#6366f1', color: '#a7f3d0' } }, verLabel),
        it.sourceBadge ? h('span', { class: 'tr-sub-pill' }, it.sourceBadge) : null),
      h('div', { style: { display: 'flex', gap: '4px', padding: '0 5px 6px' } },
        h('button', {
          type: 'button',
          class: 'btn primary poster-cta',
          style: { flex: '1', margin: '0', padding: '.36em .4em' },
          onclick: (e) => { e.stopPropagation(); go('video'); },
        }, it.isRemix ? '🎛️ Remix Klip' : '🎬 Klip Aç'),
        h('button', {
          type: 'button',
          class: 'btn poster-cta',
          style: { flex: '0 0 auto', width: 'auto', margin: '0', padding: '.36em .5em', background: 'rgba(255,255,255,.08)' },
          title: 'Plak / Orijinal Şarkı Modunda Dinle',
          onclick: (e) => { e.stopPropagation(); go('audio'); },
        }, '💿 Şarkı')));

    const go = async (mode = 'video') => {
      if (card.querySelector('.loading')) return;
      const l = h('div', { class: 'loading' }, h('div', { class: 'spinner' }));
      card.append(l);
      try {
        toast(`🎵 ${it.artist ? it.artist + ' — ' : ''}${it.songTitle || it.title} ${mode === 'audio' ? 'şarkısı' : 'klibi'} hazırlanıyor...`);
        const media = await resolveMusicItem(it, p, mode);
        if (media) {
          await pick(media);
          renderShelves(lastData);
        }
      } finally {
        l.remove();
      }
    };
    card.addEventListener('click', () => go('video'));
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') go('video'); });
    return card;
  };

  let lastData = { items: [], similarItems: [], shelves: [] };
  const renderCatBar = () => {
    catBar.replaceChildren(...MUSIC_CATS.map((c) => h('button', {
      type: 'button',
      class: `cat-filter-pill ${activeCat === c.id ? 'active' : ''}`,
      'data-music-cat': c.id,
      onclick: () => { activeCat = c.id; renderCatBar(); loadMusic(currentQuery); },
    }, c.label)));
  };

  const renderShelves = (data) => {
    lastData = data || lastData;
    const recentList = getMusicHistory();
    const topRecent = recentList[0] || null;
    const sections = [];

    if (!currentQuery && activeCat === 'all') {
      if (recentList.length) {
        sections.push(
          h('section', { class: 'cat-section', 'data-shelf': 'music-recent' },
            h('div', { class: 'cat-sec-head' },
              h('h3', {}, `🕘 Son Çalınanlar & Tekrar Dinle (${recentList.length})`),
              h('span', { class: 'cat-total-pill' }, '🎧 Dinleme Geçmişin')),
            h('div', { class: 'cat-shelf-row' }, ...recentList.slice(0, 12).map(makeMusicCard))));
      }

      if ((data.similarItems || []).length && topRecent) {
        sections.push(
          h('section', { class: 'cat-section', 'data-shelf': 'music-similar' },
            h('div', { class: 'cat-sec-head' },
              h('h3', {}, `✨ Son Çalınanlara Göre Benzer Müzikler (${topRecent.artist || ''} — ${topRecent.songTitle || topRecent.title || ''} Mix)`),
              h('span', { class: 'cat-total-pill' }, '📻 Benzer Şarkılar')),
            h('div', { class: 'cat-shelf-row' }, ...(data.similarItems || []).map(makeMusicCard))));
      }
    }

    for (const sh of (data.shelves || [])) {
      if (!(sh.items || []).length) continue;
      sections.push(
        h('section', { class: 'cat-section', 'data-shelf': sh.id },
          h('div', { class: 'cat-sec-head' },
            h('h3', {}, sh.title),
            activeCat === 'all' && sh.id !== 'search' && sh.id !== 'similar' ? h('button', {
              type: 'button',
              class: 'cat-see-all',
              onclick: () => { activeCat = sh.id; renderCatBar(); loadMusic(''); },
            }, 'Tümünü Gör →') : null),
          activeCat === 'all' && !currentQuery
            ? h('div', { class: 'cat-shelf-row' }, ...sh.items.map(makeMusicCard))
            : h('div', { class: 'poster-grid' }, ...sh.items.map(makeMusicCard))));
    }
    contentArea.replaceChildren(...(sections.length ? sections : [h('div', { class: 'lobby-empty' }, 'Şarkı bulunamadı.')]));
  };

  const loadMusic = async (q) => {
    const mine = ++seq;
    const raw = (q || '').trim();
    currentQuery = raw;
    if (/^https?:\/\//i.test(raw)) {
      contentArea.replaceChildren(spinner());
      const media = await resolveMusicItem({ url: raw, title: `${p.name} Parçası` }, p);
      if (mine !== seq) return;
      if (media) {
        await pick(media);
        return;
      }
      if (lastData?.shelves?.length) renderShelves(lastData);
      else contentArea.replaceChildren(h('div', { class: 'lobby-empty' }, 'Bu müzik bağlantısı çözümlenemedi.'));
      return;
    }
    contentArea.replaceChildren(spinner());
    const recent = getMusicHistory()[0] || {};
    const data = await api(`/api/rave/music-catalog?${qs({
      provider: p.id,
      category: activeCat,
      q: raw,
      recentArtist: recent.artist || '',
      recentTitle: recent.songTitle || '',
    })}`, { timeout: 14000 }).catch(() => ({ items: [], similarItems: [], shelves: [] }));
    if (mine !== seq) return;
    renderShelves(data);
  };

  let debTimer = null;
  input.addEventListener('input', () => {
    clearTimeout(debTimer);
    const val = input.value.trim();
    if (!val || (!/^https?:\/\//i.test(val) && val.length >= 2)) {
      debTimer = setTimeout(() => loadMusic(val), 380);
    }
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(debTimer); loadMusic(input.value); } });

  renderCatBar();
  body.append(
    banner,
    h('div', { class: 'sel-search' },
      h('span', { html: icons.search, style: { display: 'flex', opacity: .7 } }),
      input,
      h('button', { class: 'btn primary', onclick: () => { clearTimeout(debTimer); loadMusic(input.value); } }, 'Ara')),
    catBar,
    contentArea);
  loadMusic(currentQuery);
}

export function renderDriveKind(p, body, pick) {
  const folderInp = h('input', {
    placeholder: p.placeholder || 'Google Drive klasör veya video bağlantısı yapıştır (drive.google.com/drive/folders/...)',
    value: '',
    'aria-label': 'Google Drive klasör veya dosya bağlantısı',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); loadFolder(folderInp.value.trim()); } },
  });
  const qualityHolder = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' } });
  const listHolder = h('div', { class: 'card-grid' });
  let selectedQuality = '1080p';
  let cachedDriveItems = [];

  const renderDriveItems = (items) => {
    cachedDriveItems = items || [];
    qualityHolder.replaceChildren(
      h('span', { style: { fontSize: '.78rem', color: '#94a3b8', alignSelf: 'center', marginRight: '4px' } }, '🎞️ Çözünürlük & MKV/MP4 Akış Kalitesi:'),
      ...['1080p', '720p', '480p'].map((q) => h('button', {
        type: 'button',
        class: `provider-cat-pill ${selectedQuality === q ? 'active' : ''}`,
        onclick: () => {
          selectedQuality = q;
          renderDriveItems(cachedDriveItems);
        },
      }, `🎬 ${q} Direct Stream`))
    );
    listHolder.replaceChildren(...cachedDriveItems.map((it) => {
        const qObj = (it.qualities || []).find((x) => String(x.label || '').toLowerCase().startsWith(selectedQuality.toLowerCase())) || (it.qualities || [])[0] || { url: it.url };
        return videoCard({
          provider: 'direct',
          streamType: 'mp4',
          videoId: it.id,
          url: qObj.url || it.url,
          title: `${it.title} [${selectedQuality}]`,
          channel: `Google Drive · ${it.size || 'HD'}`,
          thumbnail: it.thumbnail || '/static/watchlivo-poster.svg',
          duration: it.duration || 0,
        }, pick);
      }));
  };

  let driveSeq = 0;
  const loadFolder = async (rawUrl = '') => {
    const mySeq = ++driveSeq;
    listHolder.replaceChildren(spinner());
    try {
      const res = await api(`/api/rave/gdrive-folder?${qs({ url: rawUrl })}`, { timeout: 12000 });
      if (mySeq !== driveSeq || !listHolder.isConnected) return;
      const items = res?.items || res?.presets || [];
      if (res?.ok === false || !items.length) {
        qualityHolder.replaceChildren();
        listHolder.replaceChildren(h('div', { class: 'lobby-empty' }, res?.error || 'Bu Google Drive klasöründe oynatılabilir video bulunamadı.'));
        return;
      }
      renderDriveItems(items);
    } catch (e) {
      if (mySeq !== driveSeq || !listHolder.isConnected) return;
      qualityHolder.replaceChildren();
      const msg = humanApiError(
        e,
        'Google Drive klasörü okunamadı.',
        'Google Drive klasör tarama şu an kenar sunucuda kullanılamıyor; tekil dosya bağlantısı (/file/d/...) yapıştırabilirsiniz.'
      );
      toast(msg);
      listHolder.replaceChildren(h('div', { class: 'lobby-empty' }, msg));
    }
  };

  body.append(
    renderAccountBar(p, () => loadFolder(folderInp.value.trim())),
    h('div', { class: 'sel-search' },
      h('span', { html: icons.link, style: { display: 'flex', opacity: .7 } }),
      folderInp,
      h('button', {
        class: 'btn primary',
        onclick: () => {
          const val = folderInp.value.trim();
          if (!val) { folderInp.focus(); toast('Lütfen bir Google Drive klasör veya dosya bağlantısı yapıştırın'); return; }
          loadFolder(val);
        },
      }, '📂 Klasörü / Videoyu Aç')),
    qualityHolder,
    listHolder
  );
  listHolder.replaceChildren(h('div', { class: 'lobby-empty' }, 'Google Drive klasör veya video bağlantısını yukarıya yapıştırıp "Klasörü / Videoyu Aç" butonuna tıklayın.'));
}

export function renderRaveDjKind(p, body, pick) {
  const trackAInp = h('input', {
    class: 'input',
    placeholder: '1. Şarkı adı veya YouTube URL girin...',
    value: '',
  });
  const trackBInp = h('input', {
    class: 'input',
    placeholder: '2. Şarkı adı veya YouTube URL girin...',
    value: '',
  });
  const statusBox = h('div', { style: { marginTop: '10px' } });
  const presetGrid = h('div', { class: 'card-grid', style: { marginTop: '12px' } });

  const createMashup = async (aVal, bVal) => {
    const qA = (aVal ?? trackAInp.value).trim();
    const qB = (bVal ?? trackBInp.value).trim();
    if (!qA || !qB) {
      toast('Lütfen Mashup için iki şarkı adı veya linki girin');
      return;
    }
    statusBox.replaceChildren(spinner());
    try {
      const res = await api('/api/rave/ravedj-mashup', {
        method: 'POST',
        body: { trackA: qA, trackB: qB },
        timeout: 15000,
      });
      if (res?.mashup) {
        toast(`🎧 Watchlivo DJ Mashup hazır: ${res.mashup.title}`);
        await pick(res.mashup);
      } else {
        toast(res?.error || 'Watchlivo DJ Mashup oluşturulamadı.');
      }
    } catch (e) {
      toast(humanApiError(e, 'Watchlivo DJ Mashup oluşturulamadı, lütfen tekrar dene.', 'Watchlivo DJ Mashup motoru şu an kenar sunucuda kullanılamıyor.'));
    } finally {
      statusBox.replaceChildren();
    }
  };

  presetGrid.replaceChildren(spinner());
  api('/api/rave/ravedj-trending').then((res) => {
    const items = res?.items || res?.presets || [];
    if (!items.length || res?.ok === false) {
      presetGrid.replaceChildren(h('div', { class: 'lobby-empty' }, res?.error || 'Hazır DJ şablonu bulunamadı.'));
      return;
    }
    presetGrid.replaceChildren(...items.map((it) => h('div', {
      class: 'vcard',
      role: 'button',
      tabindex: '0',
      onclick: async () => {
        if (it.url && /^https?:\/\//i.test(it.url)) {
          toast(`🎧 RaveDJ Mix başlatılıyor: ${it.title}`);
          await pick({ provider: 'direct', streamType: 'mp4', url: it.url, title: it.title, thumbnail: it.thumbnail || '/static/watchlivo-poster.svg', channel: it.channel || 'Watchlivo DJ', duration: it.duration || 0 });
        } else if (it.trackA || it.trackB) {
          await createMashup(it.trackA || it.title, it.trackB || '');
        }
      },
    },
      h('div', { class: 'vcard-thumb', style: { background: 'linear-gradient(135deg,#ec4899,#6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '110px', fontSize: '2rem', position: 'relative', overflow: 'hidden' } },
        it.thumbnail ? h('img', { src: it.thumbnail, alt: it.title, style: { width: '100%', height: '100%', objectFit: 'cover' }, onerror: (e) => { e.target.remove(); } }) : '🎧',
        it.bpm ? h('span', { class: 'vcard-dur' }, `${it.bpm} BPM`) : null),
      h('div', { class: 'vcard-info' },
        h('div', { class: 'vcard-title' }, it.title),
        h('div', { class: 'vcard-sub' }, it.channel || (it.trackA && it.trackB ? `${it.trackA} × ${it.trackB}` : 'RaveDJ Mix'))))));
  }).catch((e) => {
    presetGrid.replaceChildren(h('div', { class: 'lobby-empty' }, humanApiError(e, 'Hazır DJ şablonları yüklenemedi.', 'Watchlivo DJ şablonları şu an kenar sunucuda kullanılamıyor.')));
  });

  body.append(
    h('div', {
      style: {
        padding: '16px', borderRadius: '16px',
        background: 'linear-gradient(135deg, rgba(236,72,153,0.16), rgba(99,102,241,0.16))',
        border: '1px solid rgba(236,72,153,0.35)', marginBottom: '14px',
      },
    },
      h('div', { style: { fontWeight: '800', fontSize: '1rem', color: '#f8fafc', marginBottom: '6px' } }, '🎧 Watchlivo DJ AI Mashup & Çift Şarkı Mix Motoru'),
      h('div', { style: { fontSize: '.82rem', color: '#cbd5e1', marginBottom: '12px' } },
        'İki farklı şarkıyı veya YouTube bağlantısını seç; Watchlivo DJ yapay zeka BPM & vokal-ritim sentezleyici ile anında ortak Mashup oluşturup odada başlat!'),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginBottom: '12px' } },
        trackAInp,
        trackBInp),
      h('button', {
        type: 'button',
        class: 'btn primary',
        onclick: () => createMashup(trackAInp.value.trim(), trackBInp.value.trim()),
      }, '⚡ AI Mashup Oluştur & Odaya Yansıt'),
      statusBox),
    h('div', { class: 'section-head' }, h('h2', {}, '🔥 Popüler Watchlivo DJ Mashup Şablonları')),
    presetGrid
  );
}



// ============================================================================
// RAVE-PARITY HBO MAX PORTAL & DIRECT IN-APP LINK/TITLE SELECTOR
// ============================================================================
export function openTvSeriesModal(tvItem, tvProv, pickFn) {
  const box = h('div', { style: { minHeight: '340px' } });
  const modalRef = popup({
    title: `📺 ${tvItem.title} — Sezon & Bölüm Seç`,
    content: box,
    wide: true,
    options: [{ label: 'Kapat' }],
  });
  renderSeriesPicker(
    tvItem,
    tvProv || getProvider('cinema') || { id: 'cinema', name: 'Sinema, Dizi & Anime+' },
    box,
    () => modalRef?.close?.(),
    async (media) => {
      modalRef?.close?.();
      if (pickFn) await pickFn(media);
    },
    resolveCatalogItem
  );
}

