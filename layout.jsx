export const metadata = { title: 'Read Mind and Win: Number Duel' };
export const viewport = { width: 'device-width', initialScale: 1, maximumScale: 1, viewportFit: 'cover', themeColor: '#0a0b10' };

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="stylesheet" href="/style.css" />
      </head>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
