import type { Metadata } from 'next';
import { Providers } from '@/src/components/Providers';
import '@fontsource-variable/syne';
import '@fontsource-variable/dm-sans';
import './globals.css';

export const metadata: Metadata = {
  title: process.env.NEXT_PUBLIC_MERCHANT_NAME
    ? `${process.env.NEXT_PUBLIC_MERCHANT_NAME} — AI Shopping Assistant`
    : 'OpenRouter Commerce Demo',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
    >
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
