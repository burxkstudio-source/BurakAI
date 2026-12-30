/**
 * burakai-rebuilded İndirme Bağlantıları
 * ------------------------------------------------------------------
 * Android (.apk) ve PC (.exe / .msi) indirme linklerini aşağıya
 * doğrudan yapıştırabilirsin. Boş bırakıldığında indirme sayfasında
 * "Bağlantı hazırlanıyor" bilgisi ve PWA kurulum seçeneği gösterilir.
 */
export interface DownloadConfig {
  android: {
    url: string;
    version: string;
    sizeLabel: string;
    notes: string;
  };
  windows: {
    url: string;
    version: string;
    sizeLabel: string;
    notes: string;
  };
}

export const DOWNLOAD_LINKS: DownloadConfig = {
  android: {
    url: '', // Örn: 'https://github.com/burxkstudio-source/BurakAI/releases/download/v1/burakai_rebuilded.apk'
    version: 'Yakında · v2.0',
    sizeLabel: 'Android 8.0+',
    notes: 'Doğrudan APK kurulum paketi. Link eklendiğinde tek tıkla indirme aktif olur.',
  },
  windows: {
    url: '', // Örn: 'https://github.com/burxkstudio-source/BurakAI/releases/download/v1/Burakai_rebuilded.exe'
    version: 'Yakında · v2.0',
    sizeLabel: 'Windows 10 / 11 (64-bit)',
    notes: 'Masaüstü kurulum dosyası. Link eklendiğinde doğrudan indirme aktif olur.',
  },
};
