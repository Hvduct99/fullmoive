import { preconnect, prefetchDNS, preload } from 'react-dom';

/**
 * Máy chủ video (vd a.kvp1202.com) có DNS là chuỗi CNAME TTL rất ngắn (3–5 phút):
 * lần tra cứu đầu mất tới ~4 giây (đo thực tế), sau đó chỉ ~0.01s. Điện thoại gần như luôn tra lại
 * từ đầu → phim chờ lâu mới chạy. Ta bảo trình duyệt tra DNS + mở kết nối SỚM NHẤT có thể
 * (thẻ <link> trong <head>, chạy song song lúc tải trang), không đợi player khởi động.
 *
 * Gọi trong Server Component; React đưa các thẻ này vào <head>.
 */
function originOf(url) {
  try { return new URL(url).origin; } catch { return null; }
}

/** Các máy chủ video của phim (tối đa 4), ưu tiên tập đầu mỗi server. */
export function videoOrigins(movie) {
  const set = new Set();
  for (const server of movie?.episodes || []) {
    for (const ep of server.server_data || []) {
      const o = originOf(ep.link_m3u8);
      if (o) set.add(o);
      if (set.size >= 4) return [...set];
    }
  }
  return [...set];
}

/** Trang thông tin phim: hâm nóng DNS + kết nối trong lúc người xem đọc thông tin. */
export function warmVideoHosts(movie) {
  for (const o of videoOrigins(movie)) {
    prefetchDNS(o);
    preconnect(o, { crossOrigin: 'anonymous' });
  }
}

/** Trang xem: mở kết nối + tải sẵn playlist của tập đang xem ngay khi HTML về. */
export function preloadEpisode(episode) {
  const url = episode?.link_m3u8;
  const o = originOf(url);
  if (!o) return;
  prefetchDNS(o);
  preconnect(o, { crossOrigin: 'anonymous' });
  preload(url, { as: 'fetch', crossOrigin: 'anonymous' });
}
