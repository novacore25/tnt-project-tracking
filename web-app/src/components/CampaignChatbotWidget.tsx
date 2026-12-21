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
  Copy,
  Check,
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

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={i} className="font-bold text-slate-900">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return (
        <em key={i} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-slate-100 text-indigo-700 font-mono text-[11px]">
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

function CopyButton({ text, label = "Salin", compact = false }: { text: string; label?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard error
    }
  };
  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={
        compact
          ? "inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-sans transition-colors"
          : "inline-flex items-center gap-1 text-[10px] font-medium text-slate-400 hover:text-indigo-600 transition-colors"
      }
      title={label}
    >
      {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
      <span>{copied ? "Tersalin" : label}</span>
    </button>
  );
}

function FormattedChatMarkdown({ content }: { content: string }) {
  const blocks = content.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-1.5 text-xs leading-relaxed">
      {blocks.map((block, bIdx) => {
        if (block.startsWith("```") && block.endsWith("```")) {
          const code = block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
          return (
            <div key={bIdx} className="relative group my-1.5">
              <div className="absolute top-1.5 right-1.5">
                <CopyButton text={code} label="Salin" compact />
              </div>
              <pre className="bg-slate-900 text-slate-100 rounded-lg p-2.5 pt-7 overflow-x-auto font-mono text-[11px]">
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        const lines = block.split(/\r?\n/);
        const elements: React.ReactNode[] = [];
        let i = 0;

        while (i < lines.length) {
          const line = lines[i];
          const trimmed = line.trim();

          if (!trimmed) {
            i++;
            continue;
          }

          // Markdown table
          if (trimmed.startsWith("|") && i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) {
            const tableLines: string[] = [];
            while (i < lines.length && lines[i].trim().startsWith("|")) {
              tableLines.push(lines[i].trim());
              i++;
            }
            const parseRow = (r: string) =>
              r
                .replace(/^\|/, "")
                .replace(/\|$/, "")
                .split("|")
                .map((c) => c.trim());
            const headers = parseRow(tableLines[0]);
            const bodyRows = tableLines.slice(1).filter((r) => !/^\|?[\s:-]+\|/.test(r));
            elements.push(
              <div key={`tbl-${bIdx}-${i}`} className="overflow-x-auto my-1.5 rounded-lg border border-slate-200">
                <table className="w-full text-[11px] border-collapse">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200">
                      {headers.map((h, hi) => (
                        <th key={hi} className="px-2 py-1.5 text-left font-bold text-slate-700">
                          {renderInlineMarkdown(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {bodyRows.map((row, ri) => (
                      <tr key={ri} className="border-b border-slate-100 last:border-0">
                        {parseRow(row).map((cell, ci) => (
                          <td key={ci} className="px-2 py-1 text-slate-700">
                            {renderInlineMarkdown(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
            continue;
          }

          // Headings
          const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
          if (headingMatch) {
            elements.push(
              <div key={`h-${bIdx}-${i}`} className="font-bold text-slate-900 text-[13px] pt-1.5">
                {renderInlineMarkdown(headingMatch[2])}
              </div>
            );
            i++;
            continue;
          }

          // Horizontal rule
          if (/^---+$/.test(trimmed)) {
            elements.push(<hr key={`hr-${bIdx}-${i}`} className="border-slate-200 my-1.5" />);
            i++;
            continue;
          }

          // Bullet list
          if (/^[-*•]\s+/.test(trimmed)) {
            const items: string[] = [];
            while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
              items.push(lines[i].trim().replace(/^[-*•]\s+/, ""));
              i++;
            }
            elements.push(
              <ul key={`ul-${bIdx}-${i}`} className="list-disc pl-4 space-y-0.5">
                {items.map((it, idx) => (
                  <li key={idx}>{renderInlineMarkdown(it)}</li>
                ))}
              </ul>
            );
            continue;
          }

          // Numbered list
          if (/^\d+\.\s+/.test(trimmed)) {
            const items: string[] = [];
            while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
              items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
              i++;
            }
            elements.push(
              <ol key={`ol-${bIdx}-${i}`} className="list-decimal pl-4 space-y-0.5">
                {items.map((it, idx) => (
                  <li key={idx}>{renderInlineMarkdown(it)}</li>
                ))}
              </ol>
            );
            continue;
          }

          elements.push(<p key={`p-${bIdx}-${i}`}>{renderInlineMarkdown(trimmed)}</p>);
          i++;
        }

        return <React.Fragment key={bIdx}>{elements}</React.Fragment>;
      })}
    </div>
  );
}

export function CampaignChatbotWidget() {
  const { profile } = useAuth();
  const pathname = usePathname();
  const isAuthorized = Boolean(profile && profile.status === "approved");

  // Semua React Hook wajib di atas sebelum conditional return (AGENTS.md #26)
  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<"chat" | "history" | "memory">("chat");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusText, setStatusText] = useState<string>("");
  const [input, setInput] = useState("");
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memories, setMemories] = useState<UserMemory[]>([]);
  const [quota, setQuota] = useState<{
    isLimited: boolean;
    limit: number | null;
    used: number;
    remaining: number | null;
    resetInMinutes: number;
  } | null>(null);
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
        if (data.quota) setQuota(data.quota);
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
    const tempUserId = Date.now();
    const tempAiId = tempUserId + 1;
    setMessages((prev) => [
      ...prev,
      { id: tempUserId, role: "user", content: text },
      { id: tempAiId, role: "assistant", content: "" },
    ]);
    setSending(true);
    setStatusText("Memproses pertanyaan...");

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

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAiId ? { ...m, content: `Error: ${errData?.error || "Gagal memproses"}` } : m
          )
        );
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let resolvedSessionId = activeSessionId;
      let hasStreamError = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || "";

        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data: ")) continue;
          try {
            const ev = JSON.parse(t.slice(6));
            if (ev.type === "status" && ev.text) {
              setStatusText(ev.text);
            } else if (ev.type === "delta" && ev.text) {
              setStatusText("");
              setMessages((prev) =>
                prev.map((m) => (m.id === tempAiId ? { ...m, content: m.content + ev.text } : m))
              );
            } else if (ev.type === "done" && ev.sessionId) {
              resolvedSessionId = ev.sessionId;
              setActiveSessionId(ev.sessionId);
            } else if (ev.type === "error") {
              hasStreamError = true;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAiId ? { ...m, content: `Error: ${ev.error || "Gagal memproses"}` } : m
                )
              );
            }
          } catch {
            // ignore chunk
          }
        }
      }

      if (resolvedSessionId && !hasStreamError) {
        await loadChatState(resolvedSessionId);
      }
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempAiId ? { ...m, content: `Error: ${err?.message || "Koneksi terputus"}` } : m
        )
      );
    } finally {
      setSending(false);
      setStatusText("");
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
              messages.map((m) => {
                if (m.role === "assistant" && !m.content && sending) return null;
                return (
                  <div
                    key={m.id}
                    className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed break-words ${
                        m.role === "user"
                          ? "bg-indigo-600 text-white rounded-br-sm whitespace-pre-wrap"
                          : "bg-white border border-slate-200 text-slate-800 rounded-bl-sm shadow-sm"
                      }`}
                    >
                      {m.role === "user" ? (
                        m.content
                      ) : (
                        <>
                          <FormattedChatMarkdown content={m.content} />
                          {m.content && (
                            <div className="mt-1.5 pt-1 border-t border-slate-100 flex justify-end">
                              <CopyButton text={m.content} label="Salin" />
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            {sending && statusText && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-500 flex items-center gap-2 shadow-sm">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-600" />
                  <span>{statusText}</span>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Input Box */}
          {quota?.isLimited && (
            <div
              className={`px-3 py-1.5 text-[11px] flex items-center justify-between border-t ${
                (quota.remaining ?? 0) <= 0
                  ? "bg-rose-50 border-rose-200 text-rose-700 font-semibold"
                  : "bg-slate-50 border-slate-200 text-slate-600"
              }`}
            >
              <span>
                {(quota.remaining ?? 0) <= 0
                  ? `Batas ${quota.limit} chat habis. Reset dalam ${
                      quota.resetInMinutes >= 60
                        ? `${Math.floor(quota.resetInMinutes / 60)}j ${quota.resetInMinutes % 60}m`
                        : `${quota.resetInMinutes}m`
                    }`
                  : `Sisa kuota: ${quota.remaining}/${quota.limit} chat (reset 2 jam)`}
              </span>
            </div>
          )}
          <div className="p-2.5 bg-white border-t border-slate-200 flex items-end gap-2 shrink-0">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={Boolean(quota?.isLimited && (quota.remaining ?? 0) <= 0)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                quota?.isLimited && (quota.remaining ?? 0) <= 0
                  ? "Kuota chat 2 jam habis. Tunggu hingga reset..."
                  : "Tanya performa campaign, skrip winning, atau kreator..."
              }
              className="flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:border-violet-400 focus:ring-1 focus:ring-violet-300 disabled:bg-slate-100 disabled:text-slate-400"
            />
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={sending || !input.trim() || Boolean(quota?.isLimited && (quota.remaining ?? 0) <= 0)}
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
