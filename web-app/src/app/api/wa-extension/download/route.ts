import { NextResponse } from 'next/server';
import JSZip from 'jszip';

const GITHUB_RAW_BASE =
  'https://raw.githubusercontent.com/novacore25/tnt-project-tracking/main/wa-extension';

const WA_EXTENSION_FILES = [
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
];

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const zip = new JSZip();
    const rootFolder = zip.folder('wa-extension');
    if (!rootFolder) {
      throw new Error('Gagal membuat folder ZIP.');
    }

    const ts = Date.now();
    await Promise.all(
      WA_EXTENSION_FILES.map(async (relPath) => {
        const res = await fetch(`${GITHUB_RAW_BASE}/${relPath}?t=${ts}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          throw new Error(`Gagal mengunduh ${relPath} (HTTP ${res.status})`);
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
        'Content-Disposition': 'attachment; filename="tnt-wa-extension.zip"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('GET /api/wa-extension/download error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Gagal membuat file ZIP ekstensi WA.',
      },
      { status: 500 }
    );
  }
}
