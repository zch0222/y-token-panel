import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Noto_Sans_SC } from "next/font/google";
import { ServiceWorkerRegister } from "@/components/pwa/service-worker-register";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const notoSansSC = Noto_Sans_SC({
  variable: "--font-noto-sans",
  display: "swap",
  preload: false,
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Y Token · AI Harness 用量统计",
  description: "本地 CodeBuddy、Qoder 与 ZCode Token、Credits 和请求用量统计面板",
  applicationName: "Y Token",
  appleWebApp: {
    capable: true,
    title: "Y Token",
    statusBarStyle: "black-translucent",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#f4f6f8",
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="zh-CN"
      suppressHydrationWarning
      className={`${notoSansSC.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("y-token-theme");if(t==="dark"){document.documentElement.classList.add("dark");document.documentElement.style.colorScheme="dark";}}catch(e){}})()`,
          }}
        />
      </head>
      <body className="min-h-full">
        <TooltipProvider delay={350}>{children}</TooltipProvider>
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
