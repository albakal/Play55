import heroBannerImg from '../assets/images/hero_banner_store_1795812501251.jpg';
import iconAtlasImg from '../assets/images/app_icon_atlas_1795812501468.jpg';
import iconQalamImg from '../assets/images/app_icon_qalam_1795812502461.jpg';
import iconSadaImg from '../assets/images/app_icon_sada_1795812502435.jpg';
import promoProductivityImg from '../assets/images/promo_screen_productivity_1795812503448.jpg';
import promoAudioImg from '../assets/images/promo_screen_audio_1795812504131.jpg';
import type { ReviewItem, StoreApp } from '../types.ts';
import { resolveStorePath } from '../utils/shareLink.ts';

export const BUNDLED_HERO_BANNER = heroBannerImg;
export const BUNDLED_PROMO_FALLBACK = promoProductivityImg;

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const ICON_NABD = svgDataUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0F766E"/><stop offset="100%" stop-color="#0D9488"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><path d="M24 68h16l10-26 14 44 12-30 8 12h20" fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
);

const ICON_BAYAN = svgDataUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1D4ED8"/><stop offset="100%" stop-color="#2563EB"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><path d="M32 36c0-4.4 3.6-8 8-8h48c4.4 0 8 3.6 8 8v56c0 4.4-3.6 8-8 8H40c-4.4 0-8-3.6-8-8V36z" fill="none" stroke="#FFFFFF" stroke-width="7"/><path d="M48 48h32M48 64h24M48 80h18" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/></svg>'
);

const ICON_LENS = svgDataUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#18181B"/><stop offset="100%" stop-color="#3F3F46"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><circle cx="64" cy="64" r="28" fill="none" stroke="#FFFFFF" stroke-width="7"/><circle cx="64" cy="64" r="12" fill="#34D399"/><circle cx="88" cy="40" r="4.5" fill="#FFFFFF"/></svg>'
);

export const DEFAULT_APP_ICON = ICON_NABD;

const ASSET_MAP: Record<string, string> = {
  '/src/assets/images/hero_banner_store_1795812501251.jpg': heroBannerImg,
  './src/assets/images/hero_banner_store_1795812501251.jpg': heroBannerImg,
  '/media/store/hero_banner_store_1795812501251.jpg': heroBannerImg,
  './media/store/hero_banner_store_1795812501251.jpg': heroBannerImg,
  '/src/assets/images/app_icon_atlas_1795812501468.jpg': iconAtlasImg,
  './src/assets/images/app_icon_atlas_1795812501468.jpg': iconAtlasImg,
  '/media/store/app_icon_atlas_1795812501468.jpg': iconAtlasImg,
  './media/store/app_icon_atlas_1795812501468.jpg': iconAtlasImg,
  '/src/assets/images/app_icon_qalam_1795812502461.jpg': iconQalamImg,
  './src/assets/images/app_icon_qalam_1795812502461.jpg': iconQalamImg,
  '/media/store/app_icon_qalam_1795812502461.jpg': iconQalamImg,
  './media/store/app_icon_qalam_1795812502461.jpg': iconQalamImg,
  '/src/assets/images/app_icon_sada_1795812502435.jpg': iconSadaImg,
  './src/assets/images/app_icon_sada_1795812502435.jpg': iconSadaImg,
  '/media/store/app_icon_sada_1795812502435.jpg': iconSadaImg,
  './media/store/app_icon_sada_1795812502435.jpg': iconSadaImg,
  '/src/assets/images/promo_screen_productivity_1795812503448.jpg': promoProductivityImg,
  './src/assets/images/promo_screen_productivity_1795812503448.jpg': promoProductivityImg,
  '/media/store/promo_screen_productivity_1795812503448.jpg': promoProductivityImg,
  './media/store/promo_screen_productivity_1795812503448.jpg': promoProductivityImg,
  '/src/assets/images/promo_screen_audio_1795812504131.jpg': promoAudioImg,
  './src/assets/images/promo_screen_audio_1795812504131.jpg': promoAudioImg,
  '/media/store/promo_screen_audio_1795812504131.jpg': promoAudioImg,
  './media/store/promo_screen_audio_1795812504131.jpg': promoAudioImg,
  '/api/brand-icon/nabd': ICON_NABD,
  './api/brand-icon/nabd': ICON_NABD,
  '/media/store/brand_nabd.svg': ICON_NABD,
  './media/store/brand_nabd.svg': ICON_NABD,
  '/api/brand-icon/bayan': ICON_BAYAN,
  './api/brand-icon/bayan': ICON_BAYAN,
  '/media/store/brand_bayan.svg': ICON_BAYAN,
  './media/store/brand_bayan.svg': ICON_BAYAN,
  '/api/brand-icon/lens': ICON_LENS,
  './api/brand-icon/lens': ICON_LENS,
  '/media/store/brand_lens.svg': ICON_LENS,
  './media/store/brand_lens.svg': ICON_LENS,
};

export function resolveAssetUrl(url: string): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (ASSET_MAP[trimmed]) return ASSET_MAP[trimmed];

  if (/^(data:|blob:|https?:\/\/)/i.test(trimmed)) {
    return trimmed;
  }

  const normalized = trimmed.replace(/^\/(?:Play55|Omran-?play-?store)(?=\/)/i, '');
  if (ASSET_MAP[normalized]) return ASSET_MAP[normalized];

  if (normalized.startsWith('/uploads/') || normalized.startsWith('uploads/')) {
    return resolveStorePath(normalized);
  }
  if (normalized.startsWith('/media/') || normalized.startsWith('media/')) {
    return resolveStorePath(normalized);
  }
  if (normalized.startsWith('/assets/') || normalized.startsWith('assets/')) {
    return resolveStorePath(normalized);
  }
  return normalized;
}

// All fake/placeholder apps removed; only real developer-published apps appear in Omran play store.
export const FALLBACK_APPS: StoreApp[] = [];
export const FALLBACK_REVIEWS: Record<string, ReviewItem[]> = {};
