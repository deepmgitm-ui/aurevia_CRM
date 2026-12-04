"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, Check, ExternalLink, Volume2, VolumeX } from "lucide-react";

import { getViewer } from "@/app/actions/leads";
import { toast } from "@/components/ui/toast";
import { GlassBackdrop } from "./toolbar-glass";
import { createClient } from "@/lib/supabase/client";

type Notification = {
  id: string;
  lead_id: string | null;
  event_type: "lead_created" | "lead_updated" | "lead_assignment";
  title: string;
  message: string;
  created_at: string;
};

const PAGE_SIZE = 50;
const ASSIGNMENT_ALERT_INTERVAL = 1_500;
const DEFAULT_VOLUME = 75;

function volumeKey(userId: string) {
  return `aurevia:assignment-volume:${userId}`;
}

function playAssignmentAlert(audio: AudioContext, percent: number) {
  if (percent <= 0) return;
  const peak = (percent / 100) * 0.3;
  const now = audio.currentTime;
  [780, 780, 1040].forEach((frequency, index) => {
    const start = now + index * 0.13;
    const duration = index === 2 ? 0.15 : 0.09;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.type = "triangle";
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.001, start);
    volume.gain.exponentialRampToValueAtTime(peak, start + 0.008);
    volume.gain.setValueAtTime(peak, start + duration - 0.025);
    volume.gain.exponentialRampToValueAtTime(0.001, start + duration);
    tone.connect(volume);
    volume.connect(audio.destination);
    tone.onended = () => { tone.disconnect(); volume.disconnect(); };
    tone.start(start);
    tone.stop(start + duration + 0.005);
  });
}

