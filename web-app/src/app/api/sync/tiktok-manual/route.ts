import { NextRequest, NextResponse } from "next/server";
import { requireUserOrError } from "@/lib/guards";

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const denied = await requireUserOrError();
    if (denied) return NextResponse.json({ error: denied.message }, { status: denied.status || 401 });

    return NextResponse.json({
      error: 'Fitur Auto-Sync TikTok sedang dinonaktifkan. Seluruh data diupload manual melalui menu Input Penjualan.'
    }, { status: 403 });
  } catch (error: any) {
    console.error("[TikTok Manual Sync Route Error]:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
