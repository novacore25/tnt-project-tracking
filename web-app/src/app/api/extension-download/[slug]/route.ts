import { NextResponse } from 'next/server';
import JSZip from 'jszip';

const GITHUB_RAW_BASE =
  'https://raw.githubusercontent.com/novacore25/tnt-project-tracking/main';

const EXTENSION_SPECS: Record<
  string,
  {
    folder: string;
    zipName: string;
    files: string[];
  }
> = {
  scraper: {
    folder: 'chrome-extension',
    zipName: 'tnt-scrapping-creator.zip',
    files: [
      'manifest.json',
      'background.js',
      'content.js',
      'popup.css',
      'popup.html',
      'popup.js',
      'UPDATE-EXT.bat',
    ],
  },
  wa: {
    folder: 'wa-extension',
    zipName: 'tnt-wa-extension.zip',
    files: [
      'manifest.json',
      'background.js',
      'content.js',
      'sidepanel.html',
      'sidepanel.css',
      'sidepanel.js',
      'UPDATE-EXT.bat',
      'icons/tnt-wa-icon-16.png',
      'icons/tnt-wa-icon-48.png',
      'icons/tnt-wa-icon-128.png',
    ],
  },
  orders: {
    folder: 'orders-export-extension',
    zipName: 'tnt-affiliate-orders-exporter.zip',
    files: [
      'manifest.json',
      'background.js',
      'content.js',
      'popup.css',
      'popup.html',
      'popup.js',
      'UPDATE-EXT.bat',
    ],
  },
};

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const spec = EXTENSION_SPECS[slug];
    if (!spec) {
      return NextResponse.json(
        { success: false, error: 'Ekstensi tidak ditemukan.' },
        { status: 404 }
      );
    }

    const zip = new JSZip();
    const rootFolder = zip.folder(spec.folder);
    if (!rootFolder) {
      throw new Error('Gagal membuat folder ZIP.');
    }

    const ts = Date.now();
    await Promise.all(
      spec.files.map(async (relPath) => {
        const res = await fetch(
          `${GITHUB_RAW_BASE}/${spec.folder}/${relPath}?t=${ts}`,
          { cache: 'no-store' }
        );
        if (!res.ok) {
          throw new Error(`Gagal mengunduh ${spec.folder}/${relPath} (HTTP ${res.status})`);
        }
        const buf = await res.arrayBuffer();
        rootFolder.file(relPath, buf);
      })
    );

    const zipBytes = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    return new NextResponse(Buffer.from(zipBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${spec.zipName}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('GET /api/extension-download error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Gagal membuat file ZIP ekstensi.',
      },
      { status: 500 }
    );
  }
}
