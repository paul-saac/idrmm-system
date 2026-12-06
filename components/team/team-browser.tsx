"use client";

import { EmptyState } from "@/components/ui/empty-state";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { BLANK, InitialsAvatar, SelectAllCell, SelectCell } from "@/components/ui/list-table";
import { FilterSelect } from "@/components/ui/filter-select";
import { Modal, type ModalMenuItem } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { usePortal } from "@/components/portal/portal-context";
import { MemberForm } from "@/components/team/member-form";
import { EquipmentUsageBadge } from "@/components/inventory/equipment-usage-badge";
import { AccountDetail } from "@/components/accounts/account-detail";
import type { AccountRow } from "@/lib/accounts/data";
import type { UserRole } from "@/lib/auth/roles";
import { SkilledWorkerAssignments, MemberProfile } from "@/components/team/member-profile";
import { GroupsPanel } from "@/components/team/member-groups";
import {
  AvailabilityBadge,
  tracksAvailability,
  groupAssignmentsByWorker,
} from "@/components/team/availability";
import { addMembersToGroup, deleteWorkers } from "@/lib/workers/actions";
import type {
  HoursWorked,
  MemberGroup,
  Worker,
  WorkerAssignment,
} from "@/lib/workers/data";
import { MEMBER_CATEGORIES, isManagementMember, type EmploymentType, type MemberCategory } from "@/lib/workers/presets";

type AvailabilityFilter = "all" | "available" | "assigned";

// A tab per employee category, then one for Subcontractors.
type Tab = MemberCategory | "subcontractors";

type Panel =
  // `defaults`: Add Member (or an empty tab's "Add one") starts the form
  // in the open tab's category.
  | { mode: "add"; defaults?: { category: MemberCategory; employmentType: EmploymentType } }
  | { mode: "view"; memberId: number }
  | { mode: "edit"; memberId: number }
  | { mode: "manage"; memberId: number };

// What the footer counts on each tab — one of them, and more.
const TAB_NOUN: Record<Tab, [one: string, many: string]> = {
  management: ["management member", "management members"],
  skilled: ["skilled worker", "skilled workers"],
  professional: ["engineer or architect", "engineers & architects"],
  subcontractors: ["subcontractor", "subcontractors"],
};

// The members table: lines between its rows only, and roomier rows than
// the app's shared list-table (Manage Accounts keeps that one).
const TH = "px-3 py-2.5 font-medium sm:px-4 sm:py-3";
const TD = "px-3 py-2.5 sm:px-4 sm:py-3.5";

const SELECT =
  "cursor-pointer appearance-none rounded-md border border-zinc-200 bg-white py-2 pl-3 pr-8 text-sm font-medium text-zinc-700 outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200";

// Delete for every checked row — beside the selection's other actions.
const BULK_DELETE_BUTTON =
  "flex cursor-pointer items-center gap-1.5 rounded border border-zinc-300 bg-white px-4 py-2 text-sm font-semibold text-red-600 transition hover:border-red-600 hover:bg-red-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-50";

function memberEmail(member: Worker, accounts: ReadonlyMap<string, AccountRow>) {
  return (member.profileId ? accounts.get(member.profileId)?.email : undefined) || member.contactEmail;
}

/** Whether a member is on a tab: a subcontractor on Subcontractors,
 * whatever their trade; anyone else on their own category's. */
function inTab(member: Worker, tab: Tab) {
  return tab === "subcontractors"
    ? member.employmentType === "subcontractor"
    : member.employmentType !== "subcontractor" && member.category === tab;
}

/**
 * A row's ⋯ menu — its actions in a small list by the button, in the
 * Modal's own ⋮ menu's look. Fixed to the screen rather than placed in
 * the table, whose scrolling would cut it off at the table's edge; under
 * the button, or over it near the bottom of the screen. It closes on a
 * click anywhere else, Escape, or any scrolling.
 */
