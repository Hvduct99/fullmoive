import './globals.css';
import Header from '../components/Header';
import Footer from '../components/Footer';
import MobileUserBar from '../components/MobileUserBar';
import CdnChallengeGuard from '../components/CdnChallengeGuard';
import ZaloFloatingButton from '../components/ZaloFloatingButton';
import { LanguageProvider } from '../components/LanguageContext';
import { prefetchDNS } from 'react-dom';

// Máy chủ video chính của nguồn phim hiện nay: DNS chậm (~4s khi chưa có trong bộ nhớ đệm) →
// tra sẵn ngay từ trang chủ để lúc bấm xem phim không phải chờ. Trang phim còn tự thêm máy chủ của chính phim đó.
const VIDEO_HOSTS = ['https://a.kvp1202.com'];

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export const metadata = {
  title: 'GenzMovie - Xem Phim Online',
  description: 'GenzMovie - Website xem phim online chất lượng cao, cập nhật nhanh nhất.',
  icons: {
    icon: '/favicon.png',
    shortcut: '/favicon.png',
    apple: '/favicon.png',
  },
};

export default function RootLayout({ children }) {
  VIDEO_HOSTS.forEach((h) => prefetchDNS(h));
  return (
    <html lang="vi">
      <body className="bg-black text-white font-sans antialiased overflow-x-hidden">
        <LanguageProvider>
          <Header />
          <main className="min-h-screen">
            {children}
          </main>
          <Footer />
          <MobileUserBar />
          <CdnChallengeGuard />
          <ZaloFloatingButton />
        </LanguageProvider>
      </body>
    </html>
  );
}