export function RealtimeNotifications() {
  const router = useRouter();
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [isAgent, setIsAgent] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [volume, setVolume] = useState(DEFAULT_VOLUME);
  const [soundError, setSoundError] = useState("");
  const volumeRef = useRef(DEFAULT_VOLUME);
  const audioRef = useRef<AudioContext | null>(null);
  const soundRef = useRef(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const loadNotifications = useCallback(async (userId: string) => {
    const supabase = createClient();
    const [{ data, error: listError }, { count, error: countError }] = await Promise.all([
      supabase
        .from("crm_notifications")
        .select("id, lead_id, event_type, title, message, created_at")
        .eq("recipient_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(PAGE_SIZE),
      supabase.from("crm_notifications").select("id", { count: "exact", head: true }).eq("recipient_id", userId),
    ]);
    if (listError || countError) {
      setError("Notifications could not be loaded. Refresh to try again.");
      return;
    }
    setError("");
    setNotifications((current) => {
      const live = current.filter((item) => (data ?? []).some((row) => row.id === item.id));
      const known = new Set(live.map((item) => item.id));
      return [...live, ...(data ?? []).filter((row) => !known.has(row.id) && row.created_at).map((row) => row as Notification)]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, PAGE_SIZE);
    });
    setUnreadCount(count ?? 0);
  }, []);

  useEffect(() => () => {
    const audio = audioRef.current;
    audioRef.current = null;
    if (audio && audio.state !== "closed") void audio.close().catch(() => {});
  }, []);

  function changeVolume(value: number) {
    if (!Number.isFinite(value)) return;
    const next = Math.min(100, Math.max(0, Math.round(value)));
    volumeRef.current = next;
    setVolume(next);
    if (viewerId) {
      try { window.localStorage.setItem(volumeKey(viewerId), String(next)); }
      catch { /* The slider can still be used when browser storage is unavailable. */ }
    }
  }

  async function getAudio() {
    setSoundError("");
    try {
      // Start audio only as part of an explicit user interaction.
      const audio = audioRef.current ?? (audioRef.current = new AudioContext());
      await audio.resume();
      if (audioRef.current !== audio) return null;
      if (audio.state === "running") return audio;
    } catch {
      // Browser restrictions affect sound, not the in-app notification.
    }
    setSoundError("Sound is unavailable in this tab. Check the browser and device volume.");
    return null;
  }

  async function testSound() {
    const audio = await getAudio();
    if (audio) playAssignmentAlert(audio, volumeRef.current);
  }

  async function toggleSound() {
    if (soundRef.current) {
      soundRef.current = false;
      setSoundEnabled(false);
      return;
    }
    const audio = await getAudio();
    if (!audio) return;
    soundRef.current = true;
    setSoundEnabled(true);
    playAssignmentAlert(audio, volumeRef.current);
  }

  useEffect(() => {
    let cancelled = false;
    let supabase: ReturnType<typeof createClient> | null = null;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    let userId: string | null = null;
    let lastAssignmentAlert = -Infinity;
    let refreshTimer: number | undefined;
    const delivered = new Set<string>();

    async function start() {
      const result = await getViewer();
      const viewer = result.success ? result.data : null;
      if (cancelled || !viewer) return;
      userId = viewer.id;
      setViewerId(viewer.id);
      setIsAgent(viewer.role === "employee");
      try {
        const stored = window.localStorage.getItem(volumeKey(viewer.id));
        const value = stored === null ? DEFAULT_VOLUME : Number(stored);
        if (Number.isInteger(value) && value >= 0 && value <= 100) {
          volumeRef.current = value;
          setVolume(value);
        }
      } catch { /* The default works without browser storage. */ }
      supabase = createClient();
      channel = supabase
        .channel(`crm-notifications-${viewer.id}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "crm_notifications", filter: `recipient_id=eq.${viewer.id}` },
          (payload) => {
            const row = payload.new as Notification & { recipient_id: string };
            if (cancelled || !row?.id || row.recipient_id !== viewer.id || delivered.has(row.id)) return;
            delivered.add(row.id);
            if (delivered.size > PAGE_SIZE * 4) {
              const oldest = delivered.values().next().value;
              if (oldest !== undefined) delivered.delete(oldest);
            }
            setNotifications((current) => current.some((item) => item.id === row.id)
              ? current
              : [row, ...current].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, PAGE_SIZE));
            setUnreadCount((count) => count + 1);
            const now = performance.now();
            if (viewer.role === "employee" && row.title === "New lead assigned" &&
                (row.event_type === "lead_assignment" || row.event_type === "lead_created") &&
                now - lastAssignmentAlert >= ASSIGNMENT_ALERT_INTERVAL) {
              lastAssignmentAlert = now;
              toast.add({ title: "New lead assigned", description: "Open Notifications to review your new lead.", type: "info" });
              const audio = audioRef.current;
              if (soundRef.current && audio?.state === "running") playAssignmentAlert(audio, volumeRef.current);
            }
            // Bulk assignments can arrive in a burst. Keep every notification,
            // but coalesce page refreshes so the dashboard stays responsive.
            if (row.lead_id && refreshTimer === undefined) {
              refreshTimer = window.setTimeout(() => {
                refreshTimer = undefined;
                window.dispatchEvent(new Event("crm:leads-changed"));
                router.refresh();
              }, 300);
            }
          },
        )
        .subscribe();
      await loadNotifications(viewer.id);
    }

    void start();
    const onVisible = () => {
      if (document.visibilityState === "visible" && userId) void loadNotifications(userId);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      if (supabase && channel) void supabase.removeChannel(channel);
    };
  }, [loadNotifications, router]);

  async function markRead(id: string) {
    if (!viewerId || busyId) return;
    setBusyId(id);
    setError("");
    const { error: deleteError } = await createClient()
      .from("crm_notifications")
      .delete()
      .eq("id", id)
      .eq("recipient_id", viewerId);
    setBusyId(null);
    if (deleteError) {
      setError("This notification could not be cleared. Please try again.");
      return;
    }
    setNotifications((current) => current.filter((item) => item.id !== id));
    setUnreadCount((count) => Math.max(0, count - 1));
  }

  async function markAllRead() {
    if (!viewerId || busyId) return;
    setBusyId("all");
    setError("");
    const { error: deleteError } = await createClient()
      .from("crm_notifications")
      .delete()
      .eq("recipient_id", viewerId);
    setBusyId(null);
    if (deleteError) {
      setError("Notifications could not be cleared. Please try again.");
      return;
    }
    setNotifications([]);
    setUnreadCount(0);
  }

  if (!viewerId) return null;

  return (
    <div className="lg:relative">
      <button
        type="button"
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ""}`}
        aria-expanded={isOpen}
        aria-controls="crm-notification-panel"
        title="Notifications"
        className="crm-press crm-glass-control relative inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-blue-900/15 bg-white/70 px-2.5 text-sm font-medium text-slate-700 aria-expanded:bg-blue-50 aria-expanded:text-blue-800 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-700"
        onClick={() => setIsOpen((open) => !open)}
      >
        <Bell className="size-5" aria-hidden="true" />
        <span className="hidden xl:inline">Alerts</span>
        {unreadCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-blue-700 px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-white" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <section id="crm-notification-panel" aria-label="Unread notifications" className="crm-glass-panel absolute inset-x-0 top-[calc(100%+0.5rem)] z-50 overflow-hidden rounded-2xl border border-blue-900/15 sm:left-auto sm:w-[22rem] lg:right-0 lg:top-13">
          <GlassBackdrop surface="popover" />
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
              <p className="text-xs text-slate-500">Unread items stay here until you clear them.</p>
            </div>
            {unreadCount > 0 && <button type="button" disabled={busyId !== null} onClick={() => void markAllRead()} className="min-h-9 rounded-md px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 disabled:opacity-50">Mark all read</button>}
          </div>
          <div className="space-y-3 border-b border-blue-100 bg-blue-50/60 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">Assignment sound</h3>
                <p className="text-xs text-slate-600">{isAgent ? "Audible alerts for your new leads in this tab." : "Preview the alert agents hear."}</p>
              </div>
              <button type="button" disabled={volume === 0} onClick={() => void testSound()} className="crm-press crm-glass-control inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50">
                <Volume2 className="size-4" aria-hidden="true" /> Test sound
              </button>
            </div>
            <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700">
              <span>Volume</span>
              <input type="range" min={0} max={100} step={1} value={volume} onChange={(event) => changeVolume(event.currentTarget.valueAsNumber)} className="h-8 min-w-0 flex-1 accent-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700" />
              <span className="w-9 text-right font-semibold tabular-nums" aria-hidden="true">{volume}%</span>
            </label>
            {isAgent && (
              <button type="button" aria-pressed={soundEnabled} onClick={() => void toggleSound()} className="crm-press inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700">
                {soundEnabled ? <Volume2 className="size-4" aria-hidden="true" /> : <VolumeX className="size-4" aria-hidden="true" />}
                {soundEnabled ? "Mute automatic alerts" : "Enable automatic alerts"}
              </button>
            )}
            {soundError && <p role="status" className="text-xs font-medium text-rose-800">{soundError}</p>}
          </div>
          {error && <p role="alert" className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-800">{error}</p>}
          <div className="max-h-[min(24rem,65vh)] overflow-y-auto" aria-live="polite">
            {notifications.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-slate-500">You’re all caught up.</p>
            ) : notifications.map((item) => (
              <article key={item.id} className="border-b border-slate-100 px-4 py-3 last:border-b-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-medium text-slate-900">{item.title}</h3>
                    <p className="mt-0.5 text-sm leading-5 text-slate-600">{item.message}</p>
                    <time className="mt-1 block text-xs text-slate-400" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</time>
                  </div>
                  <button type="button" aria-label="Mark notification as read" title="Mark as read" disabled={busyId !== null} onClick={() => void markRead(item.id)} className="shrink-0 rounded-md p-2 text-blue-800 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 disabled:opacity-50"><Check className="size-4" aria-hidden="true" /></button>
                </div>
                {item.lead_id && <button type="button" onClick={() => { setIsOpen(false); router.push(`/dashboard/leads?focusLead=${encodeURIComponent(item.lead_id!)}#lead-list`); }} className="mt-2 inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-800 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-700"><ExternalLink className="size-3.5" aria-hidden="true" />Open lead</button>}
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
