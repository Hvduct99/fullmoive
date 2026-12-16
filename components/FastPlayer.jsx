'use client';

import { useEffect, useRef, useState } from 'react';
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
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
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
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (startAt) setResumedAt(startAt);
        video.play().catch(() => setLoading(false)); // không tự phát được (chính sách trình duyệt) → chờ bấm play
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
      video.removeAttribute('src');
      video.load();
    };
  }, [mode, src, resumeKey]);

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
      {src && embed && (
        <div className="flex justify-end mt-2">
          <button
            onClick={() => setMode(mode === 'hls' ? 'embed' : 'hls')}
            className="text-xs text-gray-400 hover:text-white bg-gray-800/70 hover:bg-gray-700 rounded px-3 py-1"
          >
            {mode === 'hls' ? 'Không xem được? Đổi sang player dự phòng' : 'Quay lại player nhanh'}
          </button>
        </div>
      )}
    </div>
  );
}
