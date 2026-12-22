'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, RotateCw } from 'lucide-react';
import { stripAds } from '../lib/hlsAdFilter';

/**
 * Trình phát phim chính: phát thẳng link .m3u8 bằng hls.js trong thẻ <video> của trang.
 *
 * Trước đây dùng iframe player.phimapi.com: thêm 1 trang + JW Player + quảng cáo Google + tracking
 * (~16 request, nhiều tên miền). Trên điện thoại (CPU yếu, 4G) mất gấp đôi thời gian mới hiện hình
 * (đo giả lập: 4.8s so với 2.3s). Player này bỏ hết phần đó, tự lọc quảng cáo chèn trong luồng
 * và nhớ vị trí đang xem.
 *
 * Trình duyệt không dùng được hls.js (iOS < 17.1…) hoặc luồng lỗi → tự chuyển về iframe cũ.
 */

// Bắt đầu tải hls.js NGAY khi file này được nạp (song song với hydrate), không đợi useEffect.
let hlsModule = null;
function loadHls() {
  if (!hlsModule) hlsModule = import('hls.js/dist/hls.light.mjs').then((m) => m.default);
  return hlsModule;
}
if (typeof window !== 'undefined') loadHls().catch(() => { hlsModule = null; });

const POS_PREFIX = 'gz_pos:';

function readPos(key) {
  try { return Number(localStorage.getItem(POS_PREFIX + key)) || 0; } catch { return 0; }
}
function writePos(key, sec) {
  try {
    if (sec > 0) localStorage.setItem(POS_PREFIX + key, String(Math.floor(sec)));
    else localStorage.removeItem(POS_PREFIX + key);
  } catch { /* bộ nhớ trình duyệt bị chặn */ }
}

const QUALITY_KEY = 'gz_quality'; // chiều cao (vd "720") hoặc "auto"
const SEEK_STEP = 10; // phím ← → tua 10 giây

/** Nhãn chất lượng theo chiều cao THẬT của luồng (không tự đặt tên). */
export function qualityName(h) {
  if (!h) return '';
  if (h >= 2100) return '4K';
  if (h >= 1400) return '2K';
  if (h >= 1000) return '1080p';
  if (h >= 700) return '720p';
  if (h >= 460) return '480p';
  if (h >= 340) return '360p';
  return h + 'p';
}
function qualityBadge(h) {
  if (h >= 2100) return '2160p';
  if (h >= 1400) return '1440p';
  if (h >= 1000) return 'Full HD';
  if (h >= 700) return 'HD';
  return '';
}

function readQuality() {
  try { return localStorage.getItem(QUALITY_KEY) || 'auto'; } catch { return 'auto'; }
}
function writeQuality(v) {
  try { localStorage.setItem(QUALITY_KEY, String(v)); } catch { /* bỏ qua */ }
}

/** Danh sách mức chất lượng từ hls.levels: mỗi chiều cao 1 mục (bitrate cao nhất), cao → thấp. */
function buildLevels(levels) {
  const byHeight = new Map();
  (levels || []).forEach((l, index) => {
    const height = l.height || 0;
    const cur = byHeight.get(height);
    if (!cur || (l.bitrate || 0) > cur.bitrate) byHeight.set(height, { index, height, bitrate: l.bitrate || 0 });
  });
  return [...byHeight.values()].sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
}

