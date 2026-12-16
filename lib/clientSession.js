'use client';

/**
 * Lấy user đăng nhập hiện tại (phía trình duyệt), GỘP các lần gọi trùng nhau.
 * Header, MobileUserBar, MovieComments, AuthBanner… đều cần biết đã đăng nhập chưa;
 * trước đây mỗi component tự gọi /api/auth/session → 4 request/lần tải trang, làm CDN Hostinger
 * dễ chấm điểm "bot" (hay gặp trên điện thoại 4G chung IP) và bật trang kiểm tra trình duyệt.
 * Giờ chỉ 1 request; kết quả dùng lại trong vài giây.
 */
const TTL_MS = 5000;
let inflight = null;
let cachedAt = 0;
let cachedUser = null;

export function getSessionUser({ fresh = false } = {}) {
  if (!fresh && inflight) return inflight;
  if (!fresh && cachedAt && Date.now() - cachedAt < TTL_MS) return Promise.resolve(cachedUser);
  inflight = fetch('/api/auth/session', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : { user: null }))
    .then((d) => (d && d.user && d.user.id ? d.user : null))
    .catch(() => null)
    .then((user) => {
      cachedUser = user;
      cachedAt = Date.now();
      inflight = null;
      return user;
    });
  return inflight;
}
