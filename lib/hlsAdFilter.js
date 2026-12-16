/**
 * Bỏ đoạn quảng cáo mà nguồn phim chèn vào playlist HLS.
 *
 * Nguồn (phimapi / kkphim) chèn quảng cáo vào giữa phim dưới dạng các khối segment kẹp giữa
 * #EXT-X-DISCONTINUITY, nằm ở THƯ MỤC KHÁC với segment phim (vd phim: "abc.ts",
 * quảng cáo: "convertv9/xyz.ts"). Player cũ (iframe) tự bỏ qua; player của ta phải tự lọc.
 *
 * Quy tắc an toàn: chỉ bỏ khối khi
 *  - mọi segment trong khối đều ở thư mục khác thư mục chính (thư mục chiếm phần lớn thời lượng),
 *  - khối ngắn (< 3 phút) và thư mục chính chiếm > 60% tổng thời lượng,
 *  - khối không chứa thẻ mã hoá (#EXT-X-KEY / #EXT-X-MAP) có thể ảnh hưởng segment sau.
 * Không chắc → giữ nguyên playlist.
 */
const MAX_AD_BLOCK_SECONDS = 180;

function dirOf(uri) {
  const clean = uri.split('?')[0].split('#')[0];
  const i = clean.lastIndexOf('/');
  return i === -1 ? '' : clean.slice(0, i);
}

export function stripAds(text) {
  if (typeof text !== 'string' || !text.includes('#EXTINF') || text.includes('#EXT-X-STREAM-INF')) return text;
  try {
    const lines = text.split(/\r?\n/);
    const head = [];
    const tail = [];
    const blocks = [[]];
    let pending = [];
    let seenSegment = false;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line === '#EXT-X-DISCONTINUITY') {
        if (pending.length) { (seenSegment ? blocks[blocks.length - 1] : head).push(...pending.map((l) => ({ tag: l }))); pending = []; }
        if (blocks[blocks.length - 1].length) blocks.push([]);
        continue;
      }
      if (line === '#EXT-X-ENDLIST') { tail.push(line); continue; }
      if (line.startsWith('#')) {
        // Thẻ chung của playlist (trước segment đầu tiên) giữ ở phần đầu
        if (!seenSegment && !line.startsWith('#EXTINF') && !line.startsWith('#EXT-X-KEY') && !line.startsWith('#EXT-X-MAP')
            && !line.startsWith('#EXT-X-BYTERANGE') && !line.startsWith('#EXT-X-PROGRAM-DATE-TIME')) {
          head.push(line);
        } else {
          pending.push(line);
        }
        continue;
      }
      // URI của 1 segment
      const inf = pending.find((l) => l.startsWith('#EXTINF:'));
      const dur = inf ? parseFloat(inf.slice(8)) || 0 : 0;
      blocks[blocks.length - 1].push({ tags: pending, uri: line, dur, dir: dirOf(line) });
      pending = [];
      seenSegment = true;
    }
    if (pending.length) tail.unshift(...pending);

    const segBlocks = blocks.filter((b) => b.some((s) => s.uri));
    if (segBlocks.length < 2) return text;

    const byDir = new Map();
    let total = 0;
    for (const b of segBlocks) for (const s of b) if (s.uri) { byDir.set(s.dir, (byDir.get(s.dir) || 0) + s.dur); total += s.dur; }
    let mainDir = null;
    let mainDur = -1;
    for (const [d, v] of byDir) if (v > mainDur) { mainDir = d; mainDur = v; }
    if (!total || mainDur / total < 0.6) return text;

    // Playlist không mã hoá (không có KEY nào khác METHOD=NONE) → thẻ KEY không ảnh hưởng gì
    const encrypted = /#EXT-X-KEY:(?![^\n]*METHOD=NONE)/.test(text);
    const risky = (t) => t && ((encrypted && t.startsWith('#EXT-X-KEY')) || t.startsWith('#EXT-X-MAP'));
    const isAd = (b) => {
      const segs = b.filter((s) => s.uri);
      const dur = segs.reduce((a, s) => a + s.dur, 0);
      return segs.length > 0
        && dur < MAX_AD_BLOCK_SECONDS
        && segs.every((s) => s.dir !== mainDir)
        && !b.some((s) => (s.tags || [s.tag]).some(risky));
    };

    const kept = segBlocks.filter((b) => !isAd(b));
    if (kept.length === segBlocks.length || !kept.length) return text;

    const out = [...head];
    kept.forEach((b, i) => {
      if (i > 0) out.push('#EXT-X-DISCONTINUITY');
      for (const s of b) {
        if (s.uri) { out.push(...s.tags, s.uri); } else if (s.tag) { out.push(s.tag); }
      }
    });
    out.push(...tail);
    return out.join('\n') + '\n';
  } catch {
    return text;
  }
}
