import { NextResponse } from 'next/server';

/**
 * CDN Hostinger (hcdn) chặn khách bị chấm điểm "giống bot" bằng trang "Checking your browser…":
 * đợi cứng 3 giây, giải JS rồi TẢI LẠI trang. Vượt qua xong, CDN đặt cookie `hcdn` nhưng chỉ là
 * cookie PHIÊN (không có hạn). Điện thoại hay xoá cookie phiên (Safari iOS dọn tab nền, trình duyệt
 * trong Zalo/Facebook mỗi lần mở là phiên mới) → gần như lần nào vào cũng bị kiểm tra lại, phải chờ.
 * Máy tính giữ phiên lâu nên ít bị → "máy tính nhanh, điện thoại chậm".
 *
 * Mã `hcdn` vẫn hợp lệ khi gửi lại ở phiên mới (đã kiểm chứng), nên ta đặt lại đúng giá trị đó
 * với thời hạn 30 ngày. Nếu CDN cấp mã mới (đổi IP…), lần sau ta lưu lại mã mới.
 */
const HCDN = 'hcdn';
const MARK = 'hcdn_keep'; // đánh dấu mã nào đã được lưu lâu dài → chỉ đặt cookie 1 lần / mã
const KEEP_SECONDS = 30 * 24 * 3600;

function persistCdnPass(request, res) {
  const pass = request.cookies.get(HCDN)?.value;
  if (!pass) return;
  const tag = pass.slice(-16);
  if (request.cookies.get(MARK)?.value === tag) return;
  const opts = { path: '/', maxAge: KEEP_SECONDS, secure: true, sameSite: 'none' };
  res.cookies.set(HCDN, pass, { ...opts, httpOnly: true });
  res.cookies.set(MARK, tag, { ...opts, httpOnly: true });
}

export function middleware(request) {
  const { pathname } = request.nextUrl;

  // Chỉ kiểm tra cookie có tồn tại để chuyển hướng sớm (giữ lại trang đích qua ?next=).
  // Xác thực chữ ký + thiết bị vẫn do server layout (getSession) đảm nhiệm.
  if (pathname.startsWith('/user')) {
    if (!request.cookies.get('session')?.value) {
      const url = request.nextUrl.clone();
      const next = pathname + request.nextUrl.search;
      url.pathname = '/login';
      url.search = `?next=${encodeURIComponent(next)}`;
      return NextResponse.redirect(url);
    }
    const res = NextResponse.next();
    res.headers.set('Cache-Control', 'private, no-store, max-age=0');
    persistCdnPass(request, res);
    return res;
  }

  const res = NextResponse.next();
  persistCdnPass(request, res);
  return res;
}

export const config = {
  // Mọi trang + API, trừ file tĩnh của Next và ảnh.
  matcher: ['/((?!_next/static|_next/image|images/|favicon|hcdn-cgi/).*)'],
};