function fmt(sec) {
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
  const mm = String(m).padStart(h ? 2 : 1, '0'), ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export default function FastPlayer({ src, embed, poster, resumeKey }) {
  const videoRef = useRef(null);
  const [mode, setMode] = useState(src ? 'hls' : 'embed'); // 'hls' | 'embed'
  const [loading, setLoading] = useState(true);
  const [resumedAt, setResumedAt] = useState(0);
  const hlsRef = useRef(null);
  const [levels, setLevels] = useState([]); // [{ index, height, bitrate }]
  const [quality, setQuality] = useState('auto'); // 'auto' | index (số)
  const [playingHeight, setPlayingHeight] = useState(0);
  const [flash, setFlash] = useState(null); // hiệu ứng "+10s"
  const flashTimer = useRef(null);

  // Đổi tập → về lại player chính
  useEffect(() => { setMode(src ? 'hls' : 'embed'); }, [src]);

  useEffect(() => {
    if (mode !== 'hls') return;
    const video = videoRef.current;
    if (!video || !src) return;
    let hls = null;
    let watchdog = null;
    let cancelled = false;
    setLoading(true);
    setResumedAt(0);
    setLevels([]);
    setQuality('auto');
    setPlayingHeight(0);

    const saved = resumeKey ? readPos(resumeKey) : 0;
    const startAt = saved > 15 ? saved - 3 : 0;
    const fallback = () => { if (!cancelled) setMode('embed'); };

    const onReady = () => setLoading(false);
    const onWaiting = () => setLoading(true);
    let lastSave = 0;
    const onTime = () => {
      if (!resumeKey) return;
      const now = Date.now();
      if (now - lastSave < 5000) return;
      lastSave = now;
      const d = video.duration;
      // Gần hết phim → xoá vị trí (lần sau xem từ đầu)
      writePos(resumeKey, d && video.currentTime > d - 60 ? 0 : video.currentTime);
    };
    video.addEventListener('playing', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('timeupdate', onTime);

    loadHls().then((Hls) => {
      if (cancelled) return;
      if (!Hls || !Hls.isSupported()) { fallback(); return; }

      const coarse = window.matchMedia?.('(pointer: coarse)').matches;
      const Base = Hls.DefaultConfig.loader;
      class AdFreeLoader extends Base {
        load(context, config, callbacks) {
          if (context.type === 'manifest' || context.type === 'level') {
            const ok = callbacks.onSuccess;
            callbacks.onSuccess = (res, stats, ctx, net) => {
              if (res && typeof res.data === 'string') res.data = stripAds(res.data);
              ok(res, stats, ctx, net);
            };
          }
          super.load(context, config, callbacks);
        }
      }

      hls = new Hls({
        pLoader: AdFreeLoader,
        startPosition: startAt || -1,
        startFragPrefetch: true,
        // Tải trước nhiều hơn: máy tính 2 phút, điện thoại 1 phút (giới hạn bộ nhớ trình duyệt)
        maxBufferLength: coarse ? 60 : 120,
        maxMaxBufferLength: 600,
        maxBufferSize: (coarse ? 60 : 150) * 1000 * 1000,
        backBufferLength: 30,
        fragLoadingMaxRetry: 6,
        manifestLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 3,
      });
      let mediaRetry = 0;
      let netRetry = 0;
      let gotFragment = false;
      hls.on(Hls.Events.FRAG_LOADED, () => { gotFragment = true; });
      // Chưa tải được đoạn phim nào sau 20s → nguồn có vấn đề với player này, chuyển sang dự phòng
      watchdog = setTimeout(() => { if (!gotFragment) fallback(); }, 20000);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        // Lỗi tải playlist: hls.js đã tự thử lại, startLoad() không tải lại playlist → chuyển dự phòng ngay
        const playlistError = /manifest|level/i.test(String(data.details || ''));
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !playlistError && netRetry < 3) {
          netRetry += 1;
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetry < 2) {
          mediaRetry += 1;
          hls.recoverMediaError();
        } else {
          fallback();
        }
      });
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (startAt) setResumedAt(startAt);
        const list = buildLevels(hls.levels);
        setLevels(list);
        // Áp dụng chất lượng đã chọn lần trước (mức cao nhất không vượt quá mức đã chọn)
        const pref = readQuality();
        if (list.length > 1 && pref !== 'auto') {
          const want = Number(pref);
          const pick = list.find((l) => l.height <= want) || list[list.length - 1];
          hls.loadLevel = pick.index;
          setQuality(pick.index);
        }
        if (list.length === 1) setPlayingHeight(list[0].height);
        video.play().catch(() => setLoading(false)); // không tự phát được (chính sách trình duyệt) → chờ bấm play
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
        setPlayingHeight(hls.levels[data.level]?.height || 0);
      });
      // iOS 17.1+ (ManagedMediaSource) cần tắt AirPlay mới cho phát qua hls.js
      if (window.ManagedMediaSource) video.disableRemotePlayback = true;
      hls.loadSource(src);
      hls.attachMedia(video);
    }).catch(fallback);

    return () => {
      cancelled = true;
      clearTimeout(watchdog);
      video.removeEventListener('playing', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('timeupdate', onTime);
      if (resumeKey && video.currentTime > 15) {
        const d = video.duration;
        writePos(resumeKey, d && video.currentTime > d - 60 ? 0 : video.currentTime);
      }
      if (hls) hls.destroy();
      hlsRef.current = null;
      video.removeAttribute('src');
      video.load();
    };
  }, [mode, src, resumeKey]);

  const seekBy = useCallback((delta) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration)) return;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.25, v.currentTime + delta));
    clearTimeout(flashTimer.current);
    setFlash({ text: (delta > 0 ? '+' : '−') + Math.abs(delta) + 's', side: delta > 0 ? 'right' : 'left', id: Date.now() });
    flashTimer.current = setTimeout(() => setFlash(null), 650);
  }, []);

  // Phím ← → tua đúng 10 giây (chặn bước tua mặc định của trình duyệt)
  useEffect(() => {
    if (mode !== 'hls') return;
    const onKey = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      seekBy(e.key === 'ArrowRight' ? SEEK_STEP : -SEEK_STEP);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mode, seekBy]);

  useEffect(() => () => clearTimeout(flashTimer.current), []);

  const changeQuality = (value) => {
    const hls = hlsRef.current;
    if (!hls) return;
    if (value === 'auto') {
      hls.currentLevel = -1;
      setQuality('auto');
      writeQuality('auto');
      return;
    }
    const index = Number(value);
    const lvl = levels.find((l) => l.index === index);
    hls.currentLevel = index; // đổi ngay (xoá bộ đệm mức cũ)
    setQuality(index);
    if (lvl) writeQuality(lvl.height);
    // Đang tạm dừng: khung hình cũ vẫn đứng yên → vẽ lại khi đoạn của mức mới đã vào bộ đệm
    const v = videoRef.current;
    if (v && v.paused) {
      const Events = hls.constructor.Events;
      const redraw = () => {
        hls.off(Events.FRAG_BUFFERED, redraw);
        if (v.paused) v.currentTime = v.currentTime;
      };
      hls.on(Events.FRAG_BUFFERED, redraw);
    }
  };

  const restart = () => {
    const v = videoRef.current;
    if (v) { v.currentTime = 0; v.play().catch(() => {}); }
    if (resumeKey) writePos(resumeKey, 0);
    setResumedAt(0);
  };

  return (
    <div className="mb-6">
      <div className="relative w-full aspect-video bg-black rounded-lg overflow-hidden shadow-lg border border-gray-800">
        {mode === 'hls' ? (
          <>
            <video
              ref={videoRef}
              poster={poster}
              controls
              playsInline
              preload="auto"
              className="absolute inset-0 w-full h-full bg-black"
            />
            {loading && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin" />
              </div>
            )}
            {flash && (
              <div
                key={flash.id}
                className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${flash.side === 'right' ? 'right-[12%]' : 'left-[12%]'} bg-black/65 text-white font-bold text-lg rounded-full px-4 py-2`}
              >
                {flash.text}
              </div>
            )}
            {resumedAt > 0 && (
              <div className="absolute top-2 left-2 right-2 flex justify-center">
                <div className="flex items-center gap-2 bg-black/75 text-white text-xs sm:text-sm rounded-full pl-3 pr-1 py-1 border border-gray-700">
                  <span>Xem tiếp từ {fmt(resumedAt)}</span>
                  <button onClick={restart} className="px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25">Xem từ đầu</button>
                  <button onClick={() => setResumedAt(0)} className="px-2 py-0.5 rounded-full hover:bg-white/15" aria-label="Đóng">✕</button>
                </div>
              </div>
            )}
          </>
        ) : (
          <iframe
            src={embed}
            frameBorder="0"
            allowFullScreen
            className="absolute top-0 left-0 w-full h-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 mt-2">
        {mode === 'hls' && (
          <div className="flex items-center gap-1.5">
            {[-30, -10, 10, 30].map((d) => (
              <button
                key={d}
                onClick={() => seekBy(d)}
                title={(d > 0 ? 'Tua tới ' : 'Tua lại ') + Math.abs(d) + ' giây'}
                className="flex items-center gap-1 text-xs sm:text-sm text-gray-200 bg-gray-800 hover:bg-gray-700 active:bg-gray-600 rounded px-2.5 py-1.5"
              >
                {d < 0 && <RotateCcw size={14} />}
                <span>{Math.abs(d)}s</span>
                {d > 0 && <RotateCw size={14} />}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 ml-auto">
          {mode === 'hls' && levels.length > 0 && (
            <label className="flex items-center gap-1.5 text-xs sm:text-sm text-gray-300">
              <span>Chất lượng</span>
              <select
                value={String(quality)}
                onChange={(e) => changeQuality(e.target.value)}
                disabled={levels.length < 2}
                title={levels.length < 2 ? 'Nguồn phim này chỉ phát hành 1 mức chất lượng' : 'Chọn chất lượng'}
                className="bg-gray-800 text-gray-100 rounded px-2 py-1.5 border border-gray-700 disabled:opacity-100 disabled:cursor-default"
              >
                {levels.length > 1 && (
                  <option value="auto">Tự động{playingHeight && quality === 'auto' ? ` (${qualityName(playingHeight)})` : ''}</option>
                )}
                {levels.map((l) => (
                  <option key={l.index} value={String(l.index)}>
                    {qualityName(l.height) || Math.round(l.bitrate / 1000) + ' kbps'}{qualityBadge(l.height) ? ' ' + qualityBadge(l.height) : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {src && embed && (
            <button
              onClick={() => setMode(mode === 'hls' ? 'embed' : 'hls')}
              className="text-xs text-gray-400 hover:text-white bg-gray-800/70 hover:bg-gray-700 rounded px-3 py-1.5"
            >
              {mode === 'hls' ? 'Đổi player dự phòng' : 'Quay lại player nhanh'}
            </button>
          )}
        </div>
      </div>
      {mode === 'hls' && levels.length === 1 && (
        <p className="mt-1 text-[11px] text-gray-500 text-right">Nguồn phim này chỉ phát hành bản {qualityName(levels[0].height)}.</p>
      )}
    </div>
  );
}
