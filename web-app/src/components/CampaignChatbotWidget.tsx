"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/providers/AuthProvider";
import {
  Sparkles,
  X,
  Maximize2,
  Minimize2,
  Send,
  Loader2,
  Plus,
  History,
  Brain,
  Trash2,
  MessageSquare,
} from "lucide-react";

interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  created_at?: string;
}

interface ChatSession {
  id: number;
  title: string;
  context_summary: string | null;
  updated_at: string;
}

interface UserMemory {
  id: number;
  memory_key: string;
  content: string;
}

export function CampaignChatbotWidget() {
  const { profile } = useAuth();
  const pathname = usePathname();
  const isAuthorized = Boolean(
    profile && ["admin", "manager", "executive"].includes(profile.role)
  );

  // Semua React Hook wajib di atas sebelum conditional return (AGENTS.md #26)
  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<"chat" | "history" | "memory">("chat");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [input, setInput] = useState("");
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memories, setMemories] = useState<UserMemory[]>([]);
  const endRef = useRef<HTMLDivElement | null>(null);

  const campaignMatch = pathname?.match(/\/campaigns\/(\d+)/);
  const currentCampaignId = campaignMatch ? Number(campaignMatch[1]) : null;

  const loadChatState = useCallback(
    async (sessionId?: number | null) => {
      if (!isAuthorized) return;
      setLoading(true);
      try {
        const qs = sessionId ? `?sessionId=${sessionId}` : "";
        const res = await fetch(`/api/ai-chat${qs}`);
        if (!res.ok) return;
        const data = await res.json();
        setActiveSessionId(data.activeSessionId || null);
        setSessions(data.sessions || []);
        setMessages(data.messages || []);
        setMemories(data.memories || []);
      } catch {
        // ignore load error
      } finally {
        setLoading(false);
      }
    },
    [isAuthorized]
  );

  useEffect(() => {
    if (isOpen && isAuthorized) {
      void loadChatState(activeSessionId);
    }
  }, [isOpen, isAuthorized]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isOpen && activeTab === "chat") {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isOpen, activeTab]);

  if (!isAuthorized) return null;

  const handleSend = async (customText?: string) => {
    const text = (customText ?? input).trim();
    if (!text || sending) return;

    if (!customText) setInput("");
    setActiveTab("chat");
    const tempUserMsg: ChatMessage = {
      id: Date.now(),
      role: "user",
      content: text,
    };
    setMessages((prev) => [...prev, tempUserMsg]);
    setSending(true);

    try {
      const res = await fetch("/api/ai-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: activeSessionId,
          message: text,
          currentCampaignId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessages((prev) => [
          ...prev,
          { id: Date.now() + 1, role: "assistant", content: `Error: ${data?.error || "Gagal memproses"}` },
        ]);
      } else {
        setActiveSessionId(data.sessionId);
        await loadChatState(data.sessionId);
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        { id: Date.now() + 1, role: "assistant", content: `Error: ${err?.message || "Koneksi terputus"}` },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleNewChat = () => {
    setActiveSessionId(null);
    setMessages([]);
    setActiveTab("chat");
  };

  const handleDeleteMemory = async (memoryId: number) => {
    await fetch(`/api/ai-chat?memoryId=${memoryId}`, { method: "DELETE" });
    setMemories((prev) => prev.filter((m) => m.id !== memoryId));
  };

  const handleDeleteSession = async (sessionId: number) => {
    await fetch(`/api/ai-chat?sessionId=${sessionId}`, { method: "DELETE" });
    if (activeSessionId === sessionId) {
      setActiveSessionId(null);
      setMessages([]);
    }
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
  };

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="fixed bottom-5 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-lg hover:shadow-xl hover:scale-[1.02] transition-all font-semibold text-sm"
        title="Buka TNT AI Campaign Assistant"
      >
        <Sparkles className="w-4 h-4" />
        <span>TNT AI</span>
      </button>
    );
  }

  return (
    <div
      className={`fixed bottom-5 right-5 z-50 flex flex-col bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden transition-all ${
        isExpanded ? "w-[min(92vw,740px)] h-[82vh]" : "w-[min(92vw,420px)] h-[600px]"
      }`}
    >
      {/* Header */}
      <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-violet-300 shrink-0" />
            <span className="font-bold text-sm truncate">TNT Campaign AI</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/30 text-violet-200 uppercase font-semibold">
              {profile?.role}
            </span>
          </div>
          <div className="text-[11px] text-slate-300 truncate mt-0.5">
            {currentCampaignId ? `Konteks aktif: Campaign #${currentCampaignId}` : "Mode Global · Semua Campaign"}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleNewChat}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200"
            title="Chat Baru"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTab(activeTab === "history" ? "chat" : "history")}
            className={`p-1.5 rounded-lg hover:bg-white/10 ${activeTab === "history" ? "bg-white/20 text-white" : "text-slate-200"}`}
            title="Riwayat Sesi"
          >
            <History className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTab(activeTab === "memory" ? "chat" : "memory")}
            className={`p-1.5 rounded-lg hover:bg-white/10 ${activeTab === "memory" ? "bg-white/20 text-white" : "text-slate-200"}`}
            title={`Memori Saya (${memories.length})`}
          >
            <Brain className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200"
            title={isExpanded ? "Perkecil" : "Perbesar"}
          >
            {isExpanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-200"
            title="Tutup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      {activeTab === "history" ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-slate-50">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-bold text-slate-600 uppercase">Riwayat Obrolan</span>
            <button
              type="button"
              onClick={handleNewChat}
              className="text-xs font-semibold text-indigo-600 hover:underline flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Chat Baru
            </button>
          </div>
          {sessions.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8 italic">Belum ada riwayat obrolan.</p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className={`p-2.5 rounded-xl border bg-white flex items-center justify-between gap-2 cursor-pointer hover:border-indigo-300 ${
                  activeSessionId === s.id ? "border-indigo-400 ring-1 ring-indigo-200" : "border-slate-200"
                }`}
                onClick={() => {
                  setActiveSessionId(s.id);
                  setActiveTab("chat");
                  void loadChatState(s.id);
                }}
              >
                <div className="min-w-0 flex items-center gap-2">
                  <MessageSquare className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800 truncate">{s.title}</div>
                    {s.context_summary && (
                      <div className="text-[10px] text-slate-400 truncate">Ringkasan konteks aktif</div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteSession(s.id);
                  }}
                  className="p-1 text-slate-400 hover:text-rose-600"
                  title="Hapus sesi"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      ) : activeTab === "memory" ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-slate-50">
          <div className="px-1">
            <div className="text-xs font-bold text-slate-600 uppercase">Memori Jangka Panjang Saya</div>
            <p className="text-[11px] text-slate-500">
              AI mengingat preferensi & instruksi Anda di seluruh sesi chat.
            </p>
          </div>
          {memories.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8 italic">
              Belum ada memori tersimpan. Coba beri instruksi seperti &ldquo;Selalu gunakan gaya skrip santai&rdquo;.
            </p>
          ) : (
            memories.map((m) => (
              <div
                key={m.id}
                className="p-2.5 rounded-xl border border-slate-200 bg-white flex items-start justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-mono font-bold text-violet-700">{m.memory_key}</div>
                  <div className="text-xs text-slate-700 mt-0.5 whitespace-pre-wrap">{m.content}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteMemory(m.id)}
                  className="p-1 text-slate-400 hover:text-rose-600 shrink-0"
                  title="Hapus memori"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      ) : (
        <>
          {/* Chat Messages */}
          <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-slate-50">
            {loading && messages.length === 0 ? (
              <div className="flex items-center justify-center py-10 text-slate-400 text-xs gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Memuat obrolan...
              </div>
            ) : messages.length === 0 ? (
              <div className="space-y-3 py-4">
                <div className="text-center space-y-1">
                  <div className="text-xs font-semibold text-slate-700">
                    Halo {profile?.nama || "Tim"}! Ada yang bisa dibantu analisis hari ini?
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Terhubung ke data GMV, Ads, Konsep, Kreator, dan transkrip video AI.
                  </div>
                </div>
                <div className="flex flex-col gap-1.5 pt-2">
                  {(currentCampaignId
                    ? [
                        `Ringkas performa Campaign #${currentCampaignId} (GMV, Ads, SOW)`,
                        `Buatkan 3 ide skrip video winning dari Top GMV Campaign #${currentCampaignId}`,
                        `Konsep mana yang paling cuan di Campaign #${currentCampaignId}?`,
                      ]
                    : [
                        "Ringkas performa semua campaign aktif bulan ini",
                        "Campaign mana yang GMV dan ROAS-nya paling tinggi?",
                        "Cari insight video winning dengan GMV tertinggi di Zeluxe",
                      ]
                  ).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void handleSend(q)}
                      className="text-left text-xs px-3 py-2 rounded-xl bg-white border border-slate-200 hover:border-violet-300 hover:bg-violet-50/50 text-slate-700 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                      m.role === "user"
                        ? "bg-indigo-600 text-white rounded-br-sm"
                        : "bg-white border border-slate-200 text-slate-800 rounded-bl-sm shadow-sm"
                    }`}
                  >
                    {m.content}
                  </div>
                </div>
              ))
            )}
            {sending && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-500 flex items-center gap-2 shadow-sm">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-600" />
                  <span>Sedang menganalisis data...</span>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Input Box */}
          <div className="p-2.5 bg-white border-t border-slate-200 flex items-end gap-2 shrink-0">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="Tanya performa campaign, skrip winning, atau kreator..."
              className="flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:border-violet-400 focus:ring-1 focus:ring-violet-300"
            />
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={sending || !input.trim()}
              className="p-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white transition-colors shrink-0"
              title="Kirim"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
