"use client";
import { notificationLink } from "@/lib/notifications/link";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Bell, CheckCheck } from "lucide-react";
import { usePortal } from "@/components/portal/portal-context";
import { NotificationList } from "@/components/notifications/notification-list";
import { useNotifications } from "@/components/notifications/notifications-provider";
import type { AppNotification } from "@/lib/notifications/actions";
import { dateBucket } from "@/lib/time-ago";

type Tab = "all" | "unread";
type Range = "today" | "yesterday" | "week";

const RANGES: { value: Range; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "week", label: "Last 7 Days" },
];

/**
 * The bell beside Log out — the signed-in user's notifications (see
 * useNotifications) in a panel: All/Unread, an optional date filter
 * (click the active one again to clear it), each notification's own card
 * (View Progress opens the project's page — its Overview, where the Gantt
 * chart is — and marks it read; Dismiss removes it), then a link to the
 * dashboard's activity and Mark all as read.
 */
export function NotificationBell() {
  return <NotificationCenter />;
}

export function NotificationsPage() {
  return <NotificationCenter page />;
}

function NotificationCenter({ page = false }: { page?: boolean }) {
  const router = useRouter();
  const { basePath } = usePortal();
  const { items, unreadCount, load, markRead, markUnread, dismiss } = useNotifications();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  const [range, setRange] = useState<Range | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (page || !open) return;
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, page]);

  const visible = useMemo(
    () =>
      items.filter((notification) => {
        if (tab === "unread" && notification.read) return false;
        if (!range) return true;
        const bucket = dateBucket(notification.createdAt);
        return range === "week" ? bucket !== null : bucket === range;
      }),
    [items, tab, range]
  );

  function toggle() {
    if (!open) load();
    setOpen((value) => !value);
  }

  function openNotification(notification: AppNotification) {
    setOpen(false);
    const href = notificationLink(basePath, notification);
    if (new URL(href, window.location.origin).pathname === window.location.pathname) {
      window.history.pushState(null, "", href);
    } else router.push(href);
    // Updating the unread indicator must not delay or prevent opening a record.
    if (!notification.read) void markRead(notification.id).catch(() => {
      // The provider refreshes unread status when the bell opens or regains focus.
    });
  }

  const bellLabel = unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications";
  const bellIcon = (
    <span className="relative flex">
      <Bell className="size-5" />
      {unreadCount > 0 && (
        <span
          aria-hidden
          className="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] leading-none font-semibold text-white tabular-nums"
        >
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      )}
    </span>
  );

  const content = (
    <>
      <div className={page
        ? "-mx-4 mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-zinc-200 px-4 py-3 sm:-mx-6 sm:px-6"
        : "-mx-6 mt-5 flex items-center justify-between gap-3 border-b border-zinc-200 px-6 pb-5"}>
        <div role="tablist" aria-label="Notification status" className="flex rounded bg-zinc-100 p-1">
          {(["all", "unread"] as const).map((value) => (
            <button
              key={value}
              role="tab"
              aria-selected={tab === value}
              type="button"
              onClick={() => setTab(value)}
              className={`cursor-pointer rounded-sm px-4 py-1.5 text-xs transition sm:px-5 ${page ? "min-h-9" : ""} ${
                tab === value
                  ? "bg-white font-medium text-zinc-900 shadow-sm"
                  : "text-zinc-500 hover:text-zinc-900"
              }`}
            >
              {value === "all" ? "All" : "Unread"}
            </button>
          ))}
        </div>
        <div className="flex items-center text-xs">
          {RANGES.map((option, index) => (
            <Fragment key={option.value}>
              {index > 0 && <span aria-hidden className="mx-2 h-4 w-px bg-zinc-200" />}
              <button
                type="button"
                onClick={() =>
                  setRange((current) => (current === option.value ? null : option.value))
                }
                aria-pressed={range === option.value}
                className={`cursor-pointer whitespace-nowrap transition ${page ? "min-h-9" : ""} ${
                  range === option.value
                    ? "font-medium text-zinc-900"
                    : "text-zinc-400 hover:text-zinc-700"
                }`}
              >
                {option.label}
              </button>
            </Fragment>
          ))}
        </div>
      </div>

      <div key={`${tab}-${range ?? "any"}`} className={page ? undefined : "tab-content-enter"}>
        <NotificationList
          items={visible}
          onOpen={openNotification}
          onPrepare={notification => router.prefetch(notificationLink(basePath, notification))}
          onDismiss={dismiss}
          onMarkRead={(id) => void markRead(id)}
          onMarkUnread={(id) => void markUnread(id)}
          emptyText={
            tab === "unread"
              ? "No unread notifications."
              : range
                ? "Nothing in this period."
                : "No notifications."
          }
          textSize={page ? "base" : "small"}
          className={page ? "" : "mt-5 max-h-160 overflow-y-auto pr-1"}
        />
      </div>

      <div className={page
        ? "-mx-4 mt-5 flex justify-end border-t border-zinc-200 px-4 py-2 text-xs sm:-mx-6 sm:px-6"
        : "-mx-6 mt-5 flex items-center justify-between border-t border-zinc-200 px-6 pt-4 text-xs"}>
        {!page && <Link
          href={basePath}
          onClick={() => setOpen(false)}
          className="text-zinc-500 transition hover:text-zinc-900"
        >
          See all activities
        </Link>}
        <button
          type="button"
          onClick={() => markRead()}
          disabled={unreadCount === 0}
          className={`flex cursor-pointer items-center gap-1.5 font-medium text-zinc-700 transition hover:text-zinc-900 disabled:cursor-default disabled:text-zinc-300 ${page ? "min-h-11" : ""}`}
        >
          <CheckCheck className="size-4" />
          Mark all as read
        </button>
      </div>
    </>
  );

  if (page) {
    return (
      <>
        <header className="portal-page-header flex items-center gap-2 border-b border-zinc-200 bg-white px-2 py-2 sm:px-6">
          <Link href={basePath} aria-label="Back to dashboard" className="flex size-11 shrink-0 items-center justify-center rounded text-zinc-600 hover:bg-zinc-100">
            <ArrowLeft className="size-5" aria-hidden="true" />
          </Link>
          <h1 className="text-lg font-semibold text-zinc-900">Notifications</h1>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto bg-white">
          <div className="mx-auto max-w-3xl px-4 pb-5 sm:px-6">{content}</div>
        </main>
      </>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <Link href={`${basePath}/notifications`} aria-label={bellLabel} className="flex size-11 items-center justify-center text-zinc-400 transition hover:text-zinc-700 sm:hidden">
        {bellIcon}
      </Link>
      <button type="button" onClick={toggle} aria-label={bellLabel} aria-expanded={open} className="hidden size-10 cursor-pointer items-center justify-center text-zinc-400 transition hover:text-zinc-700 sm:flex">
        {bellIcon}
      </button>
      {open && (
        <div className="absolute top-full right-0 z-50 mt-2 hidden w-160 max-w-[calc(100vw-2rem)] rounded-md border border-zinc-200 bg-white p-6 shadow-xl sm:block">
          <h2 className="text-lg font-semibold tracking-tight text-zinc-900">Notifications</h2>
          {content}
        </div>
      )}
    </div>
  );
}
