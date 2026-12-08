// Pure helper utilities extracted from controls.js for modularity and maintainability.

export const VIDEO_FILTERS = {
  normal: { label: '🎬 Standart (Orijinal)', css: 'none' },
  hdr:    { label: '✨ Sinema HDR (Canlı Kontrast)', css: 'contrast(1.14) saturate(1.22) brightness(1.03)' },
  vivid:  { label: '💎 IMAX Canlı & Keskin', css: 'contrast(1.18) saturate(1.3) brightness(1.05)' },
  anime:  { label: '🎨 Anime & Çizgi Dizi Canlı', css: 'contrast(1.12) saturate(1.36) brightness(1.04)' },
  night:  { label: '🌙 Gece Modu (Göz Koruma)', css: 'sepia(0.18) brightness(0.88) contrast(0.96)' },
  vhs:    { label: '📼 Retro VHS / 90lar', css: 'contrast(1.15) saturate(0.82) sepia(0.22) hue-rotate(-6deg)' },
};

export function toProxiedPoster(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || s.startsWith('data:') || s.startsWith('blob:')) return s;
  if (typeof location !== 'undefined' && s.startsWith(location.origin)) return s;
  return /^https?:\/\//i.test(s) ? `/api/rave/poster?url=${encodeURIComponent(s)}` : s;
}

export function formatOpenInProvider(name) {
  const n = String(name || 'Orijinal').trim();
  const map = {
    'Netflix': "Netflix'te Aç",
    'Disney+': "Disney+'ta Aç",
    'Prime Video': "Prime Video'da Aç",
    'Max': "Max'te Aç",
    'Apple TV+': "Apple TV+'ta Aç",
    'Exxen': "Exxen'de Aç",
    'BluTV': "BluTV'de Aç",
    'GAİN': "GAİN'de Aç",
    'TOD': "TOD'da Aç",
    'tabii': "tabii'de Aç",
    'TV+': "TV+'ta Aç",
    'puhutv': "puhutv'de Aç",
    'MUBI': "MUBI'de Aç",
    'Crunchyroll': "Crunchyroll'da Aç",
    'YouTube': "YouTube'da Aç",
    'Twitch': "Twitch'te Aç",
    'Kick': "Kick'te Aç",
  };
  if (map[n]) return map[n];
  if (/[eiöü]$/i.test(n)) return `${n}'de Aç`;
  return `${n}'da Aç`;
}
