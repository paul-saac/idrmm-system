import type { Worker } from "@/lib/workers/data";

/** Read-only preview of the task's current named worker assignments. */
export function AssignedWorkforceTable({ workers }: { workers: Worker[] }) {
  return (
    <div className="overflow-hidden rounded-md border border-zinc-200">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 text-xs font-medium text-zinc-500">
          <tr>
            <th className="border-b border-zinc-200 px-3 py-1.5">Workforce</th>
            <th className="border-b border-zinc-200 px-3 py-1.5">Role</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {workers.length ? workers.map(worker => (
            <tr key={worker.id}>
              <td className="px-3 py-1.5 text-zinc-700">{worker.fullName}</td>
              <td className="px-3 py-1.5 text-zinc-600">{worker.title || "—"}</td>
            </tr>
          )) : <tr><td colSpan={2} className="px-3 py-3 text-xs text-zinc-400">No workforce assigned to this task yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
