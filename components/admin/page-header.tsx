import { HeaderActions } from "@/components/auth/header-actions";

export function AdminPageHeader({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <header className="portal-page-header flex items-center justify-between gap-3 border-b border-zinc-200 bg-white px-4 py-4 sm:px-8 sm:py-5">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-zinc-900">{title}</h1>
        {description && (
          <p className="mt-0.5 text-sm text-zinc-500">{description}</p>
        )}
      </div>
      <HeaderActions />
    </header>
  );
}
