import { NextRequest, NextResponse } from "next/server";
import { requireUserOrError } from "@/lib/guards";

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Up to 60 seconds execution

export async function GET(req: NextRequest) {
  return handleCron(req);
}

export async function POST(req: NextRequest) {
  return handleCron(req);
}

async function handleCron(req: NextRequest) {
  try {
    const denied = await requireUserOrError();
    if (denied) return NextResponse.json({ error: denied.message }, { status: denied.status || 401 });

    return NextResponse.json({
      success: false,
      message: 'Fitur Auto-Sync TikTok sedang dinonaktifkan. Seluruh data diupload manual melalui menu Input Penjualan.'
    }, { status: 403 });
  } catch (error: any) {
    console.error("[TikTok Cron Error]:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