function RowMenu({ label, items }: { label: string; items: ModalMenuItem[] }) {
  const [at, setAt] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!at) return;
    function handlePointerDown(e: MouseEvent) {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setAt(null);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setAt(null);
    }
    function close() {
      setAt(null);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [at]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={(e) => {
          // Its own click, not the row's.
          e.stopPropagation();
          if (at) {
            setAt(null);
            return;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          const right = window.innerWidth - rect.right;
          const fitsBelow = rect.bottom + 8 + items.length * 40 < window.innerHeight;
          setAt(
            fitsBelow
              ? { top: rect.bottom + 4, right }
              : { bottom: window.innerHeight - rect.top + 4, right }
          );
        }}
        className={`cursor-pointer rounded p-1 transition hover:bg-zinc-100 hover:text-zinc-700 ${
          at ? "bg-zinc-100 text-zinc-700" : "text-zinc-400"
        }`}
      >
        <MoreHorizontal className="size-4" />
      </button>
      {at && (
        <div
          ref={menuRef}
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{ top: at.top, bottom: at.bottom, right: at.right }}
          className="fixed z-30 min-w-44 overflow-hidden rounded border border-zinc-200 bg-white py-1 shadow-lg"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setAt(null);
                item.onSelect();
              }}
              className={`block w-full cursor-pointer px-3 py-2 text-left text-sm transition ${
                item.destructive ? "text-red-600 hover:bg-red-50" : "text-zinc-700 hover:bg-zinc-50"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The company Team — its groups down the left (GroupsPanel), and every
 * member in a card beside them: their role and contact number, whether
 * they're Assigned (on any open task or phase, any project — see
 * WorkerAssignment) or Available, and the tasks and project they're on —
 * a tab per category of employee (Management, Skilled Workers, Engineers
 * & Architects) plus one for Subcontractors, searchable, filtered by
 * availability, sorted by name, scrolling within the card. A row opens
 * the member's form (MemberForm) straight away, its ⋯ menu holding Edit
 * and Delete — or, for someone with a login account, Manage in Accounts;
 * checked rows can be removed together, or added to a group. Tasks get
 * members from the Gantt chart's Assigned column.
 *
 * A project manager's copy (canManageMembers false) views members only —
 * a row opens their profile (MemberProfile), with no adding, editing or
 * removing them — but manages groups the same.
 * Foremen disable both permissions and can only browse members and groups.
 */
export function TeamBrowser({
  members,
  assignments,
  accounts,
  memberGroups,
  hoursWorked,
  canManageMembers = true,
  canManageGroups = true,
  accountRoleOptions = [],
  isSuperAdmin = false,
}: {
  members: Worker[];
  assignments: WorkerAssignment[];
  /** Project manager and foreman accounts a member can be linked to. */
  accounts: AccountRow[];
  memberGroups: MemberGroup[];
  /** Everyone's recorded attendance, per project — their profiles. */
  hoursWorked: HoursWorked[];
  canManageMembers?: boolean;
  canManageGroups?: boolean;
  accountRoleOptions?: UserRole[];
  isSuperAdmin?: boolean;
}) {
  const router = useRouter();
  const { basePath } = usePortal();
  const [tab, setTab] = useState<Tab>(MEMBER_CATEGORIES[0].value);
  const [query, setQuery] = useState("");
  const [availabilityFilter, setAvailabilityFilter] = useState<AvailabilityFilter>("all");
  const [ascending, setAscending] = useState(true);
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set());
  const [panel, setPanel] = useState<Panel | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<Worker[]>([]);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const canSelectMembers = canManageMembers || canManageGroups;

  // Where a project link from an account profile opens.
  const projectsHref = `${basePath}/projects`;

  const allByWorker = useMemo(() => groupAssignmentsByWorker(assignments), [assignments]);
  const openByWorker = useMemo(
    () => groupAssignmentsByWorker(assignments.filter((a) => a.open)),
    [assignments]
  );

  const accountById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts]
  );

  // By name, A to Z or Z to A.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = members
      .filter((member) => {
        if (availabilityFilter !== "all" && tracksAvailability(member)) {
          const assigned = (openByWorker.get(member.id)?.length ?? 0) > 0;
          if (assigned !== (availabilityFilter === "assigned")) return false;
        }
        return (
          !q ||
          member.fullName.toLowerCase().includes(q) ||
          (member.title ?? "").toLowerCase().includes(q) ||
          (member.contactNumber ?? "").toLowerCase().includes(q) ||
          (memberEmail(member, accountById) ?? "").toLowerCase().includes(q) ||
          (member.subcontractorCompany ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
    return ascending ? matches : matches.reverse();
  }, [members, openByWorker, accountById, query, availabilityFilter, ascending]);

  // A tab per category for employees (MEMBER_CATEGORIES' own order), then
  // every subcontractor together. Searching and filtering apply to every
  // tab, so the open one's count says how many of its members match.
  const groups = [
    ...MEMBER_CATEGORIES.map((category) => ({
      key: category.value as Tab,
      label: category.label,
      defaults: { category: category.value, employmentType: "employee" as const },
    })),
    {
      key: "subcontractors" as Tab,
      label: "Subcontractors",
      defaults: { category: "skilled" as const, employmentType: "subcontractor" as const },
    },
  ].map((group) => ({
    ...group,
    members: filtered.filter((member) => inTab(member, group.key)),
  }));
  const activeGroup = groups.find((group) => group.key === tab) ?? groups[0];
  const showAvailability = tracksAvailability(activeGroup.defaults);
  const showAssignmentStatus = activeGroup.key === "skilled";
  const showEmail = activeGroup.key !== "skilled";
  const showRowActions = activeGroup.key !== "management";
  const filtering = query.trim() !== "" || (showAvailability && availabilityFilter !== "all");
  const total = activeGroup.members.length;
  // Everyone on the tab, whatever the search and filter hide — the
  // footer's "of".
  const tabTotal = members.filter((member) => inTab(member, activeGroup.key)).length;
  const [noun, nounPlural] = TAB_NOUN[activeGroup.key];

  // Only what's on screen counts — a checked member on another tab, or
  // one the search or filter hides, isn't touched.
  const selectedMembers = activeGroup.members.filter((member) => selected.has(member.id));
  const allChecked = total > 0 && selectedMembers.length === total;
  // Anyone with a login account (Management's project managers and
  // foremen) is managed in Accounts — never deleted from here.
  const deletableSelected = selectedMembers.filter((member) => !isManagementMember(member) && !member.profileId);
  const deleteOpenAssignments = deleteTargets.reduce(
    (count, member) => count + (openByWorker.get(member.id)?.length ?? 0),
    0,
  );
  const deleteLabel = deleteTargets.length === 1 ? deleteTargets[0].fullName : `${deleteTargets.length} members`;

  // Looked up fresh from `members`, so the panel reflects a save the
  // moment the page's data refreshes.
  const panelMember =
    panel && panel.mode !== "add"
      ? members.find((member) => member.id === panel.memberId)
      : undefined;
  const showManagementProfile = panelMember !== undefined && isManagementMember(panelMember);
  const profileAccount = panelMember?.profileId ? accountById.get(panelMember.profileId) : undefined;
  const editingAccount = panel?.mode === "manage" && canManageMembers && !!profileAccount && accountRoleOptions.includes(profileAccount.role);
  function setChecked(ids: number[], checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function openPanel(next: Panel) {
    setDeleteError(null);
    setPanel(next);
  }

  function closePanel() {
    setPanel(null);
    setDeleteError(null);
  }

  // Someone with a login account is managed in Accounts — opened,
  // searched to them.
  function manageInAccounts(member: Worker) {
    router.push(
      `/admin/accounts?search=${encodeURIComponent(
        accountById.get(member.profileId ?? "")?.email ?? member.fullName
      )}`
    );
  }

  // A row's ⋯ menu: its form, and Delete or Manage in Accounts — or, for a
  // project manager, the member's profile.
  function rowMenuItems(member: Worker): ModalMenuItem[] {
    if (!canManageMembers || isManagementMember(member)) {
      return [
        { label: "View profile", onSelect: () => openPanel({ mode: "view", memberId: member.id }) },
      ];
    }
    return [
      { label: "Edit", onSelect: () => openPanel({ mode: "edit", memberId: member.id }) },
      member.profileId
        ? { label: "Manage in Accounts", onSelect: () => manageInAccounts(member) }
        : { label: "Delete", destructive: true, onSelect: () => requestDelete([member]) },
    ];
  }

  async function handleAddToGroup(groupId: number) {
    if (!canManageGroups) return;
    const group = memberGroups.find((g) => g.id === groupId);
    if (!group) return;
    setDeleteError(null);
    const result = await addMembersToGroup(
      group.id,
      selectedMembers.map((member) => member.id)
    );
    if (result.error) {
      setDeleteError(result.error);
      return;
    }
    setSelected(new Set());
    router.refresh();
  }

  function requestDelete(targets: Worker[]) {
    if (!canManageMembers || !targets.length) return;
    setConfirmError(null);
    setDeleteTargets(targets);
  }

  async function handleDelete() {
    if (!canManageMembers || deleting || !deleteTargets.length) return;
    setDeleting(true);
    setConfirmError(null);
    const ids = deleteTargets.map((member) => member.id);
    try {
      const result = await deleteWorkers(ids);
      if (result.error) {
        setConfirmError(result.error);
        return;
      }
      setChecked(ids, false);
      setDeleteTargets([]);
      closePanel();
      router.refresh();
    } catch {
      setConfirmError("Could not remove the selected members. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    // Groups starts at the top; the member toolbar belongs to the table column.
    <div className="flex min-w-0 shrink-0 flex-col gap-3 py-4 sm:min-h-0 sm:flex-1 sm:overflow-hidden sm:p-8">
      <div className="grid min-w-0 items-stretch gap-4 sm:min-h-0 sm:flex-1 sm:grid-rows-[minmax(0,1fr)_minmax(0,2fr)] lg:grid-cols-[17rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        <GroupsPanel groups={memberGroups} members={members} canManage={canManageGroups} />
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
        <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-3 max-sm:px-3">
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="text-base font-semibold text-zinc-900">{activeGroup.label}</h2>
            <span className="text-xs text-zinc-400 tabular-nums">{total}</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:w-full sm:ml-auto">
            {canSelectMembers && selectedMembers.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
                <span className="text-sm font-medium text-zinc-900">{selectedMembers.length} selected</span>
                <button type="button" onClick={() => setSelected(new Set())} className="cursor-pointer text-sm font-medium text-zinc-500 transition hover:text-zinc-900">
                  Clear
                </button>
                {canManageGroups && memberGroups.length > 0 && (
                  <div className="relative">
                    <select value="" onChange={(e) => handleAddToGroup(Number(e.target.value))} aria-label="Add to group" className={SELECT}>
                      <option value="" disabled>Add to Group</option>
                      {memberGroups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                    </select>
                    <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-zinc-400" />
                  </div>
                )}
                {canManageMembers && deletableSelected.length > 0 && (
                  <button type="button" onClick={() => requestDelete(deletableSelected)} disabled={deleting} className={BULK_DELETE_BUTTON}>
                    <Trash2 className="size-4" />
                    Delete
                  </button>
                )}
              </div>
            )}
            <div className="flex min-w-0 items-center gap-2 max-sm:w-full sm:flex-wrap sm:gap-3">
              <div className="relative min-w-0 max-sm:flex-1 sm:w-72">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400 max-sm:left-2 max-sm:size-3.5" />
                <input
                  type="text"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={showEmail ? "Search name, role, email or company" : "Search name, role, number or company"}
                  aria-label="Search members"
                  className="w-full min-w-0 rounded-md border border-zinc-200 bg-white py-2 pr-3 pl-9 text-sm outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200 max-sm:h-9 max-sm:py-0 max-sm:pr-1.5 max-sm:pl-7 max-sm:text-xs max-sm:text-ellipsis"
                />
              </div>
              {showAvailability && (
                <div className="shrink-0 max-sm:[&_select]:flex max-sm:[&_select]:h-9 max-sm:[&_select]:items-center max-sm:[&_select]:py-0 max-sm:[&_select]:pr-6 max-sm:[&_select]:pl-2 max-sm:[&_select]:text-xs max-sm:[&_svg]:size-3">
                  <FilterSelect
                    label="Availability"
                    value={availabilityFilter}
                    options={[
                      { value: "available", label: "Available" },
                      { value: "assigned", label: "Assigned" },
                    ]}
                    onChange={setAvailabilityFilter}
                  />
                </div>
              )}
              {canManageMembers && activeGroup.key !== "management" && (
                <button
                  type="button"
                  onClick={() => openPanel({ mode: "add", defaults: activeGroup.defaults })}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium whitespace-nowrap text-white transition hover:bg-zinc-800 max-sm:h-9 max-sm:gap-1 max-sm:px-2 max-sm:text-xs"
                >
                  <Plus className="size-4 max-sm:size-3" />
                  Add Member
                </button>
              )}
            </div>
          </div>
        </div>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border border-zinc-200 bg-white max-sm:border-x-0 sm:rounded-lg">
          {/* The open tab underlined in black; the
              gray line under them all an inset shadow, so a narrow screen
              can still scroll the tabs sideways. */}
          <div role="tablist" aria-label="Team categories" className="flex shrink-0 gap-4 overflow-x-auto px-3 pt-4 shadow-[inset_0_-1px_0_var(--color-zinc-200)] max-sm:overscroll-x-contain sm:gap-6 sm:px-6">
            {groups.map((group) => {
              const active = group.key === activeGroup.key;
              return (
                <button
                  key={group.key}
                  role="tab"
                  aria-selected={active}
                  type="button"
                  onClick={() => setTab(group.key)}
                  className={`flex shrink-0 cursor-pointer items-center gap-2 border-b-2 pb-3 text-sm font-medium whitespace-nowrap transition ${
                    active
                      ? "border-zinc-900 text-zinc-900"
                      : "border-transparent text-zinc-500 hover:border-zinc-300 hover:text-zinc-900"
                  }`}
                >
                  {group.label}
                </button>
              );
            })}
            <span className="ml-auto shrink-0 pb-3 text-sm text-zinc-500">
              {total} {total === 1 ? "member" : "members"}
            </span>
          </div>

          {deleteError && !panel && (
            <p role="alert" className="shrink-0 border-b border-zinc-200 px-6 py-2 text-sm text-red-600">
              {deleteError}
            </p>
          )}

          {total === 0 ? (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto px-6">
            <EmptyState className="py-12 text-center text-sm text-zinc-400">
              {filtering ? (
                "No members match."
              ) : !canManageMembers ? (
                "No members yet."
              ) : (
                <>
                  No members yet.{" "}
                  <button
                    type="button"
                    onClick={() => openPanel({ mode: "add", defaults: activeGroup.defaults })}
                    className="cursor-pointer font-medium text-zinc-700 hover:underline"
                  >
                    Add one
                  </button>
                </>
              )}
            </EmptyState>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto max-sm:overscroll-x-contain sm:min-h-0 sm:flex-1 sm:overflow-auto">
                <table className="w-full text-left text-[13px] text-zinc-600 sm:min-w-5xl sm:table-fixed">
                  <colgroup className="max-sm:hidden">
                    {canSelectMembers && <col className="w-12" />}
                    <col className="w-64" />
                    <col className="w-48" />
                    <col className="w-40" />
                    {showEmail && <col />}
                    {showAvailability && <col className="w-32" />}
                    {showAssignmentStatus && <col />}
                    {showRowActions && <col className="w-14" />}
                  </colgroup>
                  <thead>
                    <tr className="text-xs text-zinc-500 [&>th]:bg-zinc-50 [&>th]:shadow-[inset_0_-1px_0_var(--color-zinc-200)] sm:[&>th]:sticky sm:[&>th]:top-0 sm:[&>th]:z-10">
                      {canSelectMembers && <SelectAllCell
                        checked={allChecked}
                        indeterminate={selectedMembers.length > 0 && !allChecked}
                        onChange={() =>
                          setChecked(
                            activeGroup.members.map((member) => member.id),
                            !allChecked
                          )
                        }
                        label={`Select all ${activeGroup.label}`}
                      />}
                      <th className={TH}>
                        <button
                          type="button"
                          onClick={() => setAscending((value) => !value)}
                          className="flex cursor-pointer items-center gap-1 font-medium transition hover:text-zinc-900"
                        >
                          Name
                          {ascending ? (
                            <ChevronDown aria-label="A to Z" className="size-3.5" />
                          ) : (
                            <ChevronDown aria-label="Z to A" className="size-3.5 rotate-180" />
                          )}
                        </button>
                      </th>
                      <th className={`${TH} max-sm:hidden`}>Role</th>
                      <th className={`${TH} max-sm:hidden`}>Contact number</th>
                      {showEmail && <th className={`${TH} max-sm:hidden`}>Email</th>}
                      {showAvailability && <th className={TH}>Availability</th>}
                      {showAssignmentStatus && <th className={`${TH} max-sm:hidden`}>Assignment status</th>}
                      {showRowActions && <th className={TH}>
                        <span className="sr-only">Actions</span>
                      </th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {activeGroup.members.map((member) => {
                      const checked = selected.has(member.id);
                      const open = openByWorker.get(member.id) ?? [];
                      const email = memberEmail(member, accountById);
                      const company =
                        member.employmentType === "subcontractor"
                          ? member.subcontractorCompany
                          : null;
                      return (
                        <tr
                          key={member.id}
                          onClick={() =>
                            openPanel({
                              mode: canManageMembers && !isManagementMember(member) ? "edit" : "view",
                              memberId: member.id,
                            })
                          }
                          className={`cursor-pointer transition-colors ${
                            checked ? "bg-zinc-100" : "hover:bg-zinc-50"
                          }`}
                        >
                          {canSelectMembers && <SelectCell
                            checked={checked}
                            onChange={() => setChecked([member.id], !checked)}
                            label={`Select ${member.fullName}`}
                          />}
                          <td className={`${TD} max-sm:max-w-0`}>
                            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                              <InitialsAvatar name={member.fullName} large />
                              {/* Its click is the row's (bubbles up). */}
                              <div className="min-w-0 flex-1">
                                <button
                                  type="button"
                                  className="block max-w-full cursor-pointer truncate text-left font-semibold text-zinc-900"
                                >
                                  {member.fullName}
                                </button>
                                <p className="mt-0.5 truncate text-xs text-zinc-500 sm:hidden">
                                  {[member.title, company].filter(Boolean).join(" · ") || "—"}
                                  {member.contactNumber ? ` · ${member.contactNumber}` : ""}
                                </p>
                              </div>
                            </div>
                          </td>
                          {/* A subcontractor's company follows their role. */}
                          <td
                            className={`${TD} truncate text-zinc-500 max-sm:hidden`}
                            title={
                              company
                                ? [member.title, company].filter(Boolean).join(" · ")
                                : undefined
                            }
                          >
                            {member.title}
                            {company && (
                              <span className="text-zinc-400">
                                {member.title && " · "}
                                {company}
                              </span>
                            )}
                            {!member.title && !company && BLANK}
                          </td>
                          <td className={`${TD} truncate text-zinc-700 tabular-nums max-sm:hidden`}>
                            {member.contactNumber || BLANK}
                          </td>
                          {showEmail && <td className={`${TD} truncate max-sm:hidden`} title={email ?? undefined}>{email || BLANK}</td>}
                          {showAvailability && <td className={`${TD} whitespace-nowrap`}>
                            <AvailabilityBadge assigned={open.length > 0} />
                          </td>}
                          {showAssignmentStatus && <td className={`${TD} max-sm:hidden`}>
                            {open.some(assignment => assignment.useStatus === "ongoing")
                              ? <EquipmentUsageBadge status="ongoing" /> : BLANK}
                          </td>}
                          {showRowActions && <td className={`${TD} text-right`}>
                            <RowMenu
                              label={`Actions for ${member.fullName}`}
                              items={rowMenuItems(member)}
                            />
                          </td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

            </>
          )}

          <div className="shrink-0 border-t border-zinc-200 bg-white px-6 py-3 text-xs text-zinc-500">
            Showing <span className="font-semibold text-zinc-700 tabular-nums">{total}</span> of{" "}
            <span className="font-semibold text-zinc-700 tabular-nums">{tabTotal}</span>{" "}
            {tabTotal === 1 ? noun : nounPlural}
          </div>

          <Modal
            className="mobile-full-page team-mobile-modal"
            key={editingAccount ? "account" : "member"}
            open={panel?.mode === "add" || panelMember !== undefined}
            onClose={closePanel}
            title={editingAccount ? "Manage account" : showManagementProfile ? "Profile Details" : panelMember ? panelMember.fullName : "Add Member"}
            size={showManagementProfile ? "wide" : "default"}
          >
            {deleteError && (
              <p role="alert" className="mb-4 text-sm text-red-600">
                {deleteError}
              </p>
            )}
            {canManageMembers && panel?.mode === "add" && (
              <MemberForm
                key="add"
                defaults={panel.defaults}
                onSuccess={closePanel}
                onCancel={closePanel}
              />
            )}
            {panel && panelMember && showManagementProfile && (
              profileAccount ? (
                <AccountDetail
                  key={`${profileAccount.id}-${editingAccount ? "manage" : "view"}`}
                  account={profileAccount}
                  accounts={accounts}
                  roleOptions={accountRoleOptions}
                  isSuperAdmin={isSuperAdmin}
                  onClose={editingAccount ? () => setPanel({ mode: "view", memberId: panelMember.id }) : closePanel}
                  readOnly={!editingAccount}
                  projectBasePath={projectsHref}
                  onManageAccount={canManageMembers && accountRoleOptions.includes(profileAccount.role)
                    ? () => setPanel({ mode: "manage", memberId: panelMember.id }) : undefined}
                />
              ) : <p role="alert" className="text-sm text-red-600">Could not load this profile.</p>
            )}
            {panel?.mode === "view" && panelMember && !showManagementProfile && (
              <MemberProfile
                member={panelMember}
                linkedAccount={
                  profileAccount && (profileAccount.role === "foreman" || profileAccount.role === "project_manager")
                    ? { id: profileAccount.id, name: `${profileAccount.firstName} ${profileAccount.lastName}`.trim(), email: profileAccount.email, role: profileAccount.role, active: profileAccount.status === "active" }
                    : null
                }
                assignments={allByWorker.get(panelMember.id) ?? []}
                basePath={basePath}
                groups={memberGroups
                  .filter((group) => group.memberIds.includes(panelMember.id))
                  .map((group) => group.name)}
                hoursWorked={hoursWorked.filter((entry) => entry.workerId === panelMember.id)}
                onEdit={
                  canManageMembers && !isManagementMember(panelMember)
                    ? () => setPanel({ mode: "edit", memberId: panelMember.id })
                    : undefined
                }
              />
            )}
            {canManageMembers && panel?.mode === "edit" && panelMember && !isManagementMember(panelMember) && (
              <MemberForm
                key={panelMember.id}
                member={panelMember}
                onSuccess={closePanel}
                onCancel={closePanel}
                onDelete={panelMember.profileId ? undefined : () => requestDelete([panelMember])}
              >
                {panelMember.employmentType === "employee" && panelMember.category === "skilled" && (
                  <SkilledWorkerAssignments assignments={allByWorker.get(panelMember.id) ?? []} basePath={basePath} className="sm:col-span-2" />
                )}
              </MemberForm>
            )}
          </Modal>
          {deleteTargets.length > 0 && (
            <ConfirmDialog
              className="mobile-full-page team-mobile-modal"
              open
              title={`Remove ${deleteLabel} from the team?`}
              message={deleteOpenAssignments > 0
                ? `This also removes ${deleteOpenAssignments} open assignment${deleteOpenAssignments === 1 ? "" : "s"}.`
                : "This action cannot be undone."}
              pending={deleting}
              error={confirmError}
              onConfirm={handleDelete}
              onCancel={() => { if (!deleting) setDeleteTargets([]); }}
            />
          )}
        </section>
        </div>
      </div>
    </div>
  );
}
